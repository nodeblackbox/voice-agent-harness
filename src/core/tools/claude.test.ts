import { describe, expect, it } from 'vitest'
import { ClaudeSessionManager } from '../claude/manager'
import type { CcRunOpts } from '../claude/types'
import { composeSystemPrompt } from '../prompts/compose'
import { claudeContextBlock, claudeTools } from './claude'

const never = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }

function setup() {
  const runs: CcRunOpts[] = []
  const m = new ClaudeSessionManager({
    sdk: (o) => { runs.push(o); return { messages: never, interrupt: async () => {}, close: () => {} } },
    workspaceRoot: 'C:\\fake\\ws', mkdir: () => {}, defaultMode: 'auto', maxSessions: 4,
  })
  const tools = claudeTools(m) as Record<string, { execute: (a: any, o: any) => Promise<any> }>
  const call = (name: string, args: Record<string, unknown> = {}) => tools[name]!.execute(args, { toolCallId: 't', messages: [] })
  return { m, runs, call }
}

const Q = { questions: [{ question: 'Pick one?', header: 'p', multiSelect: false, options: [{ label: 'Alpha' }, { label: 'Beta' }] }] }

describe('claude voice tools', () => {
  it('exposes the session tools', () => {
    expect(Object.keys(claudeTools(setup().m)).sort()).toEqual(
      ['claude_answer', 'claude_attach', 'claude_compact', 'claude_details', 'claude_files', 'claude_interrupt', 'claude_list', 'claude_mode', 'claude_recent', 'claude_remove', 'claude_reset', 'claude_send', 'claude_start', 'claude_status', 'claude_stop'])
  })

  it('start -> list -> status flow returns immediately with speakable fields', async () => {
    const { call } = setup()
    const started = await call('claude_start', { name: 'Landing page', task: 'build it' })
    expect(started).toMatchObject({ status: 'started', session: { name: 'Landing page', status: 'running', queued_prompts: 0 } })
    const list = await call('claude_list')
    expect(list.sessions).toHaveLength(1)
    expect(await call('claude_status', { session: 'landing' })).toMatchObject({ name: 'Landing page' })
  })

  it('starts a standing helper on its own model with auto-compact, and says so in the reply', async () => {
    const { call, runs } = setup()
    const r = await call('claude_start', { name: 'Board', task: 'hello', model: 'haiku', auto_compact: true })
    expect(r).toMatchObject({ status: 'started', session: { name: 'Board', model: 'Haiku', effort: 'medium', auto_compact: true } })
    expect(runs[0]!.model).toBe('haiku')
  })

  it('starts several sessions in one call and says which ones did not start', async () => {
    const { call, m } = setup()
    const r = await call('claude_start', { name: 'Astro', task: 'video one', mode: 'bypass', more: [{ name: 'Nova', task: 'video two' }, { name: 'Flow', task: 'video three' }, { name: 'Extra', task: 'x' }, { name: 'Too many', task: 'y' }] })
    expect(r.started).toBe(4)
    expect(r.results[4]).toMatchObject({ status: 'failed', name: 'Too many', error: expect.stringContaining('limit of 4 open sessions') })
    expect(m.list().map((s) => [s.name, s.mode])).toEqual([['Astro', 'bypass'], ['Nova', 'bypass'], ['Flow', 'bypass'], ['Extra', 'bypass']])
  })

  it('sends one instruction to every session, and stops every busy one, with "all"', async () => {
    const { call, m, runs } = setup()
    await call('claude_start', { name: 'A', task: 'one' })
    await call('claude_start', { name: 'B' })
    const sent = await call('claude_send', { session: 'all', prompt: 'commit your work' })
    expect(sent.results).toEqual([{ status: 'queued', session: 'A' }, { status: 'sent', session: 'B' }])
    expect(runs).toHaveLength(2)
    const stopped = await call('claude_interrupt', { session: 'everyone' })
    expect(stopped).toEqual({ status: 'interrupted', sessions: ['A', 'B'] })
    expect(m.list()).toHaveLength(2)
  })

  it('claude_send queues while busy and reports it', async () => {
    const { call } = setup()
    await call('claude_start', { name: 'A', task: 'one' })
    expect(await call('claude_send', { prompt: 'two' })).toMatchObject({ status: 'queued', session: 'A' })
    expect((await call('claude_status', {})).queued_prompts).toBe(1)
  })

  it('surfaces a pending question with numbered options and answers it', async () => {
    const { call, runs } = setup()
    await call('claude_start', { name: 'A', task: 'go' })
    let result: any
    void runs[0]!.canUseTool('AskUserQuestion', Q, {}).then((r) => { result = r })
    await new Promise((r) => setImmediate(r))
    const st = await call('claude_status', { session: 'A' })
    expect(st.waiting_for_user).toMatchObject({ type: 'question' })
    expect(st.waiting_for_user.questions[0].options).toEqual(['1. Alpha', '2. Beta'])
    expect(await call('claude_answer', { session: 'A', choice: [2] })).toMatchObject({ status: 'answered', answer: 'Beta' })
    await new Promise((r) => setImmediate(r))
    expect(result.updatedInput.answers['Pick one?']).toBe('Beta')
  })

  it('claude_mode switches a session; claude_start takes a mode', async () => {
    const { call, m } = setup()
    expect(await call('claude_start', { name: 'P', task: 'go', mode: 'plan' })).toMatchObject({ session: { mode: 'plan' } })
    expect(await call('claude_mode', { session: 'P', mode: 'bypass' })).toMatchObject({ status: 'set', mode: 'bypass' })
    expect(m.list()[0]!.mode).toBe('bypass')
  })
  it('claude_mode changes model and effort, and "default" goes back to the global setting', async () => {
    const { call, m } = setup()
    await call('claude_start', { name: 'Q', task: 'go' })
    expect(await call('claude_mode', { session: 'Q', model: 'opus', effort: 'high' })).toMatchObject({ status: 'set', model: 'Opus', effort: 'high' })
    expect(m.list()[0]).toMatchObject({ model: 'opus', effort: 'high' })
    await call('claude_mode', { session: 'Q', model: 'default', effort: 'default' })
    expect(m.list()[0]!.model).toBeUndefined()
    expect(m.list()[0]!.running?.effort).toBe('medium')
    expect(await call('claude_mode', { session: 'Q' })).toMatchObject({ status: 'failed' })
  })

  it('keeps plans out of the conversation until asked: headline in status, full text from claude_details', async () => {
    const { call, runs, m } = setup()
    await call('claude_start', { name: 'P', task: 'go', mode: 'plan' })
    const plan = '# Plan: Contact form\n\n1. Markup\n2. Validation\n3. Submit\n\n' + 'Detail. '.repeat(300)
    void runs[0]!.canUseTool('ExitPlanMode', { plan }, {})
    await new Promise((r) => setImmediate(r))
    const st = await call('claude_status', { session: 'P' })
    expect(st.waiting_for_user).toEqual({ type: 'plan', headline: 'Contact form', steps: 3, full_plan: 'claude_details what=plan' })
    expect(JSON.stringify(st).length).toBeLessThan(700)
    expect(claudeContextBlock(m)).toContain('WAITING ON THE USER (plan to approve): Contact form (3 steps')
    expect(claudeContextBlock(m)).not.toContain('Detail.')
    expect((await call('claude_details', { session: 'P', what: 'plan' })).plan).toContain('Validation')
    expect(await call('claude_answer', { session: 'P', approve: false, text: 'skip validation' })).toMatchObject({ status: 'answered', answer: 'sent back with your changes' })
  })

  it('claude_details activity is one short line per step', async () => {
    const { call, m } = setup()
    await call('claude_start', { name: 'A', task: 'x'.repeat(1000) })
    const d = await call('claude_details', { session: 'A', what: 'activity' })
    expect(d.steps.every((l: string) => l.length <= 200)).toBe(true)
    expect(m.list()).toHaveLength(1)
  })

  it('reports clear errors instead of throwing', async () => {
    const { call } = setup()
    expect(await call('claude_status', { session: 'nope' })).toMatchObject({ status: 'failed' })
    await call('claude_start', { name: 'A', task: 'go' })
    expect(await call('claude_answer', { session: 'A', choice: [1] })).toMatchObject({ status: 'failed', error: 'Nothing is waiting for an answer.' })
    expect(await call('claude_answer', { session: 'A' })).toMatchObject({ status: 'failed', error: 'No answer was given.' })
  })

  it('interrupt and stop work by partial name', async () => {
    const { call, m } = setup()
    await call('claude_start', { name: 'Backend', task: 'go' })
    expect(await call('claude_interrupt', { session: 'back', clear_queue: true })).toMatchObject({ status: 'interrupted' })
    expect(await call('claude_stop', { session: 'back' })).toMatchObject({ status: 'stopped' })
    expect(m.list()[0]!.status).toBe('stopped')
  })

  it('ambiguous names ask which one', async () => {
    const { call } = setup()
    await call('claude_start', { name: 'Site one' })
    await call('claude_start', { name: 'Site two' })
    const r = await call('claude_status', { session: 'site' })
    expect(r).toMatchObject({ status: 'failed' })
    expect(r.error).toContain('Site one')
  })
})

