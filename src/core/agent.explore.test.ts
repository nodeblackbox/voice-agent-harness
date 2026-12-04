import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolSet } from 'ai'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

// capture what each turn hands to the model (prompt and tools), without calling a model
const turns: Array<{ system: { stable: string; live: string }; tools: ToolSet }> = []
vi.mock('./turn/runner', () => ({
  TurnRunner: class {
    constructor(deps: { system: { stable: string; live: string }; tools: ToolSet }) {
      turns.push({ system: deps.system, tools: deps.tools })
    }
    run(): Promise<never> {
      return new Promise(() => undefined)
    }
  }
}))

import { DEFAULT_SETTINGS } from '../main/services/settings'
import { Agent } from './agent'
import { MemoryStore } from './memory/store'
import type { AgentEvent, Settings } from '@shared/types'

let dir: string
let store: MemoryStore
let allowed: string

beforeEach(() => {
  turns.length = 0
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'va-agent-explore-')))
  store = new MemoryStore(join(dir, 'm.sqlite'))
  allowed = join(dir, 'allowed')
  mkdirSync(join(allowed, 'Lemon-AI'), { recursive: true })
  writeFileSync(join(allowed, 'Lemon-AI', 'README.md'), '# Lemon AI')
  writeFileSync(join(dir, 'outside.txt'), 'private')
})

afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const agentWith = (current: () => Settings, appDir: string | null = null, more: Partial<ConstructorParameters<typeof Agent>[0]> = {}) =>
  new Agent({
    store,
    settings: current,
    keys: { keysFor: (p: string) => (p === 'anthropic' ? ['test-key'] : []) },
    customStyles: () => [],
    skills: () => [],
    mcp: { enabled: () => false, tools: () => ({}) } as never,
    search: { configured: () => false } as never,
    appDir: () => appDir,
    ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck: () => undefined },
    emit: () => undefined,
    emitAudio: () => undefined,
    cancelAudio: () => undefined,
    log: () => undefined,
    trace: () => undefined,
    ...more
  })

const turn = async (agent: Agent, text: string) => {
  const before = turns.length
  void agent.send(text)
  await vi.waitFor(() => expect(turns.length).toBe(before + 1))
  return turns.at(-1)!
}
const pcTools = (t: { tools: ToolSet }): string[] => Object.keys(t.tools).filter((n) => n.startsWith('pc_'))
const exec = (tools: ToolSet, name: string, input: unknown) => tools[name]!.execute!(input, { toolCallId: '1', messages: [], abortSignal: undefined, context: undefined as never })
// no flush timer: streamed message updates are saved at once, so nothing fires after a test closes the store
const base: Settings = { ...DEFAULT_SETTINGS, brain: { ...DEFAULT_SETTINGS.brain, uiFlushMs: 0 } }
const explore = (patch: Partial<Settings['explore']>): Settings => ({ ...base, explore: { enabled: true, agent: true, edit: true, terminal: true, roots: [], seeded: true, ...patch } })

