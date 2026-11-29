// "What just happened?" by voice: one read-only tool that answers from the session trace, never from memory of the
// conversation. The events are picked and shortened in code, so a whole turn costs a few hundred tokens, not the log.
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { TraceEvent } from '../trace'
import { lastTurnEvents } from '../diagnostics'

export interface DiagnosticsToolDeps {
  /** The current session's trace, oldest first. */
  events(): TraceEvent[]
  now?(): number
}

/** Which fields of each event are worth reading back. Events not listed are left out (state flips, tts, levels…). */
const KEEP: Record<string, string[]> = {
  'ear.speech_start': [],
  'ear.speech_end': ['reason', 'silenceMs', 'turnP', 'speechMs', 'afterCut'],
  'ear.final': ['text', 'asrMs', 'afterCut'],
  'ear.bargein': ['stage'],
  'turn.start': ['via', 'text', 'endReason', 'silenceMs', 'turnP', 'model'],
  'turn.mergeable': ['reason'],
  'turn.continuation': ['reason', 'gapMs'],
  'turn.merged': ['parts', 'text'],
  'turn.late_bargein': ['state'],
  'turn.cancel': ['reason', 'spokenText'],
  'turn.resume': ['kind'],
  'turn.dropped': ['reason'],
  'turn.self_cut_suspect': ['overlap'],
  'turn.first_token': ['ttftMs'],
  'turn.first_audio': ['speechEndToAudioMs'],
  'turn.tool_start': ['name'],
  'turn.tool_end': ['name', 'ok', 'ms'],
  'turn.stall': ['reason'],
  'turn.attempt_failed': ['error'],
  'turn.error': ['message'],
  'turn.end': []
}

const MAX_LINES = 50
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)

const show = (v: unknown): string => {
  if (typeof v === 'string') return `"${clip(v.replace(/\s+/g, ' '), 90)}"`
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2)
  return String(v)
}

const at = (e: TraceEvent): number => Date.parse(String(e.t))

/** One line per kept event: seconds from the first, the event, its fields. */
export function timeline(events: TraceEvent[]): string[] {
  const kept = events.filter((e) => e.ev in KEEP)
  const t0 = kept.length ? at(kept[0]!) : 0
  const lines = kept.map((e) => {
    const fields = KEEP[e.ev]!.filter((k) => e[k] !== undefined && e[k] !== null).map((k) => `${k}=${show(e[k])}`)
    return `+${((at(e) - t0) / 1000).toFixed(2)}s ${e.ev}${fields.length ? ` ${fields.join(' ')}` : ''}`
  })
  return lines.length > MAX_LINES ? [`(${lines.length - MAX_LINES} earlier events left out)`, ...lines.slice(-MAX_LINES)] : lines
}

/** Plain-English readings of what the events show, so the model reports the cause, not a guess. */
export function notes(events: TraceEvent[]): string[] {
  const out: string[] = []
  for (const e of events) {
    if (e.ev === 'ear.speech_end') {
      const sil = Number(e.silenceMs)
      const p = typeof e.turnP === 'number' ? ` and the turn-end score was ${e.turnP.toFixed(2)}` : ''
      out.push(e.reason === 'timeout' ? `Your turn was ended by the silence cap after ${sil} ms${p}.` : `Your turn was ended after ${sil} ms of silence${p}.`)
    } else if (e.ev === 'turn.continuation') {
      out.push(`You carried on after a pause (${String(e.reason)}), so the pieces were joined and the first reply dropped.`)
    } else if (e.ev === 'turn.late_bargein') {
      out.push('You started speaking as the reply was starting, so it was stopped.')
    } else if (e.ev === 'turn.cancel' && e.reason === 'barge-in') {
      const said = typeof e.spokenText === 'string' && e.spokenText.trim() ? ` It had said: "${clip(e.spokenText, 100)}"` : ' It had not said anything yet.'
      out.push(`You cut the reply off by speaking.${said}`)
    } else if (e.ev === 'turn.self_cut_suspect') {
      out.push('The reply may have been cut by its own sound coming back through the microphone.')
    } else if (e.ev === 'turn.first_audio' && typeof e.speechEndToAudioMs === 'number') {
      out.push(`The first sound came ${e.speechEndToAudioMs} ms after you stopped speaking.`)
    }
  }
  return [...new Set(out)]
}

export function diagnosticsTools(deps: DiagnosticsToolDeps): ToolSet {
  return {
    what_happened: tool({
      description:
        'Read the real event timeline of the last turn, or of the last few seconds, to answer "why did you talk over me / cut me off / take so long / stay quiet". Read-only. Explain from the notes and timeline, in plain words, not event names.',
      inputSchema: z.object({
        window: z.enum(['last_turn', 'recent']).default('last_turn'),
        seconds: z.number().int().min(5).max(300).default(30).describe('For "recent": how far back')
      }),
      execute: async ({ window, seconds }) => {
        const all = deps.events()
        if (!all.length) return { error: 'No events have been recorded in this session yet.' }
        const picked = window === 'recent' ? all.filter((e) => at(e) >= (deps.now?.() ?? Date.now()) - seconds * 1000) : lastTurnEvents(all)
        const lines = timeline(picked)
        if (!lines.length) return { window, timeline: 'Nothing relevant in that window.' }
        return { window: window === 'recent' ? `last ${seconds} s` : 'last turn', notes: notes(picked), timeline: lines.join('\n') }
      }
    })
  }
}