describe('claude prompt context', () => {
  it('context block lists sessions and flags what is waiting on the user', async () => {
    const { call, runs, m } = setup()
    expect(claudeContextBlock(m)).toBe('No Claude Code sessions yet.')
    await call('claude_start', { name: 'A', task: 'go' })
    void runs[0]!.canUseTool('AskUserQuestion', Q, {})
    await new Promise((r) => setImmediate(r))
    const block = claudeContextBlock(m)
    expect(block).toContain('WAITING ON THE USER (question)')
    expect(block).toContain('1) Alpha  2) Beta')
  })

  it('the Claude rules appear only when a claudeBlock is supplied', () => {
    const style = { id: 's', label: 'L', desc: '', body: 'b', format: 'plain' as const }
    const base = { agentName: 'Ava', userName: 'Sam', now: 'n', timezone: 'tz', location: 'l', projectName: 'p', memoryBlock: '', skillsBlock: '', toolNames: [], fillerEnabled: true }
    expect(composeSystemPrompt(style as never, base)).not.toContain('Claude Code sessions')
    const withClaude = composeSystemPrompt(style as never, { ...base, claudeBlock: '- A [idle]' })
    expect(withClaude).toContain('Claude Code sessions')
    expect(withClaude).toContain('- A [idle]')
    expect(withClaude).toContain('claude_answer')
  })

  it('claude_remove takes several sessions off the list in one go and reports what is left', async () => {
    const { call } = setup()
    await call('claude_start', { name: 'slop one' })
    await call('claude_start', { name: 'slop two' })
    await call('claude_start', { name: 'test session' })
    const r = await call('claude_remove', { sessions: ['slop one', 'slop two', 'ghost'] })
    expect(r).toMatchObject({ status: 'partly done', removed: ['slop one', 'slop two'], remaining: ['test session'] })
    expect(r.failed).toHaveLength(1)
  })
})

