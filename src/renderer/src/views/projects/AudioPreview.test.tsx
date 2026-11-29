import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../audio/playback', () => ({ playback: { subscribe: vi.fn(), setMuted: vi.fn(), setDuck: vi.fn(), configure: vi.fn(), setOutput: vi.fn(), cancel: vi.fn(), onSpeaking: vi.fn(), onChunk: vi.fn(), playing: false } }))
vi.mock('../../audio/cue', () => ({ cue: { start: vi.fn(), stop: vi.fn() } }))
vi.mock('../../audio/devices', () => ({ listDevices: vi.fn(), pickDefaults: vi.fn() }))

const read = vi.fn()
;(globalThis as { window: { api?: unknown } }).window.api = { projects: { read } }
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { ProjectViewer } = await import('./ProjectViewer')
const { AudioPreview } = await import('./AudioPreview')

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('audio preview', () => {
  it.each(['mp3', 'wav', 'ogg', 'm4a', 'flac'])('shows a native player for .%s that loads the file from the project route, without reading its bytes as text', async (e) => {
    await act(async () => { root.render(<ProjectViewer projectId="p 1" rel={`sounds/a b.${e}`} size={2048} mtime={7} onOpenFile={() => undefined} />) })
    const a = host.querySelector('audio') as HTMLAudioElement
    expect(a).toBeTruthy()
    expect(a.controls).toBe(true)
    expect(a.getAttribute('src')).toBe(`ccws://projects/p%201/sounds/a%20b.${e}?v=7`)
    expect(read).not.toHaveBeenCalled()
    expect(host.textContent).toContain(`a b.${e}`)
  })

  it('shows the length once it is known and the reason when the file cannot be played', async () => {
    await act(async () => { root.render(<AudioPreview src="ccws://projects/p/a.mp3" name="a.mp3" size={1024} />) })
    const a = host.querySelector('audio') as HTMLAudioElement
    Object.defineProperty(a, 'duration', { value: 125, configurable: true })
    await act(async () => { a.dispatchEvent(new Event('loadedmetadata')) })
    expect(host.textContent).toContain('2:05')
    Object.defineProperty(a, 'error', { value: { code: 4 }, configurable: true })
    await act(async () => { a.dispatchEvent(new Event('error')) })
    expect(host.querySelector('[role=alert]')?.textContent).toContain('not supported')
  })
})
