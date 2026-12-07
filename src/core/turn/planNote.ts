/**
 * A model's note to itself at the start of a step, kept out of the voice.
 *
 * Models with adaptive thinking (Claude Opus 5.5 in particular) sometimes skip the thinking block and write their
 * plan as reply text right before a tool call: "Need to find thesis notes. Use pc_explore." Everything in the reply
 * is spoken, so the runner holds back the first sentences of each step until it can tell: sentences that are notes
 * go to the thinking section, the rest is spoken as usual. The voice waits for a whole sentence anyway, so holding
 * back the first one costs nothing.
 *
 * Measured with `pnpm eval` (docs/EVAL.md): Opus 5.5 did this in 4 of 24 turns, with or without a prompt rule.
 */

/** Hold back no more than this; a step that has not shown a spoken sentence by then is let through. */
export const PLAN_NOTE_MAX_CHARS = 400

/** Openings only a note to oneself has: no subject ("Need thesis notes"), a label ("Multi-step:"), talk about the context. */
const NOTE_START = [
  /^need( to)? \S/i,
  /^i need to (find|check|look|search|read|call|use|get|grab|pull|open|list) /i,
  /^(multi-?step|plan|step \d+|todo|next step|approach|steps?)\s*:/i,
  /^time is known\b/i,
  /^the (time|date)'?s? (is )?(already )?(known|in (my |the )?context|given)/i,
  /^(could|should|might|maybe) (use|call|try|be) /i,
  /^(first|then|next),? (call|use|run|check) /i,
  /^(call|use|run) (the )?[a-z]+_[a-z_]+/i
]
/** Anywhere in a sentence: it talks about the prompt rather than to the user. */
const NOTE_ANYWHERE = /\b(in (my|the) context|system prompt|the context (says|has|shows))\b/i

/** True for a sentence a person would never say out loud to the user. `tools` are the names of this turn's tools. */
export function isPlanNote(sentence: string, tools: readonly string[]): boolean {
  const s = sentence.trim()
  if (!s) return false
  if (NOTE_START.some((re) => re.test(s)) || NOTE_ANYWHERE.test(s)) return true
  // a tool's own name is never meant for the user's ears
  for (const m of s.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) if (tools.includes(m[0])) return true
  return false
}

export type PlanSplit =
  /** Not enough yet to tell: keep holding. */
  | { wait: true }
  /** `note` (possibly empty) goes to the thinking section, `rest` is spoken. */
  | { wait: false; note: string; rest: string }

/** The complete sentences at the start of `text` (with what follows each), and the unfinished tail. */
function sentences(text: string): { done: string[]; tail: string } {
  const done: string[] = []
  // a full stop inside a word ("p.m.", "3.5", "pc.explore") does not end a sentence
  const re = /(?:[^.!?\n]|[.!?]+(?=[^\s.!?]))*(?:[.!?]+(?=\s|$)|\n)\s*/gy
  let at = 0
  for (let m = re.exec(text); m && m[0]; m = re.exec(text)) {
    // a sentence ending right at the end of what has arrived may still go on ("3." of "3.5")
    if (re.lastIndex >= text.length && !/\s$/.test(m[0])) break
    done.push(m[0])
    at = re.lastIndex
  }
  return { done, tail: text.slice(at) }
}

/**
 * Split what a step has written so far into its note to itself and what is meant to be spoken. `final` is true when
 * nothing more will come in this step (a tool call, or the end of the reply): then the unfinished tail is judged too.
 */
export function splitPlanNote(text: string, tools: readonly string[], final = false): PlanSplit {
  const { done, tail } = sentences(text)
  const parts = final && tail.trim() ? [...done, tail] : done
  let i = 0
  while (i < parts.length && (isPlanNote(parts[i]!, tools) || (!parts[i]!.trim() && i > 0))) i++
  if (!final && i === parts.length && text.length < PLAN_NOTE_MAX_CHARS) return { wait: true }
  const note = parts.slice(0, i).join('').trim()
  const rest = (final && tail.trim() ? parts.slice(i).join('') : parts.slice(i).join('') + tail).replace(/^\s+/, '')
  return { wait: false, note, rest }
}
