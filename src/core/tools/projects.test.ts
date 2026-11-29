import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CcSession } from '@shared/claude'
import { MemoryStore } from '../memory/store'
import { findProject, projectTools, type ProjectToolDeps } from './projects'

const session = (over: Partial<CcSession> = {}): CcSession => ({
  id: 'cc1', name: 'Docs work', workspace: 'D:\\code\\docs', status: 'idle', queued: [], lastSummary: '', costUsd: 0, turns: 0, createdAt: 1, updatedAt: 1, ...over
})

let dir: string
let store: MemoryStore
let sessions: CcSession[]
let active = ''
const changed = vi.fn()
const start = vi.fn()

function setup(over: Partial<ProjectToolDeps> = {}) {
  const tools = projectTools({
    store,
    folders: () => [{ name: 'landing-page', path: 'D:\\ws\\landing-page' }],
    activate: (id) => { active = id },
    changed,
    show: vi.fn(),
    activeId: () => active,
    isDir: () => true,
    claude: {
      list: () => sessions,
      find: (ref?: string) => {
        const hit = sessions.filter((s) => s.name.toLowerCase().includes((ref ?? '').toLowerCase()))
        return hit.length === 1 ? { ok: true, session: hit[0]! } : { ok: false, error: `No session called "${ref}".` }
      },
      start
    },
    ...over
  })
  // like the AI SDK, run the input through the tool's schema first so its defaults apply
  return (name: string, input: Record<string, unknown> = {}) =>
    tools[name]!.execute!((tools[name]!.inputSchema as { parse(v: unknown): unknown }).parse(input), { toolCallId: '1', messages: [], abortSignal: undefined, context: undefined as never }) as Promise<Record<string, unknown>>
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'va-ptools-'))
  store = new MemoryStore(join(dir, 'm.sqlite'))
  sessions = []
  active = ''
  vi.clearAllMocks()
  start.mockImplementation((name: string, _task: string | undefined, o: { folder?: string }) => ({ ok: true, session: session({ id: 'cc-new', name, workspace: o.folder ?? '' }) }))
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('findProject', () => {
  it('prefers an exact name, then a name containing what was said, then all its words', () => {
    const ps = [{ id: '1', name: 'Voice Agent', createdAt: 1 }, { id: '2', name: 'Voice Agent Docs', createdAt: 1 }]
    expect(findProject(ps, 'voice agent')?.id).toBe('1')
    expect(findProject(ps, 'docs')?.id).toBe('2')
    expect(findProject(ps, 'nothing')).toBeUndefined()
  })
})

describe('add_project and list_projects', () => {
  it('adds a project with a folder and description, and lists names and descriptions only', async () => {
    const run = setup()
    expect(await run('add_project', { name: 'Docs', folder: 'D:\\code\\docs', description: 'The handbook' })).toMatchObject({ status: 'added', project: 'Docs' })
    await run('add_project', { name: 'Bare' })
    expect(changed).toHaveBeenCalledTimes(2)
    const { projects } = await run('list_projects')
    expect(projects).toBe('Docs: The handbook\nBare')
    expect(String(projects)).not.toContain('code')
  })

  it('refuses a missing folder, reports a duplicate, and resolves a folder name from the projects folder', async () => {
    expect(await setup({ isDir: () => false })('add_project', { name: 'X', folder: 'D:\\nope' })).toMatchObject({ error: expect.stringContaining('no folder at') })
    const run = setup()
    await run('add_project', { name: 'Landing', folder: 'landing-page' })
    expect(store.projects()[0]?.path).toBe('D:\\ws\\landing-page')
    expect(await run('add_project', { name: 'landing' })).toMatchObject({ status: 'exists' })
    expect(await run('add_project', { name: 'Other', folder: 'relative/dir' })).toMatchObject({ error: expect.stringContaining('full path') })
  })

  it('says so when there are no projects, and marks the active one', async () => {
    const run = setup()
    expect(await run('list_projects')).toEqual({ projects: 'No projects yet.' })
    await run('add_project', { name: 'Docs' })
    active = store.projects()[0]!.id
    expect((await run('list_projects')).projects).toBe('Docs (active)')
  })
})

describe('open_project', () => {
  it('opens a project by name, and adds one from a projects-folder folder of that name', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs' })
    expect(await run('open_project', { name: 'docs' })).toMatchObject({ status: 'opened', project: 'Docs' })
    expect(active).toBe(store.projects()[0]!.id)
    expect(await run('open_project', { name: 'landing page' })).toMatchObject({ status: 'opened', added_from_projects_folder: true })
    expect(store.projects()).toHaveLength(2)
    expect(await run('open_project', { name: 'zzz' })).toMatchObject({ error: expect.stringContaining('No project or projects-folder') })
  })
})

