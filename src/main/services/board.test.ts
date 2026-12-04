import { describe, expect, it, vi } from 'vitest'
import { FollowThrough } from '@core/claude/followup'
import { BoardService } from './board'

const detail = {
  id: 'uuid', identifier: 'EVI-40', title: 'Job scraper: reduce cost per job', description: 'About 60 cents a job.', url: '', priority: 2, priorityLabel: 'High', estimate: null, dueDate: null, createdAt: '',
  state: { id: 't', name: 'Todo', type: 'unstarted', color: '' }, assignee: null, creator: null, project: null, labels: [], parent: null, children: [], relations: [], comments: []
}

function make(sendOk = true) {
  const sent: Array<{ id: string; prompt: string }> = []
  const session = { id: 's1', name: 'job scraper', status: 'idle', queued: [] }
  const manager = {
    get: vi.fn((id: string) => (id === 's1' || id === 'new1' ? { ...session, id, name: id === 'new1' ? 'EVI-40' : session.name } : undefined)),
    start: vi.fn((name: string, _task: unknown, opts: { folder?: string }) => ({ ok: true, session: { ...session, id: 'new1', name, workspace: opts.folder ?? 'sandbox' } })),
    send: vi.fn((id: string, prompt: string) => { sent.push({ id, prompt }); return sendOk ? { ok: true, queued: false } : { ok: false, error: 'The session limit is reached.' } })
  }
  const started = vi.fn(async () => 'EVI-40 moved to In Progress')
  const follow = new FollowThrough({ settings: () => ({ mode: 'auto', maxSteps: 2 }), review: async () => '', send: () => ({ ok: true }), busy: () => false, issues: { started, finished: async () => undefined } })
  const board = new BoardService({ linear: { issue: vi.fn(async () => detail) } as never, tools: {}, manager: manager as never, follow, folders: () => [], model: async () => '', trace: vi.fn() })
  return { board, follow, manager, sent, started }
}

describe('BoardService.send', () => {
  it('hands the whole card to a session, tracks it for the issue, and shows it as out with that session', async () => {
    const { board, follow, sent, started } = make()
    const r = await board.send({ issue: 'EVI-40', sessionId: 's1', note: 'Use the plan file.' })
    expect(r).toMatchObject({ ok: true, queued: false, session: { name: 'job scraper' } })
    expect(sent[0]?.prompt).toContain('# EVI-40: Job scraper: reduce cost per job')
    expect(sent[0]?.prompt).toContain('Use the plan file.')
    expect(follow.open()[0]).toMatchObject({ issue: 'EVI-40', from: 'board', session: 'job scraper' })
    expect(started).toHaveBeenCalledWith('EVI-40', 'job scraper')
    expect(board.jobs()).toMatchObject([{ issue: 'EVI-40', session: 'job scraper' }])
  })

  it('can start a new session for it in a project folder', async () => {
    const { board, manager, sent } = make()
    const r = await board.send({ issue: 'EVI-40', start: { name: '', folder: 'C:/work/job-scraper' } })
    expect(manager.start).toHaveBeenCalledWith('EVI-40', undefined, { folder: 'C:/work/job-scraper' })
    expect(r.ok).toBe(true)
    expect(sent[0]?.id).toBe('new1')
  })

  it('a send that fails leaves no job behind', async () => {
    const { board, follow } = make(false)
    expect(await board.send({ issue: 'EVI-40', sessionId: 's1' })).toEqual({ ok: false, error: 'The session limit is reached.' })
    expect(follow.open()).toHaveLength(0)
    expect(await board.send({ issue: 'EVI-40', sessionId: 'gone' })).toEqual({ ok: false, error: 'That session is gone.' })
  })
})
