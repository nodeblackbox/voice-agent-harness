import { describe, expect, it, vi } from 'vitest'
import type { FollowMode } from '@shared/followup'
import { FollowThrough, followPrompt, followUpPrompt, parseVerdict, waitingBlock, type FollowDeps, type FollowState } from './followup'

function make(over: Partial<FollowDeps> & { mode?: FollowMode; maxSteps?: number; answers?: string[] } = {}) {
  const sent: Array<{ id: string; prompt: string }> = []
  const answers = [...(over.answers ?? [])]
  const prompts: string[] = []
  let saved: FollowState | null = null
  let busy = false
  let n = 0
  const f = new FollowThrough({
    settings: () => ({ mode: over.mode ?? 'auto', maxSteps: over.maxSteps ?? 2 }),
    review: async (_system, prompt) => {
      prompts.push(prompt)
      const a = answers.shift()
      if (a === undefined) throw new Error('no model')
      return a
    },
    send: (id, prompt) => { sent.push({ id, prompt }); return { ok: true } },
    busy: () => busy,
    save: (s) => { saved = JSON.parse(JSON.stringify(s)) as FollowState },
    now: () => 1000 + n,
    id: () => `id${++n}`,
    ...over
  })
  return { f, sent, prompts, saved: () => saved, setBusy: (b: boolean) => { busy = b } }
}

const job = { sessionId: 's1', session: 'job scraper', ask: 'learn how the SDK works so the scraper costs less, then put it in', task: 'Research the Agent SDK and integrate it.', from: 'assistant' as const }
const fin = { sessionId: 's1', session: 'job scraper', summary: 'I wrote a plan in PLAN.md. I can start building it if you want.', changedFiles: 1 }
const json = (o: object) => JSON.stringify(o)

describe('parseVerdict', () => {
  it('reads the JSON out of a fenced or chatty answer', () => {
    expect(parseVerdict('Here you go:\n```json\n{"verdict":"done","headline":"It added the tests."}\n```')).toEqual({ verdict: 'done', headline: 'It added the tests.' })
  })
  it('falls to the safer side when the text a verdict needs is missing', () => {
    expect(parseVerdict(json({ verdict: 'continue', headline: 'Planned only', question: 'Build it?' }))?.verdict).toBe('ask')
    expect(parseVerdict(json({ verdict: 'continue', headline: 'Planned only' }))?.verdict).toBe('done')
    expect(parseVerdict(json({ verdict: 'ask', headline: 'Stuck' }))?.verdict).toBe('done')
  })
  it('is null for anything else', () => {
    expect(parseVerdict('all good')).toBeNull()
    expect(parseVerdict(json({ verdict: 'maybe', headline: 'x' }))).toBeNull()
    expect(parseVerdict(json({ verdict: 'done' }))).toBeNull()
  })
})

describe('followPrompt', () => {
  it("carries the user's words, the brief, the steps already sent and the reply", () => {
    const p = followPrompt({ job: { ...job, id: 'j', startedAt: 0, steps: [{ at: 1, prompt: 'Build step one.' }] }, summary: fin.summary, changedFiles: 3 })
    expect(p).toContain('learn how the SDK works')
    expect(p).toContain('Research the Agent SDK and integrate it.')
    expect(p).toContain('1. Build step one.')
    expect(p).toContain('3 uncommitted changed files')
    expect(p).toContain('I can start building it if you want.')
  })
})

