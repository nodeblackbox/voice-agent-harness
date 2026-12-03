/** Plan usage history helpers, shared by the main process and the usage card. Pure. */
import type { CcPlanSample } from './claude'

/** The window reset between two readings: its reset time moved on (the same window reports times a second apart). */
export function movedReset(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const ta = Date.parse(a), tb = Date.parse(b)
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(tb - ta) > 5 * 60_000
}

/**
 * How much of a limit each interval used, from the samples: the rise between the readings either side of each
 * boundary. A window that reset in between counts from zero. null where no reading covers the interval (app closed).
 */
export function perInterval(samples: CcPlanSample[], key: string, from: number, to: number, stepMs: number): Array<{ start: number; used: number | null }> {
  const pts = samples.filter((s) => typeof s.used[key] === 'number').sort((a, b) => a.at - b.at)
  const out: Array<{ start: number; used: number | null }> = []
  for (let start = from; start < to; start += stepMs) {
    const end = start + stepMs
    // readings inside the interval, plus the last one before it as the baseline
    const before = [...pts].reverse().find((p) => p.at <= start)
    const inside = pts.filter((p) => p.at > start && p.at <= end)
    if (!inside.length) { out.push({ start, used: before && pts.some((p) => p.at > end) ? 0 : null }); continue }
    let used = 0
    let prev = before
    for (const p of inside) {
      const v = p.used[key]!
      if (!prev) { prev = p; continue }
      const reset = movedReset(prev.resets[key], p.resets[key])
      used += reset ? v : Math.max(0, v - prev.used[key]!)
      prev = p
    }
    out.push({ start, used: before || inside.length > 1 ? used : null })
  }
  return out
}
