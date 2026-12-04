import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'

vi.mock('../../audio/playback', () => ({ playback: { subscribe: vi.fn(), setMuted: vi.fn(), setDuck: vi.fn(), configure: vi.fn(), setOutput: vi.fn(), cancel: vi.fn(), onSpeaking: vi.fn(), onChunk: vi.fn(), playing: false } }))
vi.mock('../../audio/cue', () => ({ cue: { start: vi.fn(), stop: vi.fn() } }))
vi.mock('../../audio/devices', () => ({ listDevices: vi.fn(), pickDefaults: vi.fn() }))

const check = vi.fn(async (p: string) => (p.includes('missing') ? { ok: false as const, error: `There is no folder at ${p}.` } : { ok: true as const, path: p.trim() === 'd:' ? 'D:\\' : p.trim() }))
const pickFolder = vi.fn(async (): Promise<string | null> => 'C:\\Users\\sam\\Projects')
;(globalThis as { window: { api?: unknown } }).window.api = { explore: { check, pickFolder } }
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../../state/store')
const { PcAccess } = await import('./PcAccess')

const settings = (explore: Partial<Settings['explore']> = {}) => ({ agentName: 'Ava', explore: { enabled: true, agent: true, edit: true, terminal: true, roots: ['D:\\Code\\app'], seeded: true, ...explore } }) as unknown as Settings

let root: Root
let host: HTMLDivElement
const updateSettings = vi.fn(async (patch: Partial<Settings>) => useStore.setState({ settings: { ...useStore.getState().settings!, ...patch } }))
const show = async () => { await act(async () => { root.render(<PcAccess />) }) }
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text) || b.getAttribute('aria-label')?.includes(text))!
const type = async (text: string) => {
  const input = addField()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const addField = () => host.querySelector('input[placeholder^="D:"]') as HTMLInputElement
const roots = () => [...host.querySelectorAll('li')].map((li) => li.textContent)
const saved = () => useStore.getState().settings!.explore

beforeEach(() => {
  check.mockClear()
  pickFolder.mockClear()
  updateSettings.mockClear()
  useStore.setState({ settings: settings(), updateSettings: updateSettings as never })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('PcAccess', () => {
  it('shows the approved folders and says access is read-only', async () => {
    await show()
    expect(roots()).toEqual(['D:\\Code\\app'])
    expect(host.textContent).toContain('Let Ava look at your files')
    expect(host.textContent).toContain('nothing can ever be deleted, moved or run')
    expect(host.textContent).toContain('Explorer may edit files')
    expect(host.textContent).toContain('Explorer may run read-only commands')
  })

  it('adds a typed folder once the main process has checked it, tidied', async () => {
    await show()
    await type('d:')
    await act(async () => { button('Add').click() })
    expect(check).toHaveBeenCalledWith('d:')
    expect(saved().roots).toEqual(['D:\\Code\\app', 'D:\\'])
    expect(roots()).toEqual(['D:\\Code\\app', 'D:\\'])
    expect(addField().value).toBe('')
  })

  it('says why a folder was not added, and does not add one twice', async () => {
    await show()
    await type('D:\\missing')
    await act(async () => { button('Add').click() })
    expect(host.querySelector('[role=alert]')!.textContent).toBe('There is no folder at D:\\missing.')
    expect(updateSettings).not.toHaveBeenCalled()
    await type('d:\\code\\app\\')
    await act(async () => { button('Add').click() })
    expect(host.querySelector('[role=alert]')!.textContent).toContain('already on the list')
    expect(saved().roots).toEqual(['D:\\Code\\app'])
  })

  it('adds a folder from the picker and removes one', async () => {
    await show()
    await act(async () => { button('Browse').click() })
    expect(saved().roots).toEqual(['D:\\Code\\app', 'C:\\Users\\sam\\Projects'])
    await act(async () => { button('Remove D:\\Code\\app').click() })
    expect(saved().roots).toEqual(['C:\\Users\\sam\\Projects'])
  })

  it('shows what each folder is, marks a voice-approved one read-only, and saves a typed description', async () => {
    const scraper = { path: 'd:\\downloads\\job-scraper\\', about: 'The job scraper project', readOnly: true }
    useStore.setState({ settings: settings({ roots: ['D:\\Code\\app', 'D:\\Downloads\\job-scraper'], notes: [scraper] }) })
    await show()
    const fields = [...host.querySelectorAll('li input')] as HTMLInputElement[]
    expect(fields.map((f) => f.value)).toEqual(['', 'The job scraper project'])
    expect(roots()).toEqual(['D:\\Code\\app', 'D:\\Downloads\\job-scraperRead-only'])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fields[0]!, '  My   app ')
      fields[0]!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { fields[0]!.focus(); fields[0]!.blur() })
    expect(saved().notes).toEqual([scraper, { path: 'D:\\Code\\app', about: 'My app' }])
    // removing a folder takes its note with it
    await act(async () => { button('Remove D:\\Downloads\\job-scraper').click() })
    expect(saved().roots).toEqual(['D:\\Code\\app'])
    expect(saved().notes).toEqual([{ path: 'D:\\Code\\app', about: 'My app' }])
  })

  it('warns when nothing is approved, and switches access and the helper', async () => {
    useStore.setState({ settings: settings({ roots: [] }) })
    await show()
    expect(host.textContent).toContain('No folders approved, so Ava cannot see any files yet.')
    const toggles = [...host.querySelectorAll('button[aria-pressed]')] as HTMLButtonElement[]
    expect(toggles).toHaveLength(4)
    await act(async () => { toggles[0]!.click() })
    expect(saved().enabled).toBe(false)
    await act(async () => { toggles[1]!.click() })
    expect(saved().agent).toBe(false)
    await act(async () => { toggles[2]!.click() })
    expect(saved().edit).toBe(false)
    await act(async () => { toggles[3]!.click() })
    expect(saved().terminal).toBe(false)
  })
})