describe('FollowThrough', () => {
  it('a job that stopped at the plan is sent on, and says so', async () => {
    const { f, sent, saved } = make({ answers: [json({ verdict: 'continue', headline: 'It wrote a plan but built nothing.', next: 'Build the plan in PLAN.md now.', reason: 'The user asked for it to be put in.' })] })
    f.track(job)
    const r = await f.finished(fin)
    expect(r?.report).toMatchObject({ verdict: 'continued', headline: 'It wrote a plan but built nothing', next: 'Build the plan in PLAN.md now.', ask: job.ask, read: false })
    expect(r?.say).toBe("job scraper stopped short: It wrote a plan but built nothing. I've told it to carry on.")
    expect(sent).toEqual([{ id: 's1', prompt: followUpPrompt('Build the plan in PLAN.md now.') }])
    // the job stays open with the step on it, and both are on disk
    expect(f.open()[0]?.steps).toHaveLength(1)
    expect(saved()?.reports).toHaveLength(1)
  })

  it('stops sending after the limit: the next step waits in the inbox instead', async () => {
    const cont = json({ verdict: 'continue', headline: 'Still not built', next: 'Build it.' })
    const { f, sent } = make({ maxSteps: 1, answers: [cont, cont] })
    f.track(job)
    await f.finished(fin)
    const second = await f.finished(fin)
    expect(sent).toHaveLength(1)
    expect(second?.report).toMatchObject({ verdict: 'suggested', next: 'Build it.' })
    expect(second?.report.reason).toContain('already been sent on 1 time')
    expect(second?.say).toContain('ready in your inbox')
    expect(f.open()).toHaveLength(0)
  })

  it('in report mode nothing is sent', async () => {
    const { f, sent } = make({ mode: 'report', answers: [json({ verdict: 'continue', headline: 'Planned only', next: 'Build it.' })] })
    f.track(job)
    expect((await f.finished(fin))?.report.verdict).toBe('suggested')
    expect(sent).toHaveLength(0)
  })

  it('does not send a step behind prompts that are already queued', async () => {
    const { f, sent, setBusy } = make({ answers: [json({ verdict: 'continue', headline: 'Planned only', next: 'Build it.' })] })
    f.track(job)
    setBusy(true)
    const r = await f.finished(fin)
    expect(r?.report.verdict).toBe('suggested')
    expect(r?.report.reason).toContain('other work queued')
    expect(sent).toHaveLength(0)
  })

  it("a decision that is the user's becomes a question, read out", async () => {
    const { f, sent } = make({ answers: [json({ verdict: 'ask', headline: 'The work is on a branch', question: 'Merge it into main, or leave it on the branch?' })] })
    f.track(job)
    const r = await f.finished(fin)
    expect(r?.report).toMatchObject({ verdict: 'needs_you', question: 'Merge it into main, or leave it on the branch?' })
    expect(r?.say).toBe('job scraper needs you. The work is on a branch. Merge it into main, or leave it on the branch?')
    expect(sent).toHaveLength(0)
    expect(waitingBlock(f.reports())).toContain('It needs the user\'s answer: Merge it into main')
  })

  it('a finished job is reported done and its issue moved', async () => {
    const issues = { started: vi.fn(async () => 'EVI-12 moved to In Progress'), finished: vi.fn(async () => 'EVI-12 moved to In Review') }
    const { f } = make({ issues, answers: [json({ verdict: 'done', headline: 'It added the cost report and pushed it.' })] })
    f.track({ ...job, issue: 'evi-12' })
    expect(issues.started).toHaveBeenCalledWith('EVI-12', 'job scraper')
    const r = await f.finished(fin)
    expect(issues.finished).toHaveBeenCalledWith('EVI-12', 'job scraper', 'done', 'It added the cost report and pushed it')
    expect(r?.report).toMatchObject({ verdict: 'done', issue: 'EVI-12', moved: 'EVI-12 moved to In Review' })
    expect(r?.say).toBe('job scraper is done. It added the cost report and pushed it. EVI-12 moved to In Review.')
  })

  it('a session nobody handed a job is reported without a check, and announced the plain way', async () => {
    const { f, prompts } = make()
    const r = await f.finished(fin)
    expect(r).toMatchObject({ say: null, report: { verdict: 'finished', headline: 'I wrote a plan in PLAN.md' } })
    expect(prompts).toHaveLength(0)
  })

  it('a reviewer that fails leaves a plain report, and the job is not blamed for the next result', async () => {
    const { f } = make({ answers: [] })
    f.track(job)
    const r = await f.finished(fin)
    expect(r?.say).toBeNull()
    expect(r?.report).toMatchObject({ verdict: 'finished', reason: 'Not checked: no model' })
    expect(f.open()).toHaveLength(0)
  })

  it('off: nothing is reviewed or kept', async () => {
    const { f } = make({ mode: 'off' })
    f.track(job)
    expect(await f.finished(fin)).toBeNull()
    expect(f.reports()).toHaveLength(0)
  })

  it('a new task for an idle session replaces a job that never finished', () => {
    const { f } = make()
    f.track(job)
    f.track({ ...job, task: 'Something else.' })
    expect(f.open().map((j) => j.task)).toEqual(['Something else.'])
  })

  it('a task queued behind running work keeps both jobs, in order', async () => {
    const { f, setBusy, prompts } = make({ answers: [json({ verdict: 'done', headline: 'First done' }), json({ verdict: 'done', headline: 'Second done' })] })
    f.track(job)
    setBusy(true)
    f.track({ ...job, ask: 'second ask', task: 'Second task.' })
    await f.finished(fin)
    setBusy(false)
    await f.finished(fin)
    expect(prompts[0]).toContain('learn how the SDK works')
    expect(prompts[1]).toContain('second ask')
  })

  it('sending a suggestion from the inbox tracks it and marks the report handled', async () => {
    const { f, sent } = make({ mode: 'report', answers: [json({ verdict: 'continue', headline: 'Planned only', next: 'Build it.' })] })
    f.track({ ...job, issue: 'EVI-3' })
    const id = (await f.finished(fin))!.report.id
    expect(f.act(id, 'send')).toMatchObject({ ok: true, report: { handled: true, read: true } })
    expect(sent).toEqual([{ id: 's1', prompt: 'Build it.' }])
    expect(f.open()[0]).toMatchObject({ from: 'inbox', issue: 'EVI-3', task: 'Build it.' })
    expect(waitingBlock(f.reports())).toBe('')
  })

  it('an answer typed in the inbox reaches the session with its question', async () => {
    const { f, sent } = make({ answers: [json({ verdict: 'ask', headline: 'On a branch', question: 'Merge it?' })] })
    f.track(job)
    const id = (await f.finished(fin))!.report.id
    expect(f.act(id, 'reply', '')).toEqual({ ok: false, error: 'Nothing was written.' })
    f.act(id, 'reply', 'Yes, merge it.')
    expect(sent[0]?.prompt).toBe("You asked: Merge it?\n\nThe user's answer: Yes, merge it.")
  })

  it('a failed run turns its job into a question; read reports can be cleared, open ones stay', async () => {
    const { f } = make({ answers: [json({ verdict: 'done', headline: 'Done' })] })
    f.track(job)
    await f.finished(fin)
    f.track(job)
    expect(f.failed('s1', 'job scraper', 'API error')).toMatchObject({ verdict: 'needs_you', question: 'Shall it try again?' })
    f.markRead()
    f.clearRead()
    expect(f.reports().map((r) => r.verdict)).toEqual(['needs_you'])
  })

  it('picks up its jobs and reports again after a restart', () => {
    const a = make()
    a.f.track(job)
    const b = make({ load: () => a.saved() })
    expect(b.f.open()).toHaveLength(1)
  })
})