describe('claude tools: handoff brief', () => {
  function withHandoff(handoff: (task: string, s: any, isNew: boolean, callId?: string) => Promise<string>) {
    const prompts: string[] = []
    const m = new ClaudeSessionManager({
      sdk: (o) => {
        void (async () => { for await (const x of o.input as AsyncIterable<any>) prompts.push(x.message.content) })()
        return { messages: never, interrupt: async () => {}, close: () => {} }
      },
      workspaceRoot: 'C:\fake\ws', mkdir: () => {}, defaultMode: 'auto', maxSessions: 4,
    })
    const tools = claudeTools(m, { handoff }) as Record<string, { execute: (a: any, o: any) => Promise<any> }>
    const call = (name: string, args: Record<string, unknown> = {}) => tools[name]!.execute(args, { toolCallId: 't', messages: [] })
    return { m, prompts, call }
  }
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)) }

  it('claude_start replies at once and sends the written brief when it is ready', async () => {
    let release!: (s: string) => void
    const seen: Array<[string, boolean]> = []
    const { m, prompts, call } = withHandoff((task, _s, isNew) => { seen.push([task, isNew]); return new Promise((r) => { release = r }) })
    const r = await call('claude_start', { name: 'Sound', task: 'make three sounds' })
    expect(r).toMatchObject({ status: 'started', task: expect.stringContaining('writing its full brief') })
    expect(m.list()[0]!.status).toBe('idle') // nothing sent yet
    release('## Task\nMake three loopable sounds, the brum-bum heartbeat first.')
    await flush()
    expect(seen).toEqual([['make three sounds', true]])
    expect(prompts).toEqual(['## Task\nMake three loopable sounds, the brum-bum heartbeat first.'])
  })

  it('claude_send goes through the writer too; a failed writer falls back to the task', async () => {
    const { prompts, call } = withHandoff(() => Promise.reject(new Error('down')))
    await call('claude_start', { name: 'S' })
    expect(await call('claude_send', { session: 'S', prompt: 'add tests' })).toMatchObject({ status: 'sending' })
    await flush()
    expect(prompts).toEqual(['add tests'])
  })

  it('tells the writer which call the brief is for, so the chat can show what was sent under that step', async () => {
    const ids: Array<string | undefined> = []
    const { call } = withHandoff(async (task, _s, _isNew, callId) => { ids.push(callId); return task })
    await call('claude_start', { name: 'S', task: 'make a start' })
    await call('claude_send', { session: 'S', prompt: 'add tests' })
    expect(ids).toEqual(['t', 't'])
  })

  it('with a writer the model is asked for a short task, not a full brief', () => {
    const on = claudeTools(setup().m, { handoff: async (t) => t }) as unknown as Record<string, { inputSchema: { shape: Record<string, { description?: string }> } }>
    const off = claudeTools(setup().m) as unknown as typeof on
    expect(on.claude_send!.inputSchema.shape.prompt!.description).toContain('In a sentence or two')
    expect(off.claude_send!.inputSchema.shape.prompt!.description).toContain('self-contained')
  })

  it('without a writer, tasks go straight through as before', async () => {
    const { m, call } = setup()
    await call('claude_start', { name: 'Plain', task: 'do it' })
    expect(m.list()[0]!.status).toBe('running')
  })
})

