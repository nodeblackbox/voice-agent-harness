import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CcSession } from '@shared/claude'
import type { Project, ProjectNote, Settings } from '@shared/types'

vi.mock('../audio/playback', () => ({ playback: { subscribe: vi.fn(), setMuted: vi.fn(), setDuck: vi.fn(), configure: vi.fn(), setOutput: vi.fn(), cancel: vi.fn(), onSpeaking: vi.fn(), onChunk: vi.fn(), playing: false } }))
vi.mock('../audio/cue', () => ({ cue: { start: vi.fn(), stop: vi.fn() } }))
vi.mock('../audio/devices', () => ({ listDevices: vi.fn(), pickDefaults: vi.fn() }))

let projects: Project[] = []
let notes: ProjectNote[] = []
const api = {
  projects: {
    list: vi.fn(async () => projects),
    save: vi.fn(async () => projects),
    delete: vi.fn(async () => projects),
    files: vi.fn(),
    read: vi.fn(),
    notes: vi.fn(async () => notes),
    addNote: vi.fn(),
    updateNote: vi.fn(),
    deleteNote: vi.fn(),
    setDescription: vi.fn(async () => projects),
    setPinned: vi.fn(async () => projects),
    linkSession: vi.fn(async () => projects),
    unlinkSession: vi.fn(async () => projects),
    openInCode: vi.fn(async () => ({ ok: true })),
  },
  claude: { start: vi.fn(), pickFolder: vi.fn() },
  settings: { set: vi.fn(async (p: object) => p) },
}
;(globalThis as { window: { api?: unknown } }).window.api = api
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../state/store')
const { ProjectsView } = await import('./ProjectsView')

const project = (over: Partial<Project> = {}): Project => ({ id: 'p1', name: 'Docs', description: 'The handbook', path: 'D:\\code\\docs', sessionIds: [], createdAt: 1, ...over })
const note = (over: Partial<ProjectNote> = {}): ProjectNote => ({ id: 1, projectId: 'p1', text: 'a note', source: 'user', kind: 'note', done: false, createdAt: 1, updatedAt: 1, ...over })
const session = (over: Partial<CcSession> = {}): CcSession => ({
  id: 's1', name: 'Docs work', workspace: 'D:\\code\\docs', status: 'running', queued: [], lastSummary: '', costUsd: 0, turns: 1, createdAt: 1, updatedAt: 1, ...over,
})

