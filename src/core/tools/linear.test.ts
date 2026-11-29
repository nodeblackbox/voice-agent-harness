import { describe, expect, it, vi } from 'vitest'
import { LinearClient } from '../linear/client'
import { linearTools, resolveState } from './linear'

const STATES = [
  { id: 'rev', name: 'In Review', type: 'started', position: 1002 },
  { id: 'prog', name: 'In Progress', type: 'started', position: 2 },
  { id: 'done', name: 'Done', type: 'completed', position: 3 },
  { id: 'back', name: 'Backlog', type: 'backlog', position: 0 },
  { id: 'todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 'can', name: 'Canceled', type: 'canceled', position: 4 }
]
const TEAM = { id: 't1', key: 'EVI', name: 'Evil', states: { nodes: STATES } }

type Call = { query: string; variables: Record<string, unknown> }

/** A Linear that answers by query shape, and records every request. */
function linear(answer: (c: Call) => unknown) {
  const calls: Call[] = []
  const fetch = vi.fn(async (_u: string, init: RequestInit) => {
    const c = JSON.parse(String(init.body)) as Call
    calls.push(c)
    return new Response(JSON.stringify({ data: answer(c) }))
  })
  const tools = linearTools(new LinearClient({ key: () => 'k', fetch: fetch as unknown as typeof globalThis.fetch }))
  const run = (name: string, input: unknown) =>
    tools[name]!.execute!(input, { toolCallId: '1', messages: [], abortSignal: undefined, context: undefined as never }) as Promise<Record<string, unknown>>
  return { calls, run }
}

describe('resolveState', () => {
  it('matches a column by name first, then by what people call it', () => {
    expect(resolveState(STATES, 'in review')?.id).toBe('rev')
    expect(resolveState(STATES, 'done')?.id).toBe('done')
    expect(resolveState(STATES, 'finished')?.id).toBe('done')
    expect(resolveState(STATES, 'to do')?.id).toBe('todo')
    // two "started" columns: the earlier one
    expect(resolveState(STATES, 'doing')?.id).toBe('prog')
    expect(resolveState(STATES, 'cancelled')?.id).toBe('can')
    expect(resolveState(STATES, 'purple')).toBeNull()
  })
})

describe('linear_find_issues', () => {
  it('leaves out closed issues by default and returns one line per issue', async () => {
    const l = linear(() => ({
      issues: {
        nodes: [
          { identifier: 'EVI-14', title: 'Bug', priority: 1, state: { name: 'In Review', type: 'started' }, assignee: null, team: { key: 'EVI' }, dueDate: '2026-12-05' },
          { identifier: 'EVI-11', title: 'Panel', priority: 2, state: { name: 'In Progress', type: 'started' }, assignee: { name: 'Ann' }, team: { key: 'EVI' }, dueDate: null }
        ]
      }
    }))
    const out = await l.run('linear_find_issues', {})
    expect(l.calls[0]?.variables).toEqual({ filter: { and: [{ state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } }] }, first: 10 })
    expect(out.issues).toBe('EVI-14 | Bug | In Review | Urgent | unassigned | due 2026-12-05\nEVI-11 | Panel | In Progress | High | Ann')
  })

  it('turns spoken filters into a Linear filter', async () => {
    const l = linear(() => ({ issues: { nodes: [] } }))
    const out = await l.run('linear_find_issues', { text: 'webhook', priority: ['urgent', 'high'], mine: true, status: 'done', limit: 3 })
    expect(l.calls[0]?.variables).toEqual({
      first: 3,
      filter: { and: [{ title: { containsIgnoreCase: 'webhook' } }, { priority: { in: [1, 2] } }, { assignee: { isMe: { eq: true } } }, { state: { type: { eq: 'completed' } } }] }
    })
    expect(out).toEqual({ count: 0, issues: 'No matching issues.' })
  })

  it('uses the exact column name when it is not a common word', async () => {
    const l = linear(() => ({ issues: { nodes: [] } }))
    await l.run('linear_find_issues', { status: 'In Review' })
    expect(l.calls[0]?.variables.filter).toEqual({ and: [{ state: { name: { eqIgnoreCase: 'In Review' } } }] })
  })
})

describe('linear_update_issue', () => {
  it('normalises a spoken id, resolves the column on the issue\'s team and sends ids', async () => {
    const l = linear((c) => (c.query.includes('issueUpdate') ? { issueUpdate: { success: true, issue: { id: 'u' } } } : { issue: { id: 'uuid-12', identifier: 'EVI-12', title: 't', team: TEAM } }))
    const out = await l.run('linear_update_issue', { id: 'evi 12', status: 'done', priority: 'low' })
    expect(l.calls[0]?.variables).toEqual({ id: 'EVI-12' })
    expect(l.calls[1]?.variables).toEqual({ id: 'uuid-12', input: { stateId: 'done', priority: 4 } })
    expect(out).toEqual({ status: 'updated', issue: 'EVI-12', column: 'Done', priority: 'Low' })
  })

  it('names the real columns when the one asked for does not exist, and changes nothing', async () => {
    const l = linear(() => ({ issue: { id: 'u', identifier: 'EVI-12', title: 't', team: TEAM } }))
    const out = await l.run('linear_update_issue', { id: 'EVI-12', status: 'purple' })
    expect(out.error).toMatch(/No "purple" column in EVI.*In Review/)
    expect(l.calls).toHaveLength(1)
  })

  it('refuses an update with nothing in it', async () => {
    const l = linear(() => ({}))
    expect((await l.run('linear_update_issue', { id: 'EVI-1' })).error).toMatch(/Nothing to change/)
    expect(l.calls).toHaveLength(0)
  })
})

describe('linear_create_issue', () => {
  it('puts a new issue in the first team\'s todo column by default', async () => {
    const l = linear((c) => (c.query.includes('issueCreate') ? { issueCreate: { success: true, issue: { id: 'n', identifier: 'EVI-30' } } } : { teams: { nodes: [TEAM] } }))
    const out = await l.run('linear_create_issue', { title: 'Buy milk', priority: 'medium' })
    expect(l.calls[1]?.variables).toEqual({ input: { teamId: 't1', title: 'Buy milk', priority: 3, stateId: 'todo' } })
    expect(out).toEqual({ status: 'created', issue: 'EVI-30', column: 'Todo', team: 'EVI' })
  })
})

describe('errors', () => {
  it('come back as a result the model can read, not a throw', async () => {
    const tools = linearTools(new LinearClient({ key: () => undefined }))
    const out = await tools.linear_find_issues!.execute!({}, { toolCallId: '1', messages: [], abortSignal: undefined, context: undefined as never })
    expect(out).toEqual({ error: expect.stringContaining('LINEAR_API_KEY') })
  })
})
