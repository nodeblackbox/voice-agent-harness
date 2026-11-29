import { describe, expect, it, vi } from 'vitest'
import { RENDERER_STALL_MS, startRendererPerfWatch } from './perfWatch'
import { lateReason } from '../audio/playback'

describe('startRendererPerfWatch', () => {
  it('logs a tick that came much later than 100 ms, and not an on-time one', () => {
    let t = 0
    let fn: () => void = () => undefined
    const log = vi.fn()
    startRendererPerfWatch({ now: () => t, every: (f) => ((fn = f), 1), log })
    t = 105
    fn()
    expect(log).not.toHaveBeenCalled()
    t += 100 + RENDERER_STALL_MS + 400
    fn()
    expect(log).toHaveBeenCalledWith(RENDERER_STALL_MS + 400)
  })
})

describe('lateReason', () => {
  it('blames the Windows voice when the chunk waited while it spoke', () => {
    expect(lateReason(2, 46612, 0, 30, 46612, { from: 10, to: 46600 })).toBe('seq 2 scheduled 46612 ms after it arrived (decode 30 ms, then waited 46582 ms); queued behind the Windows voice')
  })

  it('blames slow decoding, or the UI thread when nothing else explains the wait', () => {
    expect(lateReason(1, 900, 0, 800, 900, { from: -1, to: -1 })).toMatch(/decoding was slow$/)
    expect(lateReason(1, 900, 0, 20, 900, { from: -1, to: -1 })).toMatch(/the UI thread is busy$/)
  })
})
