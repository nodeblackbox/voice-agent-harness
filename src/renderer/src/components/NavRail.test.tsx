// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Bot, MessageSquare, Settings } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavRail } from './NavRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const items = [
  { id: 'chat', icon: MessageSquare, label: 'Chat', blurb: 'Talk or type' },
  { id: 'claude', icon: Bot, label: 'Claude Code', blurb: 'Coding sessions' }
]
const footer = { id: 'settings', icon: Settings, label: 'Settings', blurb: 'Voice, models, keys' }

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const nav = () => host.querySelector('nav[aria-label="Views"]') as HTMLElement

describe('NavRail', () => {
  it('slides open with labels after a short hover, and closes when the mouse leaves', async () => {
    const onPick = vi.fn()
    await act(async () => root.render(<NavRail items={items} footer={footer} active="claude" onPick={onPick} />))
    expect(nav().dataset.open).toBeUndefined()
    await act(async () => { nav().dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(nav().dataset.open).toBeUndefined() // passing across does not flash it open
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(nav().dataset.open).toBe('true')
    expect(nav().textContent).toContain('Coding sessions')
    await act(async () => { nav().dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    expect(nav().dataset.open).toBeUndefined()
  })

  it('marks the current view and picks another on click', async () => {
    const onPick = vi.fn()
    await act(async () => root.render(<NavRail items={items} footer={footer} active="claude" onPick={onPick} />))
    expect(host.querySelector('button[aria-label="Claude Code"]')!.getAttribute('aria-current')).toBe('page')
    await act(async () => { (host.querySelector('button[aria-label="Settings"]') as HTMLElement).click() })
    expect(onPick).toHaveBeenCalledWith('settings')
  })
})