describe('claude tools: jobs are tracked for follow-through', () => {
  function tracked(handoff?: (task: string) => Promise<string>) {
    const jobs: Array<{ session: string; task: string; issue?: string }> = []
    const retasks: Array<[string, string]> = []
    const m = new ClaudeSessionManager({ sdk: () => ({ messages: never, interrupt: async () => {}, close: () => {} }), workspaceRoot: 'C:/fake/ws', mkdir: () => {}, defaultMode: 'auto', maxSessions: 4 })
    const tools = claudeTools(m, {
      ...(handoff ? { handoff: (task: string) => handoff(task) } : {}),
      track: (s, task, issue) => { jobs.push({ session: s.name, task, ...(issue ? { issue } : {}) }); return { id: `job${jobs.length}` } },
      retask: (id, text) => retasks.push([id, text])
    }) as Record<string, { execute: (a: any, o: any) => Promise<any> }>
    const call = (name: string, args: Record<string, unknown> = {}) => tools[name]!.execute(args, { toolCallId: 't', messages: [] })
    return { jobs, retasks, call }
  }
  const flush = () => new Promise<void>((r) => setTimeout(r, 0))

  it('a started task and a sent one are both remembered, with the issue they are for', async () => {
    const { jobs, call } = tracked()
    await call('claude_start', { name: 'Scraper', task: 'cut the cost per job', issue: 'EVI-40', more: [{ name: 'Other', task: 'tidy up' }] })
    await call('claude_send', { session: 'Scraper', prompt: 'now add the report' })
    expect(jobs).toEqual([{ session: 'Scraper', task: 'cut the cost per job', issue: 'EVI-40' }, { session: 'Other', task: 'tidy up' }, { session: 'Scraper', task: 'now add the report' }])
  })

  it('with the brief writer, the job is tracked before the brief exists and gets the full brief once it does', async () => {
    const { jobs, retasks, call } = tracked(async (task) => `## Task\n${task}, in full`)
    await call('claude_start', { name: 'S' })
    await call('claude_send', { session: 'S', prompt: 'add tests', issue: 'EVI-7' })
    expect(jobs).toEqual([{ session: 'S', task: 'add tests', issue: 'EVI-7' }])
    await flush()
    expect(retasks).toEqual([['job1', '## Task\nadd tests, in full']])
  })

  it('a session started without a task tracks nothing', async () => {
    const { jobs, call } = tracked()
    await call('claude_start', { name: 'Empty' })
    expect(jobs).toEqual([])
  })
})
