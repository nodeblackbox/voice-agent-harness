import { beforeEach, describe, expect, it, vi } from 'vitest'

const started: string[] = []
const stopped: string[] = []
const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() })
const ctx = {
  currentTime: 0,
  createGain: () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() }),
  createBufferSource: () => {
    const s = { buffer: null as unknown, loop: false, onended: null, connect: vi.fn(), disconnect: vi.fn(), start: () => started.push(String((s.buffer as { name: string }).name)), stop: () => stopped.push(String((s.buffer as { name: string }).name)) }
    return s
  },
  decodeAudioData: async (a: ArrayBuffer) => ({ name: new TextDecoder().decode(a), duration: 2 })
}
vi.mock('./playback', () => ({ playback: { context: () => ctx, master: () => ({}) } }))
vi.mock('../assets/sounds/thinking_echo.wav', () => ({ default: 'echo' }))
vi.mock('../assets/sounds/thinking_heartbeat.wav', () => ({ default: 'heartbeat' }))
vi.mock('../assets/sounds/thinking_hum.wav', () => ({ default: 'hum' }))
vi.mock('../assets/sounds/thinking_rise.wav', () => ({ default: 'rise' }))

import { thinkingSound } from './thinkingSound'

beforeEach(() => {
  started.length = 0
  stopped.length = 0
  thinkingSound.stop()
  vi.stubGlobal('fetch', async (url: string) => ({ arrayBuffer: async () => new TextEncoder().encode(url).buffer }))
})

describe('thinkingSound', () => {
  it('plays the chosen loop', async () => {
    await thinkingSound.start('rise')
    expect(started).toEqual(['rise'])
    expect(thinkingSound.on).toBe(true)
  })

  it('a stop while the sound is still loading wins', async () => {
    const p = thinkingSound.start('hum')
    thinkingSound.stop()
    await p
    expect(started).toEqual([])
    expect(thinkingSound.on).toBe(false)
  })

  it('a second start replaces the first; silent plays nothing', async () => {
    await thinkingSound.start('heartbeat')
    await thinkingSound.start('rise')
    expect(started).toEqual(['heartbeat', 'rise'])
    await thinkingSound.start('off')
    expect(started).toHaveLength(2)
  })
})
