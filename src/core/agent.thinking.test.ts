import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

// capture what each turn hands the runner, without calling a model
type RunnerDeps = { model: { id: string }; fallbacks: Array<{ id: string }>; brain: { claudeEffort: string; groqReasoningEffort: string }; firstTokenTimeoutMs: number }
const runs: RunnerDeps[] = []
vi.mock('./turn/runner', () => ({
  TurnRunner: class {
    constructor(deps: RunnerDeps) {
      runs.push(deps)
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
const events: AgentEvent[] = []

beforeEach(() => {
  runs.length = 0
  events.length = 0
  dir = mkdtempSync(join(tmpdir(), 'va-think-'))
  store = new MemoryStore(join(dir, 'm.sqlite'))
})
afterEach(async () => {
  // let held message saves flush before the store closes
  await new Promise((r) => setTimeout(r, 400))
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const agentWith = (settings: Settings, keyed: string[] = ['anthropic']) =>
  new Agent({
    store,
    settings: () => settings,
    keys: { keysFor: (p: string) => (keyed.includes(p) ? ['test-key'] : []) },
    customStyles: () => [],
    skills: () => [],
    mcp: { enabled: () => false, tools: () => ({}) } as never,
    search: { configured: () => false } as never,
    ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck: () => undefined },
    emit: (e: AgentEvent) => void events.push(e),
    emitAudio: () => undefined,
    cancelAudio: () => undefined,
    log: () => undefined,
    trace: () => undefined
  })

const turn = async (agent: Agent, text: string): Promise<RunnerDeps> => {
  const before = runs.length
  void agent.send(text)
  await vi.waitFor(() => expect(runs.length).toBe(before + 1))
  return runs[before]!
}
const thinkingOn = () => events.filter((e) => e.type === 'thinking' && e.on)

describe('Agent: thinking turns', () => {
  const base: Settings = { ...DEFAULT_SETTINGS, modelId: 'anthropic:claude-haiku-5-5', thinking: { mode: 'auto', model: 'anthropic:claude-sonnet-5-5', effort: 'high', sound: 'heartbeat' } }

  it('a message that needs thought runs on the thinking model, with more effort, the usual model as backup, and says so', async () => {
    const r = await turn(agentWith(base), 'Make a plan for moving the scraper to a queue')
    expect(r.model.id).toBe('anthropic:claude-sonnet-5-5')
    expect(r.fallbacks[0]!.id).toBe('anthropic:claude-haiku-5-5')
    expect(r.brain.claudeEffort).toBe('high')
    expect(r.firstTokenTimeoutMs).toBeGreaterThanOrEqual(30_000)
    expect(thinkingOn()).toEqual([{ type: 'thinking', on: true, reason: 'planning' }])
  })

  it('small talk stays on the usual model, effort and timeout, with no sound', async () => {
    const r = await turn(agentWith(base), 'hello hello')
    expect(r.model.id).toBe('anthropic:claude-haiku-5-5')
    expect(r.brain.claudeEffort).toBe(DEFAULT_SETTINGS.brain.claudeEffort)
    expect(r.firstTokenTimeoutMs).toBe(DEFAULT_SETTINGS.brain.firstTokenTimeoutMs)
    expect(thinkingOn()).toEqual([])
  })

  it('off never thinks; a thinking model without a key falls back to the usual model with more effort', async () => {
    await turn(agentWith({ ...base, thinking: { ...base.thinking!, mode: 'off' } }), 'think it through carefully')
    expect(thinkingOn()).toEqual([])
    const r = await turn(agentWith({ ...base, thinking: { ...base.thinking!, model: 'groq:openai/gpt-oss-120b' } }), 'think it through carefully')
    expect(r.model.id).toBe('anthropic:claude-haiku-5-5')
    expect(r.brain.claudeEffort).toBe('high')
  })
})
