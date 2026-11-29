import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

import { DEFAULT_SETTINGS } from '../main/services/settings'
import { Agent, FINAL_OVERDUE_MS } from './agent'
import type { AgentEvent } from '@shared/types'
import { MemoryStore } from './memory/store'

let dir: string
let store: MemoryStore

beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'va-agent-'))
  store = new MemoryStore(join(dir, 'm.sqlite'))
})

afterEach(() => {
  vi.useRealTimers()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const make = (brain: Partial<typeof DEFAULT_SETTINGS.brain> = {}) => {
  const events: AgentEvent[] = []
  const traces: Array<Record<string, unknown>> = []
  const restartStuck = vi.fn()
  const agent = new Agent({
    store,
    settings: () => (Object.keys(brain).length ? { ...DEFAULT_SETTINGS, brain: { ...DEFAULT_SETTINGS.brain, ...brain } } : DEFAULT_SETTINGS),
    keys: { keysFor: () => [] },
    customStyles: () => [],
    skills: () => [],
    mcp: { enabled: () => false, tools: () => ({}) } as never,
    search: { configured: () => false } as never,
    ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck },
    emit: (e) => events.push(e),
    emitAudio: () => undefined,
    cancelAudio: () => undefined,
    log: () => undefined,
    trace: (e) => traces.push(e)
  })
  agent.setMic(true)
  const speak = (): void => {
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 300, turnP: 0.9 })
  }
  return { agent, events, traces, restartStuck, speak }
}

describe('Agent: waiting for a transcript', () => {
  it('gives up on a transcript that never arrives: back to listening, ears restarted, user told', () => {
    const { agent, events, traces, restartStuck, speak } = make()
    speak()
    expect(agent.sm.state).toBe('thinking')
    vi.advanceTimersByTime(FINAL_OVERDUE_MS - 1)
    expect(restartStuck).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(agent.sm.state).toBe('listening')
    expect(restartStuck).toHaveBeenCalledTimes(1)
    expect(traces.some((t) => t.ev === 'turn.final_overdue')).toBe(true)
    expect(events.some((e) => e.type === 'toast' && e.toast.kind === 'warn')).toBe(true)
  })

  it('does not fire when the transcript arrives, even for several queued utterances', () => {
    const { agent, restartStuck, speak } = make()
    speak()
    speak()
    vi.advanceTimersByTime(FINAL_OVERDUE_MS / 2)
    agent.onFinal('', 120)
    vi.advanceTimersByTime(FINAL_OVERDUE_MS / 2)
    agent.onFinal('', 130)
    vi.advanceTimersByTime(FINAL_OVERDUE_MS * 2)
    expect(restartStuck).not.toHaveBeenCalled()
  })

  it('still fires when only the first of two utterances got its transcript', () => {
    const { agent, restartStuck, speak } = make()
    speak()
    speak()
    agent.onFinal('', 120)
    vi.advanceTimersByTime(FINAL_OVERDUE_MS)
    expect(restartStuck).toHaveBeenCalledTimes(1)
  })
})

