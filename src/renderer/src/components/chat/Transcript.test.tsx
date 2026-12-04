import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMessage, ToolActivity } from '@shared/types'

vi.mock('../../audio/playback', () => ({ playback: { subscribe: vi.fn(), setMuted: vi.fn(), setDuck: vi.fn(), configure: vi.fn(), setOutput: vi.fn(), cancel: vi.fn(), onSpeaking: vi.fn(), onChunk: vi.fn(), playing: false } }))
vi.mock('../../audio/cue', () => ({ cue: { start: vi.fn(), stop: vi.fn() } }))
vi.mock('../../audio/devices', () => ({ listDevices: vi.fn(), pickDefaults: vi.fn() }))
vi.mock('../diagram/DiagramCard', () => ({ DiagramCard: () => null, InlineDiagram: () => null }))
vi.mock('../VoiceBars', () => ({ VoiceBars: () => null }))

;(globalThis as { window: { api?: unknown } }).window.api = { speak: { message: vi.fn(), stop: vi.fn() }, shell: { open: vi.fn() }, memory: { confirm: vi.fn() } }
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../../state/store')
const { Transcript, transcriptRows } = await import('./Transcript')

const msg = (over: Partial<ChatMessage>): ChatMessage => ({ id: crypto.randomUUID(), turnId: 't1', sessionId: 's', role: 'assistant', text: '', createdAt: 1, ...over })
const step = (id: string, tool: Partial<ToolActivity>, turnId = 't1'): ChatMessage =>
  msg({ id, turnId, role: 'tool', text: tool.name ?? 'x', tool: { name: 'claude_list', label: 'Listing sessions', kind: 'claude', status: 'done', startedAt: 0, endedAt: 12, ...tool } })

const BRIEF = "## Task\nRedesign the reply layout.\n\n---\n\n## The user's own words\n\nWord for word as speech recognition heard their latest message: expect filler.\n\n> Where is the thinking, isn't there supposed to be a whole separate section for it"

let root: Root
let host: HTMLDivElement
const show = async (messages: ChatMessage[]) => {
  useStore.setState({ messages, agentState: 'idle', partial: '', listening: false, activeSessionId: 's', speaking: null, chunkTexts: {}, pendingSave: null, thinkingReason: null } as never)
  await act(async () => { root.render(<Transcript />) })
}
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }) }

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('transcriptRows', () => {
  it('gathers a turn: its steps and its reply are one row, the user message its own', () => {
    const user = msg({ id: 'u', role: 'user', text: 'commit, and redesign the replies' })
    const rows = transcriptRows([user, step('a', {}), step('b', {}), msg({ id: 'r', text: 'Done.' }), msg({ id: 'r2', turnId: 't2', text: 'Asked job scraper to commit.' })])
    expect(rows).toHaveLength(3)
    expect(rows[1]).toMatchObject({ turn: { key: 't1', tools: [{ id: 'a' }, { id: 'b' }], assistant: { id: 'r' } } })
    expect(rows[2]).toMatchObject({ turn: { key: 't2', tools: [], assistant: { id: 'r2' } } })
  })
})

describe('Transcript: one turn of the assistant', () => {
  it('shows the thinking, the steps and the reply as three separate parts, in that order', async () => {
    await show([
      msg({ id: 'u', role: 'user', text: 'commit them, and where is the thinking?', via: 'voice' }),
      step('a', { name: 'claude_send', label: 'Sending to Claude', summary: 'job scraper · Commit the two changed files', detail: 'sending', input: { session: 'job scraper', prompt: 'Commit the two changed files.' } }),
      step('b', { summary: '', detail: '15 sessions' }),
      msg({ id: 'r', thinking: 'Two asks here.\nFirst the commit, then the design job.', thinkingMs: 3200, text: 'Done. I queued the commit.\n\nHere is what I heard:\n- a separate thinking section\n- a clear hierarchy\n\nDo you want the fix in the UI?' })
    ])
    const turn = host.querySelector('[data-turn="t1"]')!
    const parts = [...turn.children].map((c) => c.getAttribute('aria-label') ?? 'reply')
    expect(parts).toEqual(['Thinking', 'Steps', 'reply'])
    // thinking: folded to its header and last line once the words are out; a click opens it
    const thinking = turn.querySelector('[aria-label="Thinking"]')!
    expect(thinking.textContent).toContain('Thought for 3.2 s')
    expect(thinking.textContent).toContain('First the commit, then the design job.')
    expect(thinking.textContent).not.toContain('Two asks here.')
    await click(thinking.querySelector('button'))
    expect(thinking.textContent).toContain('Two asks here.')
    // steps: one block, a row each
    const steps = turn.querySelector('[aria-label="Steps"]')!
    expect(steps.textContent).toContain('Sending to Claude')
    expect(steps.textContent).toContain('15 sessions')
    // reply: a list and the closing question set apart
    expect([...turn.querySelectorAll('[role="listitem"]')].map((li) => li.textContent)).toEqual(['a separate thinking section', 'a clear hierarchy'])
    expect(turn.querySelector('[aria-label="Question for you"]')?.parentElement?.textContent).toBe('Do you want the fix in the UI?')
  })

  it('a step that handed a task to a session opens to the brief and your own words', async () => {
    await show([
      step('a', { name: 'claude_send', label: 'Sending to Claude', summary: 'restyle · Redesign the reply layout', detail: 'sending', input: { session: 'restyle', prompt: 'Redesign the reply layout.' }, briefs: [{ session: 'Restyle projects panel', text: BRIEF }] }),
      msg({ id: 'r', text: 'Sent.' })
    ])
    const row = host.querySelector('[aria-label="Steps"] [role="button"]')!
    expect(host.textContent).not.toContain('Your own words')
    await click(row)
    expect(host.textContent).toContain('Handed to Restyle projects panel')
    expect(host.textContent).toContain('Redesign the reply layout.')
    expect(host.textContent).toContain('Your own words, sent with it')
    expect(host.textContent).toContain("Where is the thinking, isn't there supposed to be a whole separate section for it")
  })

  it('while it thinks there is the thinking, open and live, and no empty bubble', async () => {
    await show([msg({ id: 'r', streaming: true, thinking: 'Working out which session this belongs to.' })])
    const thinking = host.querySelector('[aria-label="Thinking"]')!
    expect(thinking.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')
    expect(thinking.textContent).toContain('Working out which session')
    expect(host.querySelector('[aria-label="Copy"]')).toBeNull()
  })

  it('marks where the user cut in, across paragraphs', async () => {
    await show([msg({ id: 'r', interrupted: true, text: 'Done. I queued it.\n\nI have not started the rest.', spokenText: 'Done. I queued it.', unspokenText: '\n\nI have not started the rest.' })])
    const unspoken = host.querySelector('[title="generated but never spoken"]')!
    expect(unspoken.textContent).toBe('I have not started the rest.')
    expect(host.querySelector('[title="you cut in here"]')).toBeTruthy()
  })
})
