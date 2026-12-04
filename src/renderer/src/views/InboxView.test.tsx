import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionReport } from '@shared/followup'

const reportsApi = {
  list: vi.fn(async () => []),
  read: vi.fn(async () => []),
  act: vi.fn(async () => ({ ok: true }) as { ok: true } | { ok: false; error: string }),
  clear: vi.fn(async () => [])
}
;(globalThis as { window: { api?: unknown } }).window.api = { reports: reportsApi }
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../state/store')
const { InboxView, ago } = await import('./InboxView')

const report = (over: Partial<SessionReport>): SessionReport => ({ id: 'r1', at: Date.now() - 5 * 60_000, sessionId: 's1', session: 'job scraper', verdict: 'done', headline: 'It added the cost report', summary: 'Added **the report** and pushed it.', read: false, ...over })

let root: Root
let host: HTMLDivElement
const updateSettings = vi.fn(async () => undefined)
const show = async (reports: SessionReport[]) => {
  useStore.setState({ reports, settings: { claude: { enabled: true, followUp: { mode: 'auto', model: '' } } }, updateSettings } as never)
  await act(async () => { root.render(<InboxView />) })
}
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }) }
const type = async (el: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('ago', () => {
  it('reads as a person would say it', () => {
    const now = new Date('2026-12-04T12:00:00').getTime()
    expect(ago(now - 20_000, now)).toBe('just now')
    expect(ago(now - 12 * 60_000, now)).toBe('12 min ago')
    expect(ago(now - 3 * 3600_000, now)).toBe('3 h ago')
  })
})

describe('InboxView', () => {
  it('puts what waits on you above the rest', async () => {
    await show([
      report({ id: 'a', verdict: 'done' }),
      report({ id: 'b', session: 'restyle', verdict: 'needs_you', headline: 'The work is on a branch', question: 'Merge it into main?' }),
      report({ id: 'c', session: 'nova', verdict: 'suggested', headline: 'It planned but built nothing', next: 'Build the plan now.' })
    ])
    const sections = [...host.querySelectorAll('section')].map((s) => [s.getAttribute('aria-label'), s.querySelectorAll('article').length])
    expect(sections).toEqual([['Waiting on you', 2], ['Reports', 1]])
    expect(host.textContent).toContain('Merge it into main?')
    expect(host.textContent).toContain('Build the plan now.')
  })

  it('says so when nothing is waiting, and explains itself when empty', async () => {
    await show([report({})])
    expect(host.textContent).toContain('nothing is waiting on you')
    await show([])
    expect(host.textContent).toContain('Nothing yet.')
  })

  it('an answer typed under a question goes to that session', async () => {
    await show([report({ id: 'b', verdict: 'needs_you', question: 'Merge it into main?' })])
    expect(button('Answer')?.disabled).toBe(true)
    await type(host.querySelector('textarea')!, 'Yes, merge it.')
    await click(button('Answer'))
    expect(reportsApi.act).toHaveBeenCalledWith('b', 'reply', 'Yes, merge it.')
  })

  it('a suggested step can be sent as it is, changed first, or dismissed', async () => {
    await show([report({ id: 'c', verdict: 'suggested', next: 'Build the plan now.' })])
    await click(button('Send it'))
    expect(reportsApi.act).toHaveBeenLastCalledWith('c', 'send', '')
    await click(button('Change it first'))
    await type(host.querySelector('textarea')!, 'Build only step one.')
    await click(button('Send it'))
    expect(reportsApi.act).toHaveBeenLastCalledWith('c', 'send', 'Build only step one.')
    await click(button('Dismiss'))
    expect(reportsApi.act).toHaveBeenLastCalledWith('c', 'dismiss', '')
  })

  it('shows why a send failed', async () => {
    reportsApi.act.mockResolvedValueOnce({ ok: false, error: 'That session is gone.' })
    await show([report({ id: 'c', verdict: 'suggested', next: 'Build it.' })])
    await click(button('Send it'))
    expect(host.textContent).toContain('That session is gone.')
  })

  it('opening a report shows what was asked and the reply, and marks it read', async () => {
    await show([report({ id: 'a', ask: 'add a cost report to the scraper', reason: 'The report exists and is pushed.', changedFiles: 2 })])
    expect(host.querySelector('[aria-label="Unread"]')).toBeTruthy()
    expect(host.textContent).not.toContain('What you asked')
    await click(host.querySelector('article [role="button"]'))
    expect(host.textContent).toContain('add a cost report to the scraper')
    expect(host.textContent).toContain('The report exists and is pushed.')
    expect(host.textContent).toContain('2 uncommitted files')
    // the reply is rendered as Markdown, not shown raw
    expect(host.textContent).toContain('Added the report and pushed it.')
    expect(reportsApi.read).toHaveBeenCalledWith(['a'])
  })

  it('the mode switch changes how far the assistant goes by itself', async () => {
    await show([])
    const radios = [...host.querySelectorAll('[role="radio"]')]
    expect(radios.map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([['Off', 'false'], ['Report', 'false'], ['Carry on', 'true']])
    await click(radios[1])
    expect(updateSettings).toHaveBeenCalledWith({ claude: { enabled: true, followUp: { mode: 'report', model: '' } } })
  })
})