let root: Root
let host: HTMLDivElement
const render = async () => { await act(async () => { root.render(<ProjectsView />) }) }
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text) || b.getAttribute('aria-label') === text) as HTMLButtonElement | undefined
const tab = (name: string) => [...host.querySelectorAll('[role=tab]')].find((t) => t.textContent?.includes(name)) as HTMLElement | undefined
const click = async (el: Element | null | undefined) => { expect(el, 'element to click').toBeTruthy(); await act(async () => { (el as HTMLElement).click() }) }
const type = async (el: Element | null, value: string) => {
  expect(el).toBeTruthy()
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  projects = [project(), project({ id: 'p2', name: 'Site', description: '', path: undefined })]
  notes = []
  api.projects.files.mockResolvedValue([
    { path: 'src', dir: true, size: 0, mtime: 1 },
    { path: 'src/index.ts', dir: false, size: 12, mtime: 1 },
    { path: 'README.md', dir: false, size: 5, mtime: 1 },
  ])
  api.projects.read.mockResolvedValue({ kind: 'text', text: 'hello from the file', size: 19, truncated: false })
  api.projects.addNote.mockResolvedValue(undefined)
  api.projects.updateNote.mockResolvedValue(undefined)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useStore.setState({ projects, settings: { projectId: '', claude: { enabled: true } } as unknown as Settings, claudeSessions: [], projectFocus: null, projectsVersion: 0, styles: [] })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Projects panel', () => {
  it('lists project cards with name, one-line description and a Claude badge', async () => {
    useStore.setState({ claudeSessions: [session()] })
    await render()
    const cards = [...host.querySelectorAll('aside button[aria-pressed]')]
    expect(cards).toHaveLength(2)
    expect(cards[0]!.textContent).toContain('Docs')
    expect(cards[0]!.textContent).toContain('The handbook')
    expect(cards[0]!.querySelector('[data-badge]')?.getAttribute('data-badge')).toBe('running')
    expect(cards[1]!.textContent).toContain('No description yet')
    expect(cards[1]!.querySelector('[data-badge]')?.getAttribute('data-badge')).toBe('none')
  })

  it('lists a pinned project first with a filled pin, and pins or unpins from the card', async () => {
    projects = [project(), project({ id: 'p2', name: 'Site', description: '', path: undefined, pinned: true })]
    useStore.setState({ projects })
    await render()
    const cards = [...host.querySelectorAll('aside button[aria-pressed]')]
    expect(cards[0]!.textContent).toContain('Site')
    expect(cards[1]!.textContent).toContain('Docs')
    expect(host.querySelector('[data-pinned="true"]')?.textContent).toContain('Site')
    await click(host.querySelector('button[aria-label="Unpin Site"]'))
    expect(api.projects.setPinned).toHaveBeenCalledWith('p2', false)
    await click(host.querySelector('button[aria-label="Pin Docs"]'))
    expect(api.projects.setPinned).toHaveBeenCalledWith('p1', true)
  })

  it('shows a linked session that is not running as linked', async () => {
    projects = [project({ path: undefined, sessionIds: ['s9'] })]
    useStore.setState({ projects, claudeSessions: [session({ id: 's9', workspace: 'E:\\elsewhere', status: 'stopped' })] })
    await render()
    expect(host.querySelector('aside [data-badge]')?.getAttribute('data-badge')).toBe('linked')
  })

  it('selects a project by clicking its card and offers File Explorer and Notes tabs', async () => {
    await render()
    expect(host.querySelector('main h1')?.textContent).toBe('Docs')
    expect([...host.querySelectorAll('[role=tab]')].map((t) => t.textContent)).toEqual(['File Explorer', 'Notes'])
    await click(host.querySelectorAll('aside button[aria-pressed]')[1])
    expect(host.querySelector('main h1')?.textContent).toBe('Site')
    expect(useStore.getState().projectFocus).toBe('p2')
    // selecting does not change which project is active
    expect(api.settings.set).not.toHaveBeenCalled()
  })

  it('opens a file in the viewer and the folder in VS Code', async () => {
    await render()
    await click(button('index.ts'))
    expect(api.projects.read).toHaveBeenCalledWith('p1', 'src/index.ts')
    // the code view loads its (syntax-colouring) editor on first use
    await vi.waitFor(async () => { await act(async () => undefined); expect(host.textContent).toContain('hello from the file') }, { timeout: 8000 })
    expect(host.textContent).toContain('TypeScript')
    expect(host.textContent).toContain('Read only')
    await click(button('Open in VS Code'))
    expect(api.projects.openInCode).toHaveBeenCalledWith('p1')
  })

  it('edits the description from the header', async () => {
    await render()
    const input = host.querySelector('input[aria-label="Project description"]')
    await type(input, 'The team handbook')
    await act(async () => { (input as HTMLInputElement).focus() })
    await type(input, 'The team handbook!')
    await type(input, 'The team handbook')
    await act(async () => { (input as HTMLInputElement).blur() })
    expect(api.projects.setDescription).toHaveBeenCalledWith('p1', 'The team handbook')
  })

  it('adds a todo, bullet and note, ticks a todo, and deletes an entry', async () => {
    notes = [note({ id: 7, kind: 'todo', text: 'write intro' }), note({ id: 8, kind: 'bullet', text: 'uses pandoc' })]
    await render()
    await click(tab('Notes'))
    expect(host.textContent).toContain('2 entries, 0 of 1 todos done')
    expect(host.querySelector('[data-kind=bullet]')?.textContent).toContain('uses pandoc')

    await click(host.querySelector('input[type=checkbox]'))
    expect(api.projects.updateNote).toHaveBeenCalledWith(7, { done: true })

    await click(button('Todo'))
    await type(host.querySelector('textarea'), 'ship it')
    await click(button('Add todo'))
    expect(api.projects.addNote).toHaveBeenCalledWith('p1', 'ship it', 'todo')

    await click(button('Delete entry'))
    expect(api.projects.deleteNote).toHaveBeenCalledWith(7)
  })

  it('edits an entry by hand, including its type', async () => {
    notes = [note({ id: 3, text: 'old wording' })]
    await render()
    await click(tab('Notes'))
    await click(button('Edit entry'))
    const box = host.querySelector('textarea[aria-label="Edit entry"]')
    await type(box, 'new wording')
    const pickers = [...host.querySelectorAll('[aria-label="Entry type"]')]
    await click([...pickers[0]!.querySelectorAll('button')].find((b) => b.textContent?.includes('Todo')))
    await click(button('Save'))
    expect(api.projects.updateNote).toHaveBeenCalledWith(3, { text: 'new wording', kind: 'todo' })
  })

  it('makes a project active only from its own button', async () => {
    await render()
    await click(button('Make active'))
    expect(api.settings.set).toHaveBeenCalledWith({ projectId: 'p1' })
  })

  it('starts Claude in the project folder and links the session', async () => {
    api.claude.start.mockResolvedValue({ ok: true, session: session({ id: 'new1' }) })
    await render()
    await click(button('Start Claude here'))
    expect(api.claude.start).toHaveBeenCalledWith('Docs', undefined, 'D:\\code\\docs')
    expect(api.projects.linkSession).toHaveBeenCalledWith('p1', 'new1')
  })

  it('unlinks a session that was linked by hand', async () => {
    projects = [project({ sessionIds: ['s1'] })]
    useStore.setState({ projects, claudeSessions: [session({ workspace: 'E:\\elsewhere' })] })
    await render()
    await click(button('Unlink Docs work'))
    expect(api.projects.unlinkSession).toHaveBeenCalledWith('p1', 's1')
  })

  it('guides the user when there are no projects', async () => {
    projects = []
    useStore.setState({ projects })
    await render()
    expect(host.textContent).toContain('No projects yet')
    expect(host.textContent).toContain('Pick a project, or add one')
  })
})
