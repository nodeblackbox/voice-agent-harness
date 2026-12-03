/**
 * Handoff: turn what the voice model decided to send a Claude Code session, plus the conversation that led to it,
 * into a full task brief. The voice model writes short tasks (it is tuned to be quick and spoken); Claude Code does
 * better work when it hears the user's own words, the reasons, the constraints and what "done" means.
 * Pure: the model call is injected.
 */

export interface HandoffTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface HandoffInput {
  /** What the voice model wrote for the session (the source of truth for WHAT to do). */
  task: string
  session: { name: string; workspace: string; external?: boolean; folders?: string[]; isNew: boolean; lastSummary?: string }
  /** Recent conversation, oldest first. */
  turns: HandoffTurn[]
  /** The user's active project, if any. */
  project?: string
}

/** Per-turn and total caps on the conversation passed to the writer. */
const TURN_CHARS = 1_500
const TOTAL_CHARS = 14_000
/** A brief shorter than this fraction of the task was probably cut off or refused: send the task instead. */
const MIN_RATIO = 0.6

export const HANDOFF_SYSTEM = `You write task briefs for Claude Code, a coding agent, from a voice conversation between a user and their voice assistant.

The assistant already decided what to ask Claude Code ("Task as the assistant wrote it"). Keep that intent exactly: never add work the user did not ask for, never drop anything from it. Your job is to add what the short task lost: the user's own words, why they want it, preferences and constraints they mentioned, names, paths, numbers and examples from the conversation, and what finished looks like.

The conversation is transcribed speech: expect filler, false starts and mis-heard words (e.g. "clawed code" = Claude Code). Read through them for meaning; quote the user only where their exact words matter.

Write plain Markdown, no preamble, at most about 450 words, with these sections (leave out any that would be empty):

## Task
One or two sentences: what to do.

## What the user said
Short quotes or close paraphrases of the parts of the conversation that shape the work.

## Context
Background from the conversation (what exists already, what happened before, related projects).

## Constraints and preferences
Bullet points.

## Done when
Bullet points a reviewer could check.

## Unclear
Open questions. Say to make a sensible choice and state it, or to ask with AskUserQuestion when a wrong guess would waste real work.`

/** The prompt for the writer: the task, where it runs, and the recent conversation (trimmed from the oldest end). */
export function handoffPrompt(x: HandoffInput): string {
  const where = [
    `Session "${x.session.name}" (${x.session.isNew ? 'new, has no history yet' : 'already has its own conversation history'}), working in ${x.session.workspace}${x.session.external ? " (the user's real project folder)" : ''}.`,
    x.session.folders?.length ? `It may also work in: ${x.session.folders.join(', ')}.` : '',
    !x.session.isNew && x.session.lastSummary ? `Its last reply, in short: ${x.session.lastSummary.slice(0, 400)}` : '',
    x.project ? `The user's active project: ${x.project}.` : ''
  ].filter(Boolean)
  const lines: string[] = []
  let total = 0
  for (const t of [...x.turns].reverse()) {
    const text = t.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const clipped = text.length > TURN_CHARS ? `${text.slice(0, TURN_CHARS)}…` : text
    const line = `${t.role === 'user' ? 'User' : 'Assistant'}: ${clipped}`
    if (total + line.length > TOTAL_CHARS) break
    lines.unshift(line)
    total += line.length
  }
  return [
    '# Task as the assistant wrote it',
    x.task.trim(),
    '',
    '# Where it runs',
    ...where,
    '',
    '# Recent conversation (oldest first)',
    lines.length ? lines.join('\n') : '(none)',
    '',
    'Write the brief now.'
  ].join('\n')
}

/**
 * The brief to send, or the task unchanged when there is nothing to add (no conversation) or the writer fails,
 * returns nothing useful, or would lose the task.
 */
export async function writeHandoff(x: HandoffInput, generate: (system: string, prompt: string) => Promise<string>): Promise<{ text: string; rewritten: boolean; error?: string }> {
  const task = x.task.trim()
  if (!task || !x.turns.some((t) => t.role === 'user' && t.text.trim())) return { text: task, rewritten: false }
  try {
    const out = (await generate(HANDOFF_SYSTEM, handoffPrompt(x))).trim()
    if (out.length < Math.min(task.length * MIN_RATIO, 200)) return { text: task, rewritten: false, error: 'brief came back too short' }
    return { text: out, rewritten: true }
  } catch (e) {
    return { text: task, rewritten: false, error: e instanceof Error ? e.message : String(e) }
  }
}
