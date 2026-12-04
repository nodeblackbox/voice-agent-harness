import { describe, expect, it, vi } from 'vitest'
import type { LinearState } from '@shared/linear'
import { issueHooks, jobColumns } from './jobs'

const states: LinearState[] = [
  { id: 'b', name: 'Backlog', type: 'backlog', color: '', position: 0 },
  { id: 't', name: 'Todo', type: 'unstarted', color: '', position: 1 },
  { id: 'r', name: 'In Review', type: 'started', color: '', position: 3 },
  { id: 'p', name: 'In Progress', type: 'started', color: '', position: 2 },
  { id: 'd', name: 'Done', type: 'completed', color: '', position: 4 }
]

function board(state: { id: string; type: string }) {
  return {
    issue: vi.fn(async () => ({ id: 'uuid', identifier: 'EVI-12', state: { ...state, name: '', color: '' } }) as never),
    board: vi.fn(async () => ({ states }) as never),
    update: vi.fn(async (_id: string, _patch: object) => undefined),
    comment: vi.fn(async (_id: string, _body: string) => undefined)
  }
}

describe('jobColumns', () => {
  it('finds the working column and the review column among the started ones', () => {
    expect(jobColumns(states)).toMatchObject({ working: { name: 'In Progress' }, review: { name: 'In Review' } })
    expect(jobColumns(states.filter((s) => s.id !== 'r'))).toMatchObject({ working: { name: 'In Progress' }, review: null })
  })
})

describe('issueHooks', () => {
  it('a card handed to a session moves to In Progress, with a comment', async () => {
    const c = board({ id: 't', type: 'unstarted' })
    expect(await issueHooks(c).started('EVI-12', 'job scraper')).toBe('EVI-12 moved to In Progress')
    expect(c.board).toHaveBeenCalledWith('EVI')
    expect(c.update).toHaveBeenCalledWith('uuid', { stateId: 'p' })
    expect(c.comment).toHaveBeenCalledWith('uuid', 'Handed to the Claude Code session "job scraper".')
  })

  it('a card already under way is only commented on', async () => {
    const c = board({ id: 'r', type: 'started' })
    expect(await issueHooks(c).started('EVI-12', 'job scraper')).toBeUndefined()
    expect(c.update).not.toHaveBeenCalled()
  })

  it('a checked, finished job moves the card to review, never to done', async () => {
    const c = board({ id: 'p', type: 'started' })
    expect(await issueHooks(c).finished('EVI-12', 'job scraper', 'done', 'It added the report')).toBe('EVI-12 moved to In Review')
    expect(c.update).toHaveBeenCalledWith('uuid', { stateId: 'r' })
    expect(c.comment.mock.calls[0]![1]).toBe('"job scraper" reports this done: It added the report. Moved to In Review to be checked.')
  })

  it('a job that needs the user leaves the card where it is and says why', async () => {
    const c = board({ id: 'p', type: 'started' })
    expect(await issueHooks(c).finished('EVI-12', 'job scraper', 'needs_you', 'The work is on a branch')).toBeUndefined()
    expect(c.update).not.toHaveBeenCalled()
    expect(c.comment.mock.calls[0]![1]).toContain('waiting on a decision')
  })

  it('a board that cannot be reached never breaks the job', async () => {
    const c = board({ id: 't', type: 'unstarted' })
    c.issue.mockRejectedValueOnce(new Error('offline'))
    const log = vi.fn()
    expect(await issueHooks(c, log).started('EVI-12', 'x')).toBeUndefined()
    expect(log).toHaveBeenCalledWith('EVI-12 started: offline')
  })
})

describe('issuePrompt', () => {
  const detail = {
    id: 'u', identifier: 'EVI-40', title: 'Job scraper: reduce cost per job', description: 'About 60 cents a job now.', url: '', priority: 2, priorityLabel: 'High', estimate: null, dueDate: null, createdAt: '',
    state: { id: 't', name: 'Todo', type: 'unstarted', color: '' }, assignee: null, creator: null, project: null, labels: [{ name: 'Improvement', color: '' }], parent: null,
    children: [{ identifier: 'EVI-41', title: 'Measure it', state: 'Todo' }], relations: [], comments: [{ id: 'c', body: 'Try the Agent SDK on the login.', createdAt: '2026-11-24T10:00:00Z', user: 'Owner' }]
  }
  it('carries everything on the card, what the user added, and what to report', async () => {
    const { issuePrompt } = await import('./jobs')
    const p = issuePrompt(detail, 'Use the plan in JOB_SCRAPER_SDK_PLAN.md.')
    expect(p).toContain('# EVI-40: Job scraper: reduce cost per job')
    expect(p).toContain('(Todo, High, Improvement)')
    expect(p).toContain('## The user added\nUse the plan in JOB_SCRAPER_SDK_PLAN.md.')
    expect(p).toContain('About 60 cents a job now.')
    expect(p).toContain('- EVI-41 (Todo): Measure it')
    expect(p).toContain('- Owner (2026-11-24): Try the Agent SDK on the login.')
    expect(p).toContain('do not change the issue yourself')
  })
  it('says so when the card has only a title', async () => {
    const { issuePrompt } = await import('./jobs')
    expect(issuePrompt({ ...detail, description: null, children: [], comments: [] })).toContain('The issue has no description')
  })
})
