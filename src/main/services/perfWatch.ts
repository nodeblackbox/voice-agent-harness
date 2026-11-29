import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks'

/** A blocked main event loop longer than this is traced as `perf.stall`. */
export const STALL_MS = 250

export interface ProcessMetric {
  type: string
  pid: number
  cpu: number
  memMB: number
}

export interface PerfWatchOptions {
  trace: (ev: string, data: Record<string, unknown>) => void
  /** `VA_PERF=1`: also trace `perf.tick` every `tickMs` (line the app up with scripts/freezelog). */
  tick?: boolean
  tickMs?: number
  /** Electron's per-process metrics (`app.getAppMetrics()`), mapped; only read on ticks. */
  metrics?: () => ProcessMetric[]
  /** Called every second with that second's worst main-loop delay (the stall profiler hooks in here). */
  onSecond?: (maxMs: number) => void
  /** Extra fields for each perf.tick (e.g. whether Chromium's accessibility mode is on). */
  extra?: () => Record<string, unknown>
  /** Test seams. */
  histogram?: () => Pick<IntervalHistogram, 'enable' | 'disable' | 'reset' | 'max' | 'percentile'>
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (h: unknown) => void
}

/**
 * Watches the main process's event loop. Every second it reads the worst delay; a stall over
 * STALL_MS is traced as `perf.stall{proc: 'main', ms}`. With `tick`, a `perf.tick` every few seconds
 * carries the worst and p99 delay and Electron's per-process CPU/memory, so a gap in the ticks shows
 * when main itself was frozen. Cheap: one histogram sample every 20 ms inside libuv.
 */
export function startPerfWatch(opts: PerfWatchOptions): () => void {
  const h = opts.histogram?.() ?? monitorEventLoopDelay({ resolution: 20 })
  h.enable()
  const every = opts.setInterval ?? ((fn, ms) => setInterval(fn, ms).unref())
  const stop = opts.clearInterval ?? ((x) => clearInterval(x as NodeJS.Timeout))
  const tickEvery = Math.max(1, Math.round((opts.tickMs ?? 5000) / 1000))
  let n = 0
  let worst = 0
  let p99 = 0
  const timer = every(() => {
    const max = Math.round(h.max / 1e6)
    worst = Math.max(worst, max)
    p99 = Math.max(p99, Math.round(h.percentile(99) / 1e6))
    h.reset()
    if (max > STALL_MS) opts.trace('perf.stall', { proc: 'main', ms: max })
    opts.onSecond?.(max)
    if (opts.tick && ++n % tickEvery === 0) {
      let procs: ProcessMetric[] | undefined
      try {
        procs = opts.metrics?.()
      } catch {
        procs = undefined
      }
      let extra: Record<string, unknown> = {}
      try {
        extra = opts.extra?.() ?? {}
      } catch {
        extra = {}
      }
      opts.trace('perf.tick', { mainLagMaxMs: worst, mainLagP99Ms: p99, ...extra, ...(procs ? { procs } : {}) })
      worst = 0
      p99 = 0
    }
  }, 1000)
  return () => {
    stop(timer)
    h.disable()
  }
}
