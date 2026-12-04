import { describe, expect, it, vi } from 'vitest'
import { HANDOFF_SYSTEM, handoffPrompt, ownWords, projectCard, writeHandoff, type HandoffInput } from './handoff'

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
  it('returns the written brief with the user\'s own words under it', async () => {
    const gen = vi.fn().mockResolvedValue(LONG_BRIEF)
    const r = await writeHandoff(base(), gen)
    expect(r.rewritten).toBe(true)
    expect(r.text.startsWith(LONG_BRIEF)).toBe(true)
    expect(r.text).toContain("## The user's own words")
    expect(r.text).toContain('> So maybe something like brum bum bum bum bum, a low pulse, like a heartbeat.')
    expect(r.text).toContain('> Yeah and maybe a few versions, I want to compare them in the UI.')
    expect(r.text).not.toContain('A low rhythmic pulse works well.')
    expect(gen).toHaveBeenCalledWith(HANDOFF_SYSTEM, expect.stringContaining('brum bum'))
  })

  it('sends the task unchanged when there is no conversation, the writer fails, or its answer is too short', async () => {
    const gen = vi.fn().mockResolvedValue(LONG_BRIEF)
    expect(await writeHandoff(base({ turns: [] }), gen)).toMatchObject({ rewritten: false, text: base().task })
    expect(gen).not.toHaveBeenCalled()
    // the writer failing must not cost the session the user's words
    const failed = await writeHandoff(base(), vi.fn().mockRejectedValue(new Error('429')))
    expect(failed).toMatchObject({ rewritten: false, error: '429' })
    expect(failed.text.startsWith(base().task)).toBe(true)
    expect(failed.text).toContain('> Yeah and maybe a few versions')
    const short = await writeHandoff(base(), vi.fn().mockResolvedValue('OK'))
    expect(short.rewritten).toBe(false)
    expect(short.text.startsWith(base().task)).toBe(true)
  })

  it('gives the writer a long spoken message whole (seen 2026-12-04: an 1,800-character message lost its last line, the instruction)', () => {
    const long = `${'I was thinking about how the replies look. '.repeat(40)}Great, so send that to the restyle session and compact it first.`
    expect(long.length).toBeGreaterThan(1700)
    expect(handoffPrompt(base({ turns: [{ role: 'user', text: long }] }))).toContain('compact it first.')
    expect(ownWords([{ role: 'user', text: long }])).toContain('compact it first.')
  })

  it('keeps the newest of the user\'s words when they said a great deal', () => {
    const turns = [1, 2, 3, 4].map((i) => ({ role: 'user' as const, text: `part ${i} ${'y'.repeat(3500)}` }))
    const w = ownWords(turns)
    expect(w).toContain('part 4')
    expect(w).toContain('part 3')
    expect(w).not.toContain('part 1 ')
    expect(ownWords([{ role: 'assistant', text: 'hello' }])).toBe('')
  })
})

describe('project card', () => {
  const turns = [{ role: 'user' as const, text: 'change the board so cards can be dragged' }]
  const session = { name: 'voice agent', workspace: 'C:/work/voice-agent', isNew: true }
  const sessionProject = { name: 'Voice Agent', description: 'Electron voice harness for Claude Code sessions.', notes: '- Run it with pnpm dev\n- Never start a second instance' }

  it("a session working in a project gets that project's description and notes under its brief", async () => {
    const r = await writeHandoff({ task: 'make cards draggable', session, turns, sessionProject }, async () => '## Task\nMake the board cards draggable between columns, and keep the order they are dropped in.')
    expect(r.text).toContain('## About this project (Voice Agent)')
    expect(r.text).toContain('Electron voice harness for Claude Code sessions.')
    expect(r.text).toContain('- Never start a second instance')
    // the project comes before the user's own words, which stay last
    expect(r.text.indexOf('## About this project')).toBeLessThan(r.text.indexOf("## The user's own words"))
  })

  it('the writer is told the session belongs to it, and the card survives a failed writer', async () => {
    let seen = ''
    const r = await writeHandoff({ task: 'make cards draggable', session, turns, sessionProject }, async (_s, prompt) => { seen = prompt; throw new Error('down') })
    expect(seen).toContain('This session belongs to the project "Voice Agent": Electron voice harness')
    expect(r.text).toContain('- Run it with pnpm dev')
  })

  it('long notes are cut, and a project with nothing kept adds nothing', () => {
    expect(projectCard({ name: 'X', notes: 'n'.repeat(4000) }).length).toBeLessThan(1700)
    expect(projectCard({ name: 'X' })).toBe('')
    expect(projectCard(undefined)).toBe('')
  })
})
