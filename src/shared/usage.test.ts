import { describe, expect, it } from 'vitest'
import type { ConsoleEntry } from './console'
import { promptBreakdown, summarizeTraceRows, summarizeUsage, usageByDay } from './usage'

let id = 0
const ev = (name: string, data: Record<string, unknown>): ConsoleEntry => ({ id: ++id, t: id, kind: 'trace', level: 'info', name, msg: '', data })

describe('summarizeUsage', () => {
  it('adds up replies, split by model, and keeps unpriced replies out of the cost', () => {
    const s = summarizeUsage([
      ev('turn.end', { metrics: { model: 'anthropic:claude-haiku-5-5', inputTokens: 10_000, cacheReadTokens: 9_000, outputTokens: 50, costUsd: 0.0002 } }),
      ev('turn.end', { metrics: { model: 'anthropic:claude-haiku-5-5', inputTokens: 24_000, cacheReadTokens: 18_000, outputTokens: 150, costUsd: 0.0009 } }),
      ev('turn.cancel', { metrics: { model: 'groq:llama-3.3-70b-versatile', inputTokens: 5_000, outputTokens: 20 } }),
      ev('turn.cancel', { metrics: {} }) // cut off before the model answered: nothing spent
    ])
    expect(s.turns).toBe(3)
    expect(s.inputTokens).toBe(39_000)
    expect(s.cacheReadTokens).toBe(27_000)
    expect(s.outputTokens).toBe(220)
    expect(s.costUsd).toBeCloseTo(0.0011, 10)
    expect(s.unpricedTurns).toBe(1)
    expect(s.biggestTurnTokens).toBe(24_000)
    expect(s.byModel.map((m) => [m.model, m.turns, m.costUsd === undefined])).toEqual([
      ['claude-haiku-5-5', 2, false],
      ['llama-3.3-70b-versatile', 1, true]
    ])
  })

  it('ranks tools by how much they put back into the prompt', () => {
    const s = summarizeUsage([
      ev('turn.tool_end', { name: 'recall', ok: true, resultChars: 400 }),
      ev('turn.tool_end', { name: 'claude_details', ok: true, resultChars: 8_000 }),
      ev('turn.tool_end', { name: 'claude_details', ok: true, resultChars: 4_000 }),
      ev('turn.tool_end', { name: 'web_search', ok: false })
    ])
    expect(s.byTool).toEqual([
      { name: 'claude_details', calls: 2, resultTokens: 3_000 },
      { name: 'recall', calls: 1, resultTokens: 100 },
      { name: 'web_search', calls: 1, resultTokens: 0 }
    ])
  })
})

