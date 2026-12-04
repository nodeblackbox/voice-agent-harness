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
  /** The project this session works in (its folder, or linked to it), with what the user keeps about it. */
  sessionProject?: { name: string; description?: string; notes?: string }
}

/**
 * Per-turn and total caps on the conversation passed to the writer. The user's turns get far more room than the
 * assistant's: a spoken request often ends with the actual instruction, and a 1,500-character clip cut that off.
 */
const TURN_CHARS = 1_500
const USER_TURN_CHARS = 6_000
const TOTAL_CHARS = 20_000
/** The user's own words appended to every brief: how many of their latest messages, and how much text in all. */
const OWN_WORDS_TURNS = 3
const OWN_WORDS_CHARS = 8_000
/** How much of a project's notes goes under a brief. */
const PROJECT_NOTES_CHARS = 1_500
/** A brief shorter than this fraction of the task was probably cut off or refused: send the task instead. */
const MIN_RATIO = 0.6

export const HANDOFF_SYSTEM = `You write task briefs for Claude Code, a coding agent, from a voice conversation between a user and their voice assistant.

The assistant already decided what to ask Claude Code ("Task as the assistant wrote it"). Keep that intent exactly: never add work the user did not ask for, never drop anything from it. Your job is to add what the short task lost: the user's own words, why they want it, preferences and constraints they mentioned, names, paths, numbers and examples from the conversation, and what finished looks like.

The conversation is transcribed speech: expect filler, false starts and mis-heard words (e.g. "clawed code" = Claude Code). Read through them for meaning; quote the user only where their exact words matter.

Write plain Markdown, no preamble, as long as the work needs (a small job: a few lines; a design or a multi-part change: up to about 700 words), with these sections (leave out any that would be empty):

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
Open questions. Say to make a sensible choice and state it, or to ask with AskUserQuestion when a wrong guess would waste real work.

The user's latest messages are added under your brief word for word, so do not copy them out in full; point at the parts that matter.`

/** The prompt for the writer: the task, where it runs, and the recent conversation (trimmed from the oldest end). */
export function handoffPrompt(x: HandoffInput): string {
  const where = [
    `Session "${x.session.name}" (${x.session.isNew ? 'new, has no history yet' : 'already has its own conversation history'}), working in ${x.session.workspace}${x.session.external ? " (the user's real project folder)" : ''}.`,
    x.session.folders?.length ? `It may also work in: ${x.session.folders.join(', ')}.` : '',
    !x.session.isNew && x.session.lastSummary ? `Its last reply, in short: ${x.session.lastSummary.slice(0, 400)}` : '',
    x.project ? `The user's active project: ${x.project}.` : '',
    x.sessionProject ? `This session belongs to the project "${x.sessionProject.name}"${x.sessionProject.description ? `: ${x.sessionProject.description}` : ''}. Its notes are added under your brief, so do not copy them.` : ''
  ].filter(Boolean)
  const lines: string[] = []
  let total = 0
  for (const t of [...x.turns].reverse()) {
    const text = t.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const cap = t.role === 'user' ? USER_TURN_CHARS : TURN_CHARS
    const clipped = text.length > cap ? `${text.slice(0, cap)}…` : text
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
 * The user's latest messages, word for word, as a block to put under a brief: the writer (and the voice model before
 * it) interprets, and an interpretation can be wrong, so the session always gets the source too. Empty when the
 * user said nothing.
 */
export function ownWords(turns: HandoffTurn[]): string {
  const said = turns.filter((t) => t.role === 'user' && t.text.trim()).slice(-OWN_WORDS_TURNS)
  const kept: string[] = []
  let total = 0
  for (const t of [...said].reverse()) {
    const text = t.text.replace(/\s+/g, ' ').trim()
    const room = OWN_WORDS_CHARS - total
    if (room < 200) break
    const clipped = text.length > room ? `${text.slice(0, room)}…` : text
    kept.unshift(clipped)
    total += clipped.length
  }
  if (!kept.length) return ''
  return [
    "## The user's own words",
    `Word for word as speech recognition heard ${kept.length > 1 ? 'their latest messages (newest last)' : 'their latest message'}: expect filler and mis-heard words. Where the brief above and these words disagree, go by the words.`,
    ...kept.map((k) => `> ${k}`)
  ].join('\n\n')
}

/**
 * What the user keeps about the session's project (its one-line description and its notes), as a block under a
 * brief: the standing context a session would otherwise have to be told again each time. Empty when there is none.
 */
export function projectCard(p: HandoffInput['sessionProject']): string {
  if (!p) return ''
  const notes = (p.notes ?? '').trim()
  if (!p.description?.trim() && !notes) return ''
  return [
    `## About this project (${p.name})`,
    'Kept by the user with the project: standing context, not part of this task.',
    p.description?.trim() ?? '',
    notes.length > PROJECT_NOTES_CHARS ? `${notes.slice(0, PROJECT_NOTES_CHARS)}…` : notes
  ].filter(Boolean).join('\n\n')
}

/** `brief` with the project's card and the user's own words under it. */
function withOwnWords(brief: string, turns: HandoffTurn[], project?: HandoffInput['sessionProject']): string {
  const extra = [projectCard(project), ownWords(turns)].filter(Boolean)
  return extra.length ? [brief.trim(), ...extra].join('\n\n---\n\n') : brief
}

/**
 * The brief to send, or the task unchanged when there is nothing to add (no conversation) or the writer fails,
 * returns nothing useful, or would lose the task. Whenever the user said anything, their own words go underneath.
 */
export async function writeHandoff(x: HandoffInput, generate: (system: string, prompt: string) => Promise<string>): Promise<{ text: string; rewritten: boolean; error?: string }> {
  const task = x.task.trim()
  if (!task || !x.turns.some((t) => t.role === 'user' && t.text.trim())) return { text: task, rewritten: false }
  try {
    const out = (await generate(HANDOFF_SYSTEM, handoffPrompt(x))).trim()
    if (out.length < Math.min(task.length * MIN_RATIO, 200)) return { text: withOwnWords(task, x.turns, x.sessionProject), rewritten: false, error: 'brief came back too short' }
    return { text: withOwnWords(out, x.turns, x.sessionProject), rewritten: true }
  } catch (e) {
    return { text: withOwnWords(task, x.turns, x.sessionProject), rewritten: false, error: e instanceof Error ? e.message : String(e) }
  }
}
