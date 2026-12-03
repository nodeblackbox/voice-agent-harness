import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

// a model that is still thinking: the turn never makes a sound until the test cuts it
const runs: Array<{ messages: Array<{ role: string; content: unknown }> }> = []
vi.mock('./turn/runner', () => ({
  TurnRunner: class {
    constructor(deps: { messages: Array<{ role: string; content: unknown }> }) {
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
import type { ChatMessage } from '@shared/types'

let dir: string
let store: MemoryStore
beforeEach(() => {
  runs.length = 0
  dir = mkdtempSync(join(tmpdir(), 'va-cut-'))
  store = new MemoryStore(join(dir, 'm.sqlite'))
})
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 400))
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const LONG = 'I guess it should work inside that project itself, and we are going to get some versions, and later I want a toggle for thinking in the UI.'

const make = () => {
  const traces: Array<Record<string, unknown>> = []
  const messages = new Map<string, ChatMessage>()
  const agent = new Agent({
    store,
    // the cut lands after the quick-resume window (2.9 s in, in the real trace): a barge-in, not the user carrying on
    settings: () => ({ ...DEFAULT_SETTINGS, brain: { ...DEFAULT_SETTINGS.brain, quickResumeMs: 0, continuationWindowMs: 0 } }),
    keys: { keysFor: (p: string) => (p === 'anthropic' ? ['k'] : []) },
    customStyles: () => [],
    skills: () => [],
    mcp: { enabled: () => false, tools: () => ({}) } as never,
    search: { configured: () => false } as never,
    ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck: () => undefined },
    emit: (e) => { if (e.type === 'message') messages.set(e.message.id, e.message) },
    emitAudio: () => undefined,
    cancelAudio: () => undefined,
    log: () => undefined,
    trace: (e) => void traces.push(e)
  })
  agent.setMic(true)
  const say = async (text: string, meta: { afterCut?: boolean } = {}) => {
    const before = runs.length
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 300, turnP: 0.95 })
    agent.onFinal(text, 90, meta)
    return before
  }
  const users = () => [...messages.values()].filter((m) => m.role === 'user')
  return { agent, traces, say, users }
}

describe('Agent: a reply cut before it made a sound (seen 2026-12-03)', () => {
  it('an empty interruption answers the cut message again, on the same bubble', async () => {
    const { agent, traces, say, users } = make()
    await say(LONG)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    agent.onBargeIn('cut') // 96 ms of noise, 2.9 s into thinking
    await say('', { afterCut: true }) // ...that transcribes as nothing
    await vi.waitFor(() => expect(runs).toHaveLength(2))
    expect(traces.find((t) => t.ev === 'turn.retry')).toMatchObject({ reason: 'empty-after-silent-cut', retries: 1 })
    expect(users()).toHaveLength(1)
    expect(users()[0]!.text).toBe(LONG)
  })

  it('gives up after two tries, so a noisy room cannot loop it forever', async () => {
    const { agent, traces, say } = make()
    await say(LONG)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    for (let i = 0; i < 3; i++) {
      agent.onBargeIn('cut')
      await say('', { afterCut: true })
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(traces.filter((t) => t.ev === 'turn.retry')).toHaveLength(2)
    expect(runs).toHaveLength(3)
  })

  it('real words after the cut are a new message, not a retry', async () => {
    const { agent, traces, say, users } = make()
    await say(LONG)
    await vi.waitFor(() => expect(runs).toHaveLength(1))
    agent.onBargeIn('cut')
    await say('Actually, wait, what time is it?', { afterCut: true })
    await vi.waitFor(() => expect(runs).toHaveLength(2))
    expect(traces.some((t) => t.ev === 'turn.retry')).toBe(false)
    expect(users().map((u) => u.text)).toEqual([LONG, 'Actually, wait, what time is it?'])
  })
})
