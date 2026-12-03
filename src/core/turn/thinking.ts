/**
 * Whether a turn should think harder (Settings: thinking). In auto mode it is deliberately conservative: a voice
 * reply that takes longer is a cost the user hears, so only messages that ask for thought, or clearly need it
 * (planning, design, comparing options, working something out, a long and detailed request), get it. Pure.
 */
import type { ThinkingMode } from '@shared/types'

export interface ThinkingCall {
  think: boolean
  /** Why, for the trace and the UI ("asked to think", "planning", "long message"). */
  reason: string
}

/** The user asking for it outright. */
const ASKED = /\b(think (it |this |that )?(through|about it|hard|harder|carefully|deeply)|take your time|reason (it|this) out|think step by step|step[- ]by[- ]step|deep dive|in depth|in detail|really think|properly think|thinking mode)\b/i
/** Kinds of request that need working out rather than recall. */
const NEEDS: Array<[RegExp, string]> = [
  [/\b(plan (out|for|how)|make a plan|come up with a plan|roadmap|break (it|this|that) down)\b/i, 'planning'],
  [/\b(design|architect(ure)?|structure) (a|an|the|my|this|our)\b/i, 'design'],
  [/\b(pros and cons|trade-?offs?|compare|comparison|which (one )?is better|versus|vs\.?)\b/i, 'comparing options'],
  [/\b(figure out|work out|debug|diagnose|root cause|why (does|is|do|did|would|isn't|doesn't|won't))\b/i, 'working something out'],
  [/\b(best (way|approach|option)|how should (i|we)|what should (i|we)|strategy|recommend(ation)?s?)\b/i, 'a decision'],
  [/\b(research|analy[sz]e|analysis|evaluate|assess)\b/i, 'analysis']
]
/** The user wanting it fast. */
const QUICK = /\b(quick(ly)?|briefly|short answer|in a word|just tell me|no need to think|don't think too hard|real quick)\b/i
/** Long enough that it is a detailed request rather than chat. */
const LONG_WORDS = 70

export function shouldThink(text: string, mode: ThinkingMode): ThinkingCall {
  if (mode === 'off') return { think: false, reason: 'off' }
  if (mode === 'on') return { think: true, reason: 'always on' }
  const t = text.trim()
  if (ASKED.test(t)) return { think: true, reason: 'asked to think' }
  if (QUICK.test(t)) return { think: false, reason: 'asked for a quick answer' }
  for (const [re, reason] of NEEDS) if (re.test(t)) return { think: true, reason }
  if (t.split(/\s+/).filter(Boolean).length >= LONG_WORDS) return { think: true, reason: 'long message' }
  return { think: false, reason: 'not needed' }
}
