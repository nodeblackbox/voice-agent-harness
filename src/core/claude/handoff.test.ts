import { describe, expect, it, vi } from 'vitest'
import { HANDOFF_SYSTEM, handoffPrompt, writeHandoff, type HandoffInput } from './handoff'

const base = (over: Partial<HandoffInput> = {}): HandoffInput => ({
  task: 'Write a script that makes three loopable thinking sounds as WAV files.',
  session: { name: 'thinking sound', workspace: 'D:\\Downloads\\thinkingSoundEffect', external: true, isNew: true },
  turns: [
    { role: 'user', text: 'So maybe something like brum bum bum bum bum, a low pulse, like a heartbeat.' },
    { role: 'assistant', text: 'A low rhythmic pulse works well.' },
    { role: 'user', text: 'Yeah and maybe a few versions, I want to compare them in the UI.' }
  ],
  project: 'thinkingSoundEffect',
  ...over
})
const LONG_BRIEF = `## Task\nMake three loopable thinking sounds.\n\n## What the user said\n"brum bum bum bum bum", a low pulse like a heartbeat.\n\n## Done when\n- three WAVs that loop without a click`

describe('handoff prompt', () => {
  it('carries the task, where it runs and the conversation in order', () => {
    const p = handoffPrompt(base())
    expect(p).toContain('Write a script that makes three loopable')
    expect(p).toContain("D:\\Downloads\\thinkingSoundEffect (the user's real project folder)")
    expect(p).toContain('new, has no history yet')
    expect(p.indexOf('brum bum')).toBeLessThan(p.indexOf('compare them in the UI'))
    expect(p).toContain("The user's active project: thinkingSoundEffect.")
  })

  it('keeps the newest messages when the conversation is long', () => {
    const turns = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, text: `message ${i} ${'x'.repeat(1400)}` }))
    const p = handoffPrompt(base({ turns }))
    expect(p).toContain('message 39')
    expect(p).not.toContain('message 0 ')
  })

  it('tells the writer to keep the intent and read through speech errors', () => {
    expect(HANDOFF_SYSTEM).toMatch(/never add work the user did not ask for/)
    expect(HANDOFF_SYSTEM).toMatch(/mis-heard words/)
  })
})

describe('writeHandoff', () => {
  it('returns the written brief', async () => {
    const gen = vi.fn().mockResolvedValue(LONG_BRIEF)
    expect(await writeHandoff(base(), gen)).toEqual({ text: LONG_BRIEF, rewritten: true })
    expect(gen).toHaveBeenCalledWith(HANDOFF_SYSTEM, expect.stringContaining('brum bum'))
  })

  it('sends the task unchanged when there is no conversation, the writer fails, or its answer is too short', async () => {
    const gen = vi.fn().mockResolvedValue(LONG_BRIEF)
    expect(await writeHandoff(base({ turns: [] }), gen)).toMatchObject({ rewritten: false, text: base().task })
    expect(gen).not.toHaveBeenCalled()
    expect(await writeHandoff(base(), vi.fn().mockRejectedValue(new Error('429')))).toMatchObject({ rewritten: false, text: base().task, error: '429' })
    expect(await writeHandoff(base(), vi.fn().mockResolvedValue('OK'))).toMatchObject({ rewritten: false, text: base().task })
  })
})
