import { describe, expect, it, vi } from 'vitest'
import { BACKOFF_MS, HttpError, PlanTracker, mayRequest, movedReset, parseUsage, perInterval, type PlanState } from './planUsage'

// the endpoint's answer as seen live on 2026-12-03 (trimmed)
const LIVE = {
  five_hour: { utilization: 15, utilization_precise: 14.8, resets_at: '2026-12-03T19:20:00.049667+00:00' },
  limits: [
    { kind: 'session', percent: 15, percent_precise: 14.8, resets_at: '2026-12-03T19:20:00.049667+00:00', scope: null, is_active: true, severity: 'normal' },
    { kind: 'weekly_all', percent: 3, percent_precise: 2.8, resets_at: '2026-12-06T15:00:00.049713+00:00', scope: null, is_active: false },
    { kind: 'weekly_scoped', percent: 1, percent_precise: 0.1, resets_at: '2026-12-06T15:00:00.049963+00:00', scope: { model: { id: null, display_name: 'Fable' } }, is_active: false }
  ],
  seven_day_breakdown: { rows: [{ key: 'claude_code', display_name: 'Claude Code', percent: 83 }, { key: 'chat', display_name: 'Chats', percent: 16 }] }
}

describe('parseUsage', () => {
  it('reads every limit, per-model ones included, which one binds, and the weekly split by product', () => {
    const r = parseUsage(LIVE, 1)
    expect(r.limits.map((l) => [l.key, l.label, l.used, !!l.binding])).toEqual([
      ['session', '5-hour limit', 14.8, true],
      ['weekly', 'Weekly limit', 2.8, false],
      ['weekly:fable', 'Weekly, Fable', 0.1, false]
    ])
    expect(r.products).toEqual([{ name: 'Claude Code', percent: 83 }, { name: 'Chats', percent: 16 }])
  })
  it('falls back to the older five_hour / seven_day fields (the Claude Code route)', () => {
    const r = parseUsage({ five_hour: { utilization: 13, resets_at: 'x' }, seven_day: { utilization_precise: 2.5 } }, 1)
    expect(r.limits.map((l) => [l.key, l.used])).toEqual([['session', 13], ['weekly', 2.5]])
  })
})

describe('when to ask', () => {
  const MIN = 60_000
  it('scheduled: once the reading is an interval old; manual: two minutes; never while backing off', () => {
    const s: PlanState = { fetchedAt: 0, history: [] }
    expect(mayRequest(s, 14 * MIN, 15 * MIN, false)).toBe(false)
    expect(mayRequest(s, 15 * MIN, 15 * MIN, false)).toBe(true)
    expect(mayRequest(s, 1 * MIN, 15 * MIN, true)).toBe(false)
    expect(mayRequest(s, 2 * MIN, 15 * MIN, true)).toBe(true)
    expect(mayRequest({ ...s, backoffUntil: 30 * MIN }, 20 * MIN, 15 * MIN, true)).toBe(false)
    expect(mayRequest({ history: [] }, 0, 15 * MIN, false)).toBe(true)
  })
})

describe('PlanTracker', () => {
  const make = (fetchJson: (t: string) => Promise<unknown>, token: string | null = 'tok', fallback?: () => Promise<ReturnType<typeof parseUsage> | null>) => {
    let now = 1_000_000
    const save = vi.fn()
    const t = new PlanTracker({ history: [] }, { fetchJson, token: () => token, fallback, save, now: () => now })
    return { t, save, at: (ms: number) => { now = ms } }
  }

  it('reads, keeps the reading as history, and serves it without asking again until due', async () => {
    const fetchJson = vi.fn().mockResolvedValue(LIVE)
    const { t, save, at } = make(fetchJson)
    await t.sample(15 * 60_000)
    await t.sample(15 * 60_000)
    expect(fetchJson).toHaveBeenCalledTimes(1)
    expect(t.state.history).toHaveLength(1)
    expect(save).toHaveBeenCalledTimes(1)
    at(1_000_000 + 15 * 60_000)
    await t.sample(15 * 60_000)
    expect(fetchJson).toHaveBeenCalledTimes(2)
  })

  it('a 429 backs off at least 15 minutes (longer if told) and keeps the last reading', async () => {
    const fetchJson = vi.fn().mockResolvedValueOnce(LIVE).mockRejectedValueOnce(new HttpError(429, 3600))
    const { t, at } = make(fetchJson)
    await t.sample(60_000)
    at(1_000_000 + 60_000)
    await t.sample(60_000)
    expect(t.state.backoffUntil).toBe(1_000_000 + 60_000 + 3600_000)
    expect(t.state.last?.limits).toHaveLength(3)
    at(1_000_000 + 60_000 + BACKOFF_MS)
    await t.sample(60_000, true)
    expect(fetchJson).toHaveBeenCalledTimes(2) // still backing off: no request
  })

  it('an expired or missing login uses the slower route that refreshes it', async () => {
    const fallback = vi.fn().mockResolvedValue(parseUsage({ five_hour: { utilization: 20 } }, 5))
    const { t } = make(vi.fn().mockRejectedValue(new HttpError(401)), 'old', fallback)
    await t.sample(60_000)
    expect(fallback).toHaveBeenCalled()
    expect(t.state.last?.limits[0]?.used).toBe(20)
  })

  it('two refreshes at once make one request', async () => {
    const fetchJson = vi.fn().mockResolvedValue(LIVE)
    const { t } = make(fetchJson)
    await Promise.all([t.sample(60_000, true), t.sample(60_000, true)])
    expect(fetchJson).toHaveBeenCalledTimes(1)
  })
})

describe('perInterval', () => {
  const Q = 15 * 60_000
  const s = (at: number, used: number, reset = '2026-12-03T19:20:00.0Z') => ({ at, used: { session: used }, resets: { session: reset } })
  it('gives the rise in each interval, from zero after a reset, and nothing where there was no reading', () => {
    const samples = [s(Q * 0.5, 10), s(Q * 1.5, 14), s(Q * 2.5, 14.5), s(Q * 3.5, 3, '2026-12-04T00:20:00.0Z')]
    const r = perInterval(samples, 'session', 0, Q * 6, Q)
    expect(r.map((x) => x.used)).toEqual([null, 4, 0.5, 3, null, null])
  })
  it('the same window reported a second apart is not a reset', () => {
    expect(movedReset('2026-12-03T19:19:59.653Z', '2026-12-03T19:20:00.049Z')).toBe(false)
    expect(movedReset('2026-12-03T19:20:00Z', '2026-12-04T00:20:00Z')).toBe(true)
  })
})