describe('per-reply series and history', () => {
  it('keeps one row per reply that reached a model, in order, with its cost', () => {
    const s = summarizeUsage([
      ev('turn.end', { metrics: { model: 'anthropic:claude-sonnet-5-5', inputTokens: 47_000, cacheReadTokens: 21_000, cacheWriteTokens: 21_000, outputTokens: 260, costUsd: 0.066 } }),
      ev('turn.tool_end', { name: 'recall', resultChars: 40 }),
      ev('turn.cancel', { metrics: {} }),
      ev('turn.cancel', { metrics: { model: 'groq:llama-3.3-70b-versatile', inputTokens: 5_000, outputTokens: 20 } })
    ])
    expect(s.replies).toHaveLength(2)
    expect(s.replies[0]).toMatchObject({ model: 'claude-sonnet-5-5', inputTokens: 47_000, cacheReadTokens: 21_000, cacheWriteTokens: 21_000, outputTokens: 260, costUsd: 0.066, cancelled: false })
    expect(s.replies[1]).toMatchObject({ model: 'llama-3.3-70b-versatile', cancelled: true })
    expect(s.replies[1]!.costUsd).toBeUndefined()
    expect(s.replies[0]!.t).toBeLessThan(s.replies[1]!.t)
  })

  it('adds up a session trace file and groups sessions by day', () => {
    const row = (t: string, model: string, input: number, cost?: number): Record<string, unknown> => ({ t, ev: 'turn.end', sid: 'x', turn: 'y', metrics: { model, inputTokens: input, cacheReadTokens: input / 2, outputTokens: 100, ...(cost === undefined ? {} : { costUsd: cost }) } })
    const a = summarizeTraceRows('a', [
      { t: '2026-11-28T09:00:00Z', ev: 'session.start' },
      row('2026-11-28T09:01:00Z', 'anthropic:claude-haiku-5-5', 20_000, 0.001),
      row('2026-11-28T09:02:00Z', 'anthropic:claude-haiku-5-5', 24_000, 0.002)
    ])!
    const b = summarizeTraceRows('b', [row('2026-11-28T20:00:00Z', 'groq:llama', 10_000)])!
    const c = summarizeTraceRows('c', [row('2026-11-29T08:00:00Z', 'anthropic:claude-sonnet-5-5', 30_000, 0.01)])!
    expect(summarizeTraceRows('empty', [{ t: '2026-11-29T08:00:00Z', ev: 'session.start' }])).toBeUndefined()
    expect(a).toMatchObject({ sid: 'a', turns: 2, inputTokens: 44_000, cacheReadTokens: 22_000, startedAt: Date.parse('2026-11-28T09:01:00Z') })
    expect(a.costUsd).toBeCloseTo(0.003, 10)
    const days = usageByDay([c, b, a], (ms) => new Date(ms).toISOString().slice(0, 10))
    expect(days.map((d) => [d.day, d.sessions, d.turns, d.inputTokens, d.unpricedTurns, d.topModel])).toEqual([
      ['2026-11-28', 2, 3, 54_000, 1, 'claude-haiku-5-5'],
      ['2026-11-29', 1, 1, 30_000, 0, 'claude-sonnet-5-5']
    ])
  })
})

describe('promptBreakdown', () => {
  it('splits one prompt into labelled sections, tool families and history, largest first', () => {
    const parts = promptBreakdown({
      stableChars: 12_000,
      liveChars: 2_400,
      sections: [
        { part: 'persona and style', live: false, chars: 8_000 },
        { part: 'Claude Code rules', live: false, chars: 4_000 },
        { part: 'memory', live: true, chars: 2_000 },
        { part: 'clock, place and models', live: true, chars: 400 }
      ],
      historyChars: 6_000,
      historyToolChars: 2_000,
      tools: 4,
      toolTokens: 1_410,
      toolGroups: { claude: { tools: 3, chars: 3_000 }, other: { tools: 1, chars: 1_000 } }
    })
    expect(parts.map((p) => [p.label, p.kind, p.tokens])).toEqual([
      ['persona and style', 'rules', 2_000],
      ['claude tools', 'tools', 1_058],
      ['Claude Code rules', 'rules', 1_000],
      ['conversation', 'history', 1_000],
      ['memory', 'live', 500],
      ['tool calls and results', 'history', 500],
      ['other tools', 'tools', 353],
      ['clock, place and models', 'live', 100]
    ])
  })

  it('falls back to the coarse split for traces written before sections existed', () => {
    const parts = promptBreakdown({ stableChars: 4_000, liveChars: 400, historyChars: 800, tools: 2 })
    expect(parts.map((p) => [p.label, p.tokens])).toEqual([
      ['rules', 1_000],
      ['tool definitions', 870],
      ['conversation', 200],
      ["this turn's details and memory", 100]
    ])
  })

  it('attaches the breakdown to the reply of the same turn', () => {
    const at = (name: string, turn: string, data: Record<string, unknown>): ConsoleEntry => ({ ...ev(name, data), turn })
    const s = summarizeUsage([
      at('turn.context', 'a', { stableChars: 4_000, tools: 0 }),
      at('turn.end', 'a', { metrics: { model: 'x', inputTokens: 1_000, outputTokens: 10, steps: 2 } }),
      at('turn.end', 'b', { metrics: { model: 'x', inputTokens: 1_000, outputTokens: 10 } })
    ])
    expect(s.replies[0]!.parts).toEqual([{ label: 'rules', kind: 'rules', tokens: 1_000 }])
    expect(s.replies[0]!.calls).toBe(2)
    expect(s.replies[1]!.parts).toBeUndefined()
    expect(s.replies[1]!.calls).toBe(1)
  })
})
