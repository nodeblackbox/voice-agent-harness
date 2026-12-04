import { describe, expect, it } from 'vitest'
import { FollowThrough } from '../claude/followup'
import { reportTools } from './reports'

function setup(answers: object[]) {
  const sent: string[] = []
  const queue = answers.map((a) => JSON.stringify(a))
  let n = 0
  const f = new FollowThrough({ settings: () => ({ mode: 'report', maxSteps: 2 }), review: async () => queue.shift() ?? '', send: (_id, p) => { sent.push(p); return { ok: true } }, busy: () => false, id: () => `r${++n}`, now: () => 0 })
  const tools = reportTools(f) as Record<string, { execute: (a: any, o: any) => Promise<any> }>
  const call = (args: Record<string, unknown> = {}) => tools.claude_reports!.execute({ action: 'list', session: '', text: '', ...args }, { toolCallId: 't', messages: [] })
  const finish = async (sessionId: string, session: string) => {
    f.track({ sessionId, session, ask: 'do the thing', task: 'Do the thing.', from: 'assistant' })
    await f.finished({ sessionId, session, summary: 'I planned it.' })
  }
  return { f, sent, call, finish }
}

describe('claude_reports', () => {
  it('lists what is new and what waits on the user, then marks it read', async () => {
    const { f, call, finish } = setup([{ verdict: 'continue', headline: 'Planned only', next: 'Build it.' }, { verdict: 'done', headline: 'Pushed the fix' }])
    await finish('a', 'job scraper')
    await finish('b', 'restyle')
    const r = await call()
    expect(r.waiting_on_user).toBe(1)
    expect(r.reports).toMatchObject([{ session: 'restyle', outcome: 'Done', what_happened: 'Pushed the fix' }, { session: 'job scraper', outcome: 'Next step ready', suggested_next_step: 'Build it.' }])
    expect(f.reports().every((x) => x.read)).toBe(true)
    // a second look still shows what is open, not what was only news
    expect((await call()).reports).toHaveLength(1)
  })

  it('"yes, go ahead" sends the suggested step; different words replace it', async () => {
    const { sent, call, finish } = setup([{ verdict: 'continue', headline: 'Planned only', next: 'Build it.' }, { verdict: 'continue', headline: 'Planned only', next: 'Build it.' }])
    await finish('a', 'job scraper')
    expect(await call({ action: 'send', session: 'scraper' })).toMatchObject({ status: 'sent', session: 'job scraper', sent: 'Build it.' })
    await finish('a', 'job scraper')
    await call({ action: 'send', text: 'Build only the first step.' })
    expect(sent).toEqual(['Build it.', 'Build only the first step.'])
  })

  it("passes the user's answer to the question a session is stuck on", async () => {
    const { sent, call, finish } = setup([{ verdict: 'ask', headline: 'On a branch', question: 'Merge it?' }])
    await finish('a', 'job scraper')
    await call({ action: 'reply', text: 'Yes.' })
    expect(sent).toEqual(["You asked: Merge it?\n\nThe user's answer: Yes."])
  })

  it('asks which one when several are open, and says so when none is', async () => {
    const { call, finish } = setup([{ verdict: 'ask', headline: 'A', question: 'Q1?' }, { verdict: 'ask', headline: 'B', question: 'Q2?' }])
    expect(await call({ action: 'send' })).toEqual({ status: 'failed', error: 'No report is waiting on the user.' })
    await finish('a', 'job scraper')
    await finish('b', 'restyle')
    expect((await call({ action: 'dismiss' })).error).toContain('Several are open: restyle, job scraper')
    expect(await call({ action: 'dismiss', session: 'restyle' })).toMatchObject({ status: 'dismissed' })
    expect(await call({ action: 'dismiss' })).toMatchObject({ status: 'dismissed', session: 'job scraper' })
  })
})
