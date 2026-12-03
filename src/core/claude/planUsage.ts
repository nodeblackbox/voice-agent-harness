/**
 * Plan usage tracking: the claude.ai limits (5-hour session, weekly, per-model weekly such as Fable) sampled every
 * N minutes, kept as a history so the UI can show how much each 15-minute stretch used.
 *
 * Careful by design, because the endpoint (the one Claude Code's /usage reads) is undocumented and rate-limits hard:
 *  - a real request only when the last reading is older than the interval (default 15 min), or on a manual refresh
 *    no sooner than MIN_GAP_MS after the last one
 *  - after a 429 it backs off (at least 15 min, longer if the server says so) and serves the last reading
 *  - the login token is re-read from Claude Code's own file on every request, never logged, never stored here
 * Pure apart from the injected `fetchJson`, `token` and `save`, so the rules are testable.
 */
import type { CcLimit, CcPlanSample, CcProductShare } from '@shared/claude'

export const DEFAULT_EVERY_MIN = 15
export const MIN_GAP_MS = 2 * 60_000
export const BACKOFF_MS = 15 * 60_000
/** History kept: a little over a week, so the weekly window is covered. */
export const KEEP_MS = 8 * 24 * 3600_000
export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'

export interface PlanReading {
  at: number
  limits: CcLimit[]
  products: CcProductShare[]
}

export interface PlanState {
  last?: PlanReading
  fetchedAt?: number
  backoffUntil?: number
  lastError?: string
  history: CcPlanSample[]
}

type RawLimit = { kind?: string; group?: string; percent?: number; percent_precise?: number; resets_at?: string | null; is_active?: boolean; severity?: string; scope?: { model?: { display_name?: string | null } | null; surface?: string | null } | null }
type RawWindow = { utilization?: number | null; utilization_precise?: number | null; resets_at?: string | null } | null | undefined

/** A stable key and a name people read for one limit. */
function limitId(l: RawLimit): { key: string; label: string } {
  const model = l.scope?.model?.display_name
  if (l.kind === 'session') return { key: 'session', label: '5-hour limit' }
  if (l.kind === 'weekly_all') return { key: 'weekly', label: 'Weekly limit' }
  if (model) return { key: `weekly:${model.toLowerCase()}`, label: `Weekly, ${model}` }
  const k = l.kind ?? 'limit'
  return { key: k, label: k.replace(/_/g, ' ') }
}

/** The endpoint's JSON as a reading. Understands the `limits` list, and the older five_hour/seven_day fields. */
export function parseUsage(raw: unknown, at: number): PlanReading {
  const j = (raw ?? {}) as { limits?: RawLimit[] | null; five_hour?: RawWindow; seven_day?: RawWindow; seven_day_opus?: RawWindow; seven_day_sonnet?: RawWindow; seven_day_breakdown?: { rows?: Array<{ key?: string; display_name?: string; percent?: number }> | null } | null }
  const limits: CcLimit[] = []
  if (Array.isArray(j.limits) && j.limits.length) {
    for (const l of j.limits) {
      const used = l.percent_precise ?? l.percent
      if (typeof used !== 'number') continue
      limits.push({ ...limitId(l), used, resetsAt: l.resets_at ?? undefined, binding: !!l.is_active, severity: l.severity })
    }
  } else {
    const add = (key: string, label: string, w: RawWindow) => {
      const used = w?.utilization_precise ?? w?.utilization
      if (typeof used === 'number') limits.push({ key, label, used, resetsAt: w?.resets_at ?? undefined })
    }
    add('session', '5-hour limit', j.five_hour)
    add('weekly', 'Weekly limit', j.seven_day)
    add('weekly:opus', 'Weekly, Opus', j.seven_day_opus)
    add('weekly:sonnet', 'Weekly, Sonnet', j.seven_day_sonnet)
  }
  const products = (j.seven_day_breakdown?.rows ?? [])
    .filter((r) => typeof r.percent === 'number' && r.display_name)
    .map((r) => ({ name: r.display_name!, percent: r.percent! }))
  return { at, limits, products }
}

export const toSample = (r: PlanReading): CcPlanSample => ({
  at: r.at,
  used: Object.fromEntries(r.limits.map((l) => [l.key, l.used])),
  resets: Object.fromEntries(r.limits.filter((l) => l.resetsAt).map((l) => [l.key, l.resetsAt!]))
})

/** Is a real request allowed now? Scheduled: once the reading is `everyMs` old. Manual: MIN_GAP_MS. Never while backing off. */
export function mayRequest(s: PlanState, now: number, everyMs: number, manual: boolean): boolean {
  if (s.backoffUntil && now < s.backoffUntil) return false
  if (s.fetchedAt === undefined) return true
  return now - s.fetchedAt >= (manual ? Math.min(MIN_GAP_MS, everyMs) : everyMs)
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly retryAfterS?: number) {
    super(`HTTP ${status}`)
  }
}

export interface TrackerDeps {
  /** GET the usage JSON with this bearer token; throws HttpError on a non-2xx answer. */
  fetchJson: (token: string) => Promise<unknown>
  /** Claude Code's current login token, or null (no login, or an API-key login). */
  token: () => string | null
  /** Used when the token is missing or refused: the slower route that also refreshes the login. */
  fallback?: () => Promise<PlanReading | null>
  save: (s: PlanState) => void
  now?: () => number
}

/** Holds the readings and decides when to ask. */
export class PlanTracker {
  private busy: Promise<PlanState> | null = null
  constructor(public state: PlanState, private readonly deps: TrackerDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Take a reading if one is due (or asked for and allowed); always resolves to the current state. */
  sample(everyMs: number, manual = false): Promise<PlanState> {
    if (this.busy) return this.busy
    if (!mayRequest(this.state, this.now(), everyMs, manual)) return Promise.resolve(this.state)
    this.busy = this.take().finally(() => { this.busy = null })
    return this.busy
  }

  private async take(): Promise<PlanState> {
    const now = this.now()
    let reading: PlanReading | null = null
    let error: string | undefined
    let backoffUntil = 0
    const token = this.deps.token()
    try {
      if (!token) throw new HttpError(401)
      reading = parseUsage(await this.deps.fetchJson(token), now)
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) {
        backoffUntil = now + Math.max(BACKOFF_MS, (e.retryAfterS ?? 0) * 1000)
        error = `Asked too often: next check in ${Math.round((backoffUntil - now) / 60_000)} min`
      } else if (e instanceof HttpError && (e.status === 401 || e.status === 403) && this.deps.fallback) {
        // an expired token: Claude Code's own route refreshes it, so the next direct request works again
        reading = await this.deps.fallback().catch(() => null)
        if (!reading) error = 'Could not read the plan (log in to Claude Code once)'
      } else {
        error = e instanceof Error ? e.message : String(e)
      }
    }
    const history = reading && reading.limits.length ? [...this.state.history, toSample(reading)] : this.state.history
    this.state = {
      last: reading && reading.limits.length ? reading : this.state.last,
      // a failed attempt still counts as an attempt: errors must not turn into a request every minute
      fetchedAt: now,
      backoffUntil: backoffUntil || this.state.backoffUntil,
      lastError: error,
      history: history.filter((h) => now - h.at <= KEEP_MS)
    }
    this.deps.save(this.state)
    return this.state
  }
}

export { movedReset, perInterval } from '@shared/planHistory'
