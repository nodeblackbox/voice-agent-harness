/**
 * Adds up what the conversation has spent, from the same events the console shows: tokens and dollars per
 * reply (`turn.end` / `turn.cancel` metrics) and how much each tool put back into the prompt
 * (`turn.tool_end` result size). Pure, so the console can recompute it as entries arrive.
 */
import type { ConsoleEntry } from './console'

export interface ModelSpend {
  model: string
  turns: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  /** Undefined when this model has no known price. */
  costUsd?: number
}

export interface ToolSpend {
  name: string
  calls: number
  /** Rough tokens of results fed back to the model (4 characters a token). */
  resultTokens: number
}

export interface UsageSummary {
  /** Replies that reached a model. */
  turns: number
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** Dollars at list price for the replies whose model has a known price. */
  costUsd: number
  /** Replies on a model with no known price: their cost is not in `costUsd`. */
  unpricedTurns: number
  /** The most expensive prompt of the run. */
  biggestTurnTokens: number
  byModel: ModelSpend[]
  byTool: ToolSpend[]
  /** One row per reply that reached a model, oldest first: what that reply sent and cost. */
  replies: ReplyUsage[]
}

/** What one reply sent to the model. `inputTokens` is the whole prompt; the cached and written parts are inside it. */
export interface ReplyUsage {
  /** Epoch ms of the reply's end. */
  t: number
  model: string
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** Undefined when the model has no known price. */
  costUsd?: number
  /** Cut off (barge-in or stop) before it finished. */
  cancelled: boolean
}

/** One session trace file, added up: what the past conversations cost, for comparing days. */
export interface SessionUsage {
  sid: string
  /** Epoch ms of the first and last reply. */
  startedAt: number
  endedAt: number
  turns: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  costUsd: number
  unpricedTurns: number
  byModel: ModelSpend[]
}

/** Sessions added up per calendar day, oldest first. */
export interface DayUsage {
  day: string
  sessions: number
  turns: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  costUsd: number
  unpricedTurns: number
  /** Model with the most replies that day. */
  topModel?: string
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export function summarizeUsage(entries: ConsoleEntry[]): UsageSummary {
  const out: UsageSummary = { turns: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costUsd: 0, unpricedTurns: 0, biggestTurnTokens: 0, byModel: [], byTool: [], replies: [] }
  const models = new Map<string, ModelSpend>()
  const tools = new Map<string, ToolSpend>()
  for (const e of entries) {
    if (e.kind !== 'trace') continue
    const d = e.data ?? {}
    if (e.name === 'turn.tool_end') {
      const name = String(d.name ?? 'tool')
      const t = tools.get(name) ?? { name, calls: 0, resultTokens: 0 }
      t.calls += 1
      t.resultTokens += Math.ceil(n(d.resultChars) / 4)
      tools.set(name, t)
      continue
    }
    if (e.name !== 'turn.end' && e.name !== 'turn.cancel') continue
    const m = (d.metrics ?? {}) as Record<string, unknown>
    const input = n(m.inputTokens)
    const output = n(m.outputTokens)
    if (!input && !output) continue // cancelled before any model call finished
    const model = String(m.model ?? 'unknown').replace(/^[a-z]+:/, '')
    const priced = typeof m.costUsd === 'number'
    out.turns += 1
    out.inputTokens += input
    out.cacheReadTokens += n(m.cacheReadTokens)
    out.cacheWriteTokens += n(m.cacheWriteTokens)
    out.outputTokens += output
    out.biggestTurnTokens = Math.max(out.biggestTurnTokens, input)
    if (priced) out.costUsd += n(m.costUsd)
    else out.unpricedTurns += 1
    out.replies.push({ t: e.t, model, inputTokens: input, cacheReadTokens: n(m.cacheReadTokens), cacheWriteTokens: n(m.cacheWriteTokens), outputTokens: output, ...(priced ? { costUsd: n(m.costUsd) } : {}), cancelled: e.name === 'turn.cancel' })
    const s = models.get(model) ?? { model, turns: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
    s.turns += 1
    s.inputTokens += input
    s.cacheReadTokens += n(m.cacheReadTokens)
    s.outputTokens += output
    if (priced) s.costUsd = (s.costUsd ?? 0) + n(m.costUsd)
    models.set(model, s)
  }
  out.byModel = [...models.values()].sort((a, b) => b.inputTokens - a.inputTokens)
  out.byTool = [...tools.values()].sort((a, b) => b.resultTokens - a.resultTokens || b.calls - a.calls)
  return out
}

/**
 * Adds up one session trace file (`logs/sessions/<sid>.jsonl` rows: `{ t: ISO, ev, ...fields }`). Undefined when
 * the session never reached a model.
 */
export function summarizeTraceRows(sid: string, rows: Array<Record<string, unknown>>): SessionUsage | undefined {
  const entries: ConsoleEntry[] = rows.map((r, i) => {
    const { t, ev, sid: _sid, turn: _turn, ...data } = r
    const ms = typeof t === 'number' ? t : Date.parse(String(t))
    return { id: i, t: Number.isFinite(ms) ? ms : 0, kind: 'trace', level: 'info', name: String(ev ?? ''), msg: '', data }
  })
  const u = summarizeUsage(entries)
  if (!u.turns) return undefined
  return {
    sid,
    startedAt: u.replies[0]!.t,
    endedAt: u.replies.at(-1)!.t,
    turns: u.turns,
    inputTokens: u.inputTokens,
    cacheReadTokens: u.cacheReadTokens,
    outputTokens: u.outputTokens,
    costUsd: u.costUsd,
    unpricedTurns: u.unpricedTurns,
    byModel: u.byModel
  }
}

const localDay = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Sessions grouped by the day they started (local time unless `dayOf` says otherwise), oldest first. */
export function usageByDay(sessions: SessionUsage[], dayOf: (ms: number) => string = localDay): DayUsage[] {
  const days = new Map<string, DayUsage & { models: Map<string, number> }>()
  for (const s of sessions) {
    const day = dayOf(s.startedAt)
    const d = days.get(day) ?? { day, sessions: 0, turns: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, costUsd: 0, unpricedTurns: 0, models: new Map<string, number>() }
    d.sessions += 1
    d.turns += s.turns
    d.inputTokens += s.inputTokens
    d.cacheReadTokens += s.cacheReadTokens
    d.outputTokens += s.outputTokens
    d.costUsd += s.costUsd
    d.unpricedTurns += s.unpricedTurns
    for (const m of s.byModel) d.models.set(m.model, (d.models.get(m.model) ?? 0) + m.turns)
    days.set(day, d)
  }
  return [...days.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(({ models, ...d }) => {
      const top = [...models.entries()].sort((a, b) => b[1] - a[1])[0]
      return top ? { ...d, topModel: top[0] } : d
    })
}