describe('Agent: PC tools', () => {
  it('offers them next to the other tools once a folder is approved, with the rules for using them', async () => {
    const t = await turn(agentWith(() => explore({ roots: [allowed] })), 'find my lemon AI project')
    expect(pcTools(t)).toEqual(['pc_find', 'pc_list', 'pc_read', 'pc_grep', 'pc_explore'])
    expect(Object.keys(t.tools)).toContain('current_time')
    expect(t.system.stable).toContain("The user's PC")
    expect(t.system.stable).toContain('goes to pc_explore as one goal')
    expect(t.system.stable).toContain('Nothing on the PC can ever be deleted')
    expect(t.system.stable).toMatch(/You have tools: .*pc_find, pc_list, pc_read, pc_grep, pc_explore/)
  })

  it('offers none when switched off or when no folder is approved', async () => {
    expect(pcTools(await turn(agentWith(() => explore({ roots: [allowed], enabled: false })), 'hi'))).toEqual([])
    const none = await turn(agentWith(() => explore({ roots: [] })), 'hi')
    expect(pcTools(none)).toEqual([])
    expect(none.system.stable).not.toContain("The user's PC")
  })

  it('leaves out the helper when it is off, and tells the model to chain the calls itself', async () => {
    const t = await turn(agentWith(() => explore({ roots: [allowed], agent: false })), 'hi')
    expect(pcTools(t)).toEqual(['pc_find', 'pc_list', 'pc_read', 'pc_grep'])
    expect(t.system.stable).toContain('Chain the calls yourself in the same turn')
    expect(t.system.stable).not.toContain('pc_explore')
  })

  it('never hands the assistant the edit tool or the terminal: those exist only inside the explorer', async () => {
    const t = await turn(agentWith(() => explore({ roots: [allowed] })), 'hi')
    expect(Object.keys(t.tools)).not.toContain('pc_edit')
    expect(Object.keys(t.tools)).not.toContain('pc_run')
    // without a backup folder (none is given to this agent) the explorer cannot edit, and the tool says nothing of it
    expect(String(t.tools.pc_explore!.description)).not.toContain('may_edit')
  })

  it('reads inside the approved folder, refuses outside it, and follows a change of the list without a restart', async () => {
    let settings = explore({ roots: [allowed] })
    const agent = agentWith(() => settings)
    const t = await turn(agent, 'hi')
    expect(await exec(t.tools, 'pc_find', { query: 'lemon ai', path: '', type: 'folder', limit: 5 })).toMatchObject({ matches: [{ path: join(allowed, 'Lemon-AI') }] })
    expect(await exec(t.tools, 'pc_read', { path: join(dir, 'outside.txt'), from_line: 1, max_chars: 6000 })).toEqual({ error: expect.stringContaining('outside the folders') })
    expect(await exec(t.tools, 'pc_read', { path: join(allowed, '..', 'outside.txt'), from_line: 1, max_chars: 6000 })).toEqual({ error: expect.stringContaining('outside the folders') })
    // the owner removes the folder in Settings: the same tool objects stop reading it at once
    settings = explore({ roots: [join(dir, 'elsewhere')] })
    expect(await exec(t.tools, 'pc_read', { path: join(allowed, 'Lemon-AI', 'README.md'), from_line: 1, max_chars: 6000 })).toEqual({ error: expect.stringContaining('outside the folders') })
  })
})

