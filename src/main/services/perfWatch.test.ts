import { describe, expect, it, vi } from 'vitest'
import { STALL_MS, startPerfWatch } from './perfWatch'

function harness(tick = false) {
  let maxNs = 0
  const h = { enable: vi.fn(), disable: vi.fn(), reset: vi.fn(), get max() { return maxNs }, percentile: vi.fn(() => maxNs / 2) }
  let fn: () => void = () => undefined
  const trace = vi.fn()
  const stop = startPerfWatch({
    trace,
    tick,
    tickMs: 2000,
    metrics: () => [{ type: 'GPU', pid: 7, cpu: 3, memMB: 120 }],
    histogram: () => h as never,
    setInterval: (f) => {
      fn = f
      return 1
    },
    clearInterval: vi.fn()
  })
  return { trace, stop, h, second: (ms: number) => ((maxNs = ms * 1e6), fn()) }
}

describe('startPerfWatch', () => {
  it('traces a main-loop stall over the threshold and nothing for a quiet second', () => {
    const { trace, second } = harness()
    second(40)
    expect(trace).not.toHaveBeenCalled()
    second(STALL_MS + 600)
    expect(trace).toHaveBeenCalledWith('perf.stall', { proc: 'main', ms: STALL_MS + 600 })
  })

  it('with ticks on, reports the worst delay of the period and the per-process metrics', () => {
    const { trace, second } = harness(true)
    second(30)
    second(90)
    expect(trace).toHaveBeenCalledWith('perf.tick', { mainLagMaxMs: 90, mainLagP99Ms: 45, procs: [{ type: 'GPU', pid: 7, cpu: 3, memMB: 120 }] })
    trace.mockClear()
    second(10)
    second(20)
    expect(trace).toHaveBeenCalledWith('perf.tick', expect.objectContaining({ mainLagMaxMs: 20 }))
  })

  it('stops the histogram when stopped', () => {
    const { stop, h } = harness()
    stop()
    expect(h.disable).toHaveBeenCalled()
  })
})
