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
  /** Model calls this reply made: a reply that used a tool sends the prompt once per call. */
  calls: number
  /** What one copy of the prompt was made of, largest first (estimates), when the trace carried `turn.context`. */
  parts?: PromptPart[]
}

/** One piece of a reply's prompt. Tool families are separate parts with `kind: 'tools'`. */
export interface PromptPart {
  label: string
  kind: 'tools' | 'rules' | 'live' | 'history'
  tokens: number
  /** Tool definitions in this part, for tool families. */
  tools?: number
}

const tok = (chars: number): number => Math.ceil(chars / 4)

/**
 * A `turn.context` event's fields as prompt parts. Text is about 4 characters a token; tool definitions use the
 * measured total (`toolTokens`) shared between families by the size of their descriptions and schemas.
 */
export function promptBreakdown(d: Record<string, unknown>): PromptPart[] {
  const out: PromptPart[] = []
  const sections = Array.isArray(d.sections) ? (d.sections as Array<{ part?: unknown; live?: unknown; chars?: unknown }>) : []
  if (sections.length) {
    for (const x of sections) out.push({ label: String(x.part ?? 'prompt'), kind: x.live ? 'live' : 'rules', tokens: tok(n(x.chars)) })
  } else {
    if (n(d.stableChars)) out.push({ label: 'rules', kind: 'rules', tokens: tok(n(d.stableChars)) })
    if (n(d.liveChars)) out.push({ label: "this turn's details and memory", kind: 'live', tokens: tok(n(d.liveChars)) })
  }
  const toolCount = n(d.tools)
  const toolTotal = n(d.toolTokens) || (toolCount ? 330 + toolCount * 270 : 0)
  const groups = d.toolGroups && typeof d.toolGroups === 'object' ? Object.entries(d.toolGroups as Record<string, { tools?: unknown; chars?: unknown }>) : []
  const groupChars = groups.reduce((a, [, g]) => a + n(g.chars), 0)
  const groupTools = groups.reduce((a, [, g]) => a + n(g.tools), 0)
  if (groups.length && toolTotal) {
    for (const [name, g] of groups) {
      const share = groupChars ? n(g.chars) / groupChars : n(g.tools) / Math.max(1, groupTools)
      out.push({ label: name === 'other' ? 'other tools' : `${name} tools`, kind: 'tools', tokens: Math.round(toolTotal * share), tools: n(g.tools) })
    }
  } else if (toolTotal) out.push({ label: 'tool definitions', kind: 'tools', tokens: toolTotal, tools: toolCount })
  const history = n(d.historyChars)
  const toolTraffic = Math.min(history, n(d.historyToolChars))
  if (history - toolTraffic > 0) out.push({ label: 'conversation', kind: 'history', tokens: tok(history - toolTraffic) })
  if (toolTraffic > 0) out.push({ label: 'tool calls and results', kind: 'history', tokens: tok(toolTraffic) })
  return out.filter((p) => p.tokens > 0).sort((a, b) => b.tokens - a.tokens)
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
  const context = new Map<string, Record<string, unknown>>()
  for (const e of entries) {
    if (e.kind !== 'trace') continue
    const d = e.data ?? {}
    if (e.name === 'turn.context') {
      if (e.turn) context.set(e.turn, d)
      continue
    }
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
    const ctx = e.turn ? context.get(e.turn) : undefined
    out.replies.push({
      t: e.t,
      model,
      inputTokens: input,
      cacheReadTokens: n(m.cacheReadTokens),
      cacheWriteTokens: n(m.cacheWriteTokens),
      outputTokens: output,
      ...(priced ? { costUsd: n(m.costUsd) } : {}),
      cancelled: e.name === 'turn.cancel',
      calls: Math.max(1, n(m.steps)),
      ...(ctx ? { parts: promptBreakdown(ctx) } : {})
    })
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
    const { t, ev, sid: _sid, turn, ...data } = r
    const ms = typeof t === 'number' ? t : Date.parse(String(t))
    return { id: i, t: Number.isFinite(ms) ? ms : 0, kind: 'trace', level: 'info', name: String(ev ?? ''), msg: '', data, ...(typeof turn === 'string' ? { turn } : {}) }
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