describe('Agent: approving a folder by asking', () => {
  let settings: Settings
  let events: AgentEvent[]
  let scraper: string
  const asking = (appDir: string | null = null) =>
    agentWith(() => settings, appDir, { explore: { save: (next) => (settings = { ...settings, explore: next }) }, emit: (e) => events.push(e) })
  const approve = (t: { tools: ToolSet }, confirmed: boolean, about = 'The job scraper project') => exec(t.tools, 'pc_approve_folder', { path: scraper, about, confirmed })

  beforeEach(() => {
    // the temp folder sits in the real AppData, which is never approved by asking: give the test a home elsewhere
    vi.spyOn(os, 'homedir').mockReturnValue(join(dir, 'home'))
    settings = explore({ roots: [allowed] })
    events = []
    scraper = join(dir, 'job-scraper')
    mkdirSync(scraper)
    writeFileSync(join(scraper, 'README.md'), '# Job scraper')
    writeFileSync(join(scraper, '.env'), 'PASSWORD=hunter2')
  })
  afterEach(() => vi.restoreAllMocks())

  it('offers the tool with its rule, and asks before anything is approved', async () => {
    const t = await turn(asking(), 'give yourself access to the job scraper folder')
    expect(pcTools(t)).toEqual(['pc_find', 'pc_list', 'pc_read', 'pc_grep', 'pc_approve_folder', 'pc_explore'])
    expect(t.system.stable).toContain('call pc_approve_folder without confirmed, ask out loud')
    expect(t.system.stable).not.toContain('{pc_refused}')
    expect(await exec(t.tools, 'pc_read', { path: join(scraper, 'README.md'), from_line: 1, max_chars: 6000 })).toEqual({ error: expect.stringContaining('outside the folders') })
    expect(await approve(t, false)).toMatchObject({ status: 'needs_confirmation', folder: scraper })
    // a yes in the same reply is the assistant answering for the user
    expect(await approve(t, true)).toMatchObject({ status: 'not_approved' })
    expect(settings.explore.roots).toEqual([allowed])
    expect(events.filter((e) => e.type === 'toast')).toEqual([])
  })

  it('adds the folder after the user answers, read-only and described, and lists it with the others', async () => {
    const agent = asking(allowed)
    await approve(await turn(agent, 'give yourself access to the job scraper folder'), false)
    const t = await turn(agent, 'yes, go ahead')
    expect(await approve(t, true)).toMatchObject({ status: 'approved', folder: scraper, read_only: true })
    expect(settings.explore.roots).toEqual([allowed, scraper])
    expect(settings.explore.notes).toEqual([{ path: scraper, about: 'The job scraper project', readOnly: true }])
    expect(events.filter((e) => e.type === 'toast')).toMatchObject([{ toast: { kind: 'info', text: expect.stringContaining(scraper) } }])
    // the same tools read it at once, and still not its secrets
    expect(await exec(t.tools, 'pc_read', { path: join(scraper, 'README.md'), from_line: 1, max_chars: 6000 })).toMatchObject({ text: '# Job scraper' })
    expect(await exec(t.tools, 'pc_read', { path: join(scraper, '.env'), from_line: 1, max_chars: 6000 })).toEqual({ error: expect.stringContaining('never read') })
    // "which folders can you see, and what is each": the app's own folder is described without anyone typing it
    expect(await exec(t.tools, 'pc_list', { path: '', limit: 60 })).toMatchObject({
      approved_folders: [
        { path: allowed, about: expect.stringContaining("This app's own source code") },
        { path: scraper, about: 'The job scraper project', read_only: true }
      ]
    })
  })

  it('can be asked for a first folder while none is approved, and is not offered without a way to save', async () => {
    settings = explore({ roots: [] })
    expect(pcTools(await turn(asking(), 'hi'))).toEqual(['pc_approve_folder'])
    settings = explore({ roots: [], enabled: false })
    expect(pcTools(await turn(asking(), 'hi'))).toEqual([])
    expect(pcTools(await turn(agentWith(() => explore({ roots: [allowed] })), 'hi'))).not.toContain('pc_approve_folder')
  })
})

describe('Agent: the active project', () => {
  it("is this app's own code, with its folder, when no project is picked", async () => {
    const t = await turn(agentWith(() => explore({ roots: [allowed] }), 'D:\\Code\\voice-agent'), 'change your settings page')
    expect(t.system.live).toContain('- Active project: this app itself (your own source code), in the folder D:\\Code\\voice-agent')
    expect(t.system.live).not.toContain('Your own source code (this app)')
  })

  it('is the picked project with its folder, and the app folder is still named', async () => {
    const p = { id: 'lemon', name: 'Lemon AI', path: 'D:\\Projects\\lemon-ai', createdAt: 1 }
    store.saveProject(p)
    const t = await turn(agentWith(() => ({ ...explore({ roots: [allowed] }), projectId: p.id }), 'D:\\Code\\voice-agent'), 'hi')
    expect(t.system.live).toContain('- Active project: Lemon AI, in the folder D:\\Projects\\lemon-ai\n- Your own source code (this app): the folder D:\\Code\\voice-agent')
  })

  it('is "none" for a packaged app with no project picked', async () => {
    const t = await turn(agentWith(() => base), 'hi')
    expect(t.system.live).toContain('- Active project: none\n')
  })
})