describe('descriptions and notes', () => {
  it('sets a description, and defaults to the active project', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs' })
    await run('add_project', { name: 'Site' })
    expect(await run('set_project_description', { project: 'site', description: 'Marketing site' })).toMatchObject({ status: 'set', project: 'Site' })
    expect(await run('set_project_description', { description: 'x' })).toMatchObject({ error: expect.stringContaining('No project is active') })
    active = store.projects()[0]!.id
    await run('set_project_description', { description: 'The handbook' })
    expect(store.projects().map((p) => p.description)).toEqual(['The handbook', 'Marketing site'])
    expect(await run('set_project_description', { project: 'Docs', description: '' })).toMatchObject({ status: 'cleared' })
  })

  it('adds notes of each kind and reads one project back, todos with their checkbox', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs' })
    await run('add_project', { name: 'Site' })
    await run('add_project_note', { project: 'Docs', text: 'Decided on Markdown' })
    await run('add_project_note', { project: 'Docs', text: 'uses pandoc', kind: 'bullet' })
    await run('add_project_note', { project: 'Docs', text: 'write intro', kind: 'todo' })
    await run('add_project_note', { project: 'Site', text: 'other project note' })
    store.updateNote(store.notes(store.projects()[0]!.id)[2]!.id, { done: true })
    expect(await run('read_project_notes', { project: 'docs' })).toEqual({ project: 'Docs', notes: 'Decided on Markdown\n- uses pandoc\n- [x] write intro' })
    expect(await run('read_project_notes', { project: 'nope' })).toMatchObject({ error: expect.stringContaining('No project matches') })
    expect(await run('add_project_note', { project: 'Docs', text: 'again' })).toMatchObject({ status: 'added', kind: 'note' })
  })

  it('has nothing to read for a project without notes', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs' })
    expect(await run('read_project_notes', { project: 'Docs' })).toMatchObject({ notes: 'No notes yet.' })
  })
})

describe('Claude sessions', () => {
  beforeEach(async () => {
    sessions = [session(), session({ id: 'cc2', name: 'Other thing', workspace: 'D:\\elsewhere' })]
  })

  it('links a session to a project, once', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs' })
    expect(await run('link_claude_session_to_project', { project: 'Docs', session: 'other' })).toMatchObject({ status: 'linked', session: 'Other thing' })
    expect(store.projects()[0]?.sessionIds).toEqual(['cc2'])
    expect(await run('link_claude_session_to_project', { project: 'Docs', session: 'other' })).toMatchObject({ status: 'already_linked' })
    expect(await run('link_claude_session_to_project', { project: 'Docs', session: 'missing' })).toMatchObject({ error: expect.stringContaining('No session') })
    expect(await run('link_claude_session_to_project', { project: 'Nope', session: 'other' })).toMatchObject({ error: expect.stringContaining('No project matches') })
  })

  it('starts Claude in the project folder and links the new session', async () => {
    sessions = []
    const run = setup()
    await run('add_project', { name: 'Docs', folder: 'D:\\code\\docs' })
    const r = await run('start_claude_from_project', { project: 'Docs', task: 'Tidy the intro', mode: 'plan' })
    expect(r).toMatchObject({ status: 'started', session: 'Docs', folder: 'D:\\code\\docs' })
    expect(start).toHaveBeenCalledWith('Docs', 'Tidy the intro', { folder: 'D:\\code\\docs', mode: 'plan' })
    expect(store.projects()[0]?.sessionIds).toEqual(['cc-new'])
  })

  it('does not start a second session while one of the project is open, unless asked', async () => {
    const run = setup()
    await run('add_project', { name: 'Docs', folder: 'D:\\code\\docs' })
    expect(await run('start_claude_from_project', { project: 'Docs' })).toMatchObject({ status: 'already_open', session: 'Docs work' })
    expect(start).not.toHaveBeenCalled()
    expect(await run('start_claude_from_project', { project: 'Docs', own_session: true })).toMatchObject({ status: 'started' })
    sessions = [session({ status: 'stopped' })]
    start.mockClear()
    expect(await run('start_claude_from_project', { project: 'Docs' })).toMatchObject({ status: 'started' })
  })

  it('needs a folder, and passes a start failure on', async () => {
    const run = setup()
    await run('add_project', { name: 'Bare' })
    expect(await run('start_claude_from_project', { project: 'Bare' })).toMatchObject({ error: expect.stringContaining('no folder') })
    await run('add_project', { name: 'Docs', folder: 'D:\\code\\docs' })
    sessions = []
    start.mockReturnValueOnce({ ok: false, error: 'Already at the limit' })
    expect(await run('start_claude_from_project', { project: 'Docs' })).toMatchObject({ status: 'failed', error: 'Already at the limit' })
    expect(store.projects().find((p) => p.name === 'Docs')?.sessionIds).toEqual([])
  })

  it('says Claude is off when there is no session manager', async () => {
    const run = setup({ claude: undefined })
    await run('add_project', { name: 'Docs', folder: 'D:\\code\\docs' })
    expect(await run('start_claude_from_project', { project: 'Docs' })).toMatchObject({ error: expect.stringContaining('switched off') })
    expect(await run('link_claude_session_to_project', { project: 'Docs' })).toMatchObject({ error: expect.stringContaining('switched off') })
  })
})
