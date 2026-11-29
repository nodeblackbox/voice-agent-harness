import { rlog } from './rlog'

/** A UI thread blocked longer than this is logged as `renderer:perf renderer stalled N ms`. */
export const RENDERER_STALL_MS = 250
const EVERY_MS = 100

/**
 * Watches the renderer's main thread with a 100 ms timer: when it fires much later than asked, the
 * thread was blocked (long script, layout, GC) and the delay is logged to app.log, where
 * `scripts/freezelog/analyze.py` lines it up with the whole machine. Costs one timer tick per 100 ms.
 */
export function startRendererPerfWatch(deps: { now?: () => number; every?: (fn: () => void, ms: number) => unknown; log?: (ms: number) => void } = {}): () => void {
  const now = deps.now ?? (() => performance.now())
  const log = deps.log ?? ((ms: number) => rlog('warn', 'perf', `renderer stalled ${ms} ms`))
  let last = now()
  const h = (deps.every ?? ((fn, ms) => setInterval(fn, ms)))(() => {
    const t = now()
    const late = Math.round(t - last - EVERY_MS)
    last = t
    // a hidden window's timers are throttled to once a second by Chromium: that is not a stall
    if (late > RENDERER_STALL_MS && !(typeof document !== 'undefined' && document.hidden)) log(late)
  }, EVERY_MS)
  return () => clearInterval(h as ReturnType<typeof setInterval>)
}
