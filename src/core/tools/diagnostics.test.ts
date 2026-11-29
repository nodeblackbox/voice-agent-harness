import { describe, expect, it } from 'vitest'
import type { TraceEvent } from '../trace'
import { diagnosticsTools, notes, timeline } from './diagnostics'

const base = Date.parse('2026-11-29T10:00:00.000Z')
const ev = (ms: number, name: string, data: Record<string, unknown> = {}): TraceEvent => ({ t: new Date(base + ms).toISOString(), ev: name, sid: 's', ...data })

const cutOff: TraceEvent[] = [
  ev(0, 'ear.speech_start'),
  ev(1400, 'ear.speech_end', { reason: 'done', silenceMs: 256, turnP: 0.92, speechMs: 1200 }),
  ev(1500, 'ear.final', { text: 'Yeah. So if I make you crash', asrMs: 90 }),
  ev(1510, 'state', { from: 'listening', to: 'thinking' }),
  ev(1520, 'turn.start', { turn: 't1', via: 'voice', text: 'Yeah. So if I make you crash', model: 'm' }),
  ev(3300, 'turn.first_audio', { turn: 't1', speechEndToAudioMs: 1900 }),
  ev(4100, 'ear.bargein', { stage: 'cut' }),
  ev(4110, 'turn.cancel', { turn: 't1', reason: 'barge-in', spokenText: 'Cutting me off does not crash me.' })
]

describe('timeline', () => {
  it('keeps the turn-taking events with their key fields and drops the noise', () => {
    const lines = timeline(cutOff)
    expect(lines[0]).toBe('+0.00s ear.speech_start')
    expect(lines.some((l) => l.includes('ear.speech_end') && l.includes('silenceMs=256') && l.includes('turnP=0.92'))).toBe(true)
    expect(lines.some((l) => l.includes('"Yeah. So if I make you crash"'))).toBe(true)
    expect(lines.join('\n')).not.toContain('state')
  })

  it('caps the length and says how much was left out', () => {
    const many = Array.from({ length: 80 }, (_, i) => ev(i * 10, 'ear.speech_start'))
    const lines = timeline(many)
    expect(lines).toHaveLength(51)
    expect(lines[0]).toBe('(30 earlier events left out)')
  })
})

describe('notes', () => {
  it('says why the turn ended and what the user cut off', () => {
    const n = notes(cutOff)
    expect(n).toContain('Your turn was ended after 256 ms of silence and the turn-end score was 0.92.')
    expect(n.some((x) => x.startsWith('You cut the reply off by speaking. It had said: "Cutting me off'))).toBe(true)
    expect(n).toContain('The first sound came 1900 ms after you stopped speaking.')
  })

  it('names a joined continuation and a silence-cap ending', () => {
    const n = notes([ev(0, 'ear.speech_end', { reason: 'timeout', silenceMs: 3008, turnP: 0.02 }), ev(10, 'turn.continuation', { reason: 'quick-resume', gapMs: 230 })])
    expect(n[0]).toBe('Your turn was ended by the silence cap after 3008 ms and the turn-end score was 0.02.')
    expect(n[1]).toContain('You carried on after a pause (quick-resume)')
  })
})

describe('what_happened tool', () => {
  const run = async (events: TraceEvent[], args: { window?: 'last_turn' | 'recent'; seconds?: number }, now = base + 5000) => {
    const t = diagnosticsTools({ events: () => events, now: () => now }).what_happened as unknown as { execute: (a: unknown, o: unknown) => Promise<Record<string, unknown>> }
    return t.execute({ window: 'last_turn', seconds: 30, ...args }, {})
  }

  it('reads back the last turn', async () => {
    const r = await run(cutOff, {})
    expect(r.window).toBe('last turn')
    expect(String(r.timeline)).toContain('turn.cancel reason="barge-in"')
  })

  it('reads only the last few seconds when asked', async () => {
    const r = await run([ev(-60000, 'ear.speech_start'), ...cutOff], { window: 'recent', seconds: 10 })
    expect(r.window).toBe('last 10 s')
    expect(String(r.timeline).split('\n')).toHaveLength(7)
  })

  it('says so when nothing has been recorded', async () => {
    expect(await run([], {})).toMatchObject({ error: expect.stringContaining('No events') })
  })
})