describe('Agent: the user carries on right after a pause (seen 2026-11-28)', () => {
  it('does not start a reply while they are already talking again: the text waits and merges with what follows', () => {
    const { agent, traces } = make()
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 256, turnP: 0.82 })
    // they resume ~300 ms later, before the transcript of the first part is in
    agent.onSpeechStart()
    agent.onFinal('We need to make sure these answers are done properly.', 100)
    expect(traces.find((t) => t.ev === 'turn.continuation')).toMatchObject({ reason: 'still-talking' })
    expect(agent.sm.state).toBe('user_speaking')
    agent.onSpeechEnd({ reason: 'done', silenceMs: 480, turnP: 0.95 })
    agent.onFinal('Like a proper system prompt for the short style.', 100)
    const merged = traces.find((t) => t.ev === 'turn.merged')
    expect(merged).toMatchObject({ parts: 2 })
    expect(String(merged!.text)).toContain('done properly')
    expect(String(merged!.text)).toContain('short style')
  })

  it('treats speech the ears opened as ordinary while a reply is under way as a barge-in', () => {
    const { agent, traces } = make()
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 480, turnP: 0.97 })
    agent.onFinal('What time is it in Tokyo right now?', 100)
    expect(agent.sm.state).toBe('thinking')
    // later than the quick-resume window: not "one thought with a pause in it" any more
    vi.advanceTimersByTime(DEFAULT_SETTINGS.brain.quickResumeMs + 500)
    agent.onSpeechStart()
    expect(traces.some((t) => t.ev === 'turn.late_bargein')).toBe(true)
    expect(traces.find((t) => t.ev === 'turn.cancel')).toMatchObject({ reason: 'barge-in' })
    expect(agent.sm.state).toBe('user_speaking')
  })

  it('merges a carry-on a moment after a finished-looking end of turn, before the reply has said a word (seen 2026-11-29)', () => {
    const { agent, traces } = make()
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 256, turnP: 0.92 })
    agent.onFinal('Yeah. So if I make you crash', 100)
    expect(agent.sm.state).toBe('thinking')
    vi.advanceTimersByTime(230)
    agent.onSpeechStart()
    // one thought, not a barge-in: the half-sentence is not left orphaned, the reply is dropped
    expect(traces.find((t) => t.ev === 'turn.continuation')).toMatchObject({ reason: 'quick-resume', parts: 1 })
    expect(traces.some((t) => t.ev === 'turn.late_bargein')).toBe(false)
    agent.onSpeechEnd({ reason: 'done', silenceMs: 256, turnP: 0.97 })
    agent.onFinal("it won't take you down, it only cuts my sentence.", 100)
    const merged = traces.find((t) => t.ev === 'turn.merged')
    expect(merged).toMatchObject({ parts: 2 })
    expect(String(merged!.text)).toContain('make you crash')
    expect(String(merged!.text)).toContain('cuts my sentence')
  })

  it('does not merge once the reply has made a sound: that is a barge-in', () => {
    const { agent, traces } = make()
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 256, turnP: 0.92 })
    agent.onFinal('What time is it in Tokyo right now?', 100)
    // the reply's first audio began (a lead-in or a sentence)
    ;(agent as unknown as { turn: { startedSeqs: Set<number> } }).turn.startedSeqs.add(0)
    vi.advanceTimersByTime(300)
    agent.onSpeechStart()
    expect(traces.some((t) => t.ev === 'turn.continuation')).toBe(false)
    expect(traces.some((t) => t.ev === 'turn.late_bargein')).toBe(true)
  })

  it('quickResumeMs 0 switches the quick merge off', () => {
    const { agent, traces } = make({ quickResumeMs: 0 })
    agent.onSpeechStart()
    agent.onSpeechEnd({ reason: 'done', silenceMs: 256, turnP: 0.92 })
    agent.onFinal('What time is it in Tokyo right now?', 100)
    vi.advanceTimersByTime(300)
    agent.onSpeechStart()
    expect(traces.some((t) => t.ev === 'turn.continuation')).toBe(false)
    expect(traces.some((t) => t.ev === 'turn.late_bargein')).toBe(true)
  })

  it('a lost end of speech does not wedge later replies forever', () => {
    const { agent, traces } = make()
    agent.onSpeechStart()
    vi.advanceTimersByTime(10 * 60_000)
    agent.onFinal('Are you there?', 100)
    expect(traces.some((t) => t.ev === 'turn.continuation')).toBe(false)
    // the reply began (turn.start itself is traced after the turn's first await)
    expect(agent.sm.state).toBe('thinking')
  })
})

describe('Agent: picking Kokoro', () => {
  const withKokoro = (ready: boolean) => {
    const start = vi.fn(async () => true)
    const agent = new Agent({
      store,
      settings: () => DEFAULT_SETTINGS,
      keys: { keysFor: () => [] },
      customStyles: () => [],
      skills: () => [],
      mcp: { enabled: () => false, tools: () => ({}) } as never,
      search: { configured: () => false } as never,
      ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck: () => undefined },
      kokoro: { ready: () => ready, start, synth: async () => Buffer.from('x') },
      emit: () => undefined,
      emitAudio: () => undefined,
      cancelAudio: () => undefined,
      log: () => undefined,
      trace: () => undefined
    })
    const s = { ...DEFAULT_SETTINGS, voice: { ...DEFAULT_SETTINGS.voice, engine: 'kokoro' as const } }
    const engineFor = (agent as unknown as { engineFor: (s: unknown) => { name: string } }).engineFor.bind(agent)
    return { engineFor, s, start }
  }

  it('Edge speaks while Kokoro is still loading, and the load is kicked off', () => {
    const { engineFor, s, start } = withKokoro(false)
    expect(engineFor(s).name).toBe('edge')
    expect(start).toHaveBeenCalled()
  })

  it('Kokoro speaks once it is loaded', () => {
    const { engineFor, s } = withKokoro(true)
    expect(engineFor(s).name).toBe('kokoro')
  })
})
