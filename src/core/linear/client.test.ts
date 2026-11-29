import { describe, expect, it, vi } from 'vitest'
import { LinearClient, LinearError } from './client'
import { orderIssues, orderStates, type LinearIssue, type LinearState } from '@shared/linear'

type Call = { query: string; variables: Record<string, unknown>; auth?: string }

function fake(replies: Array<unknown | ((c: Call) => unknown)>, status = 200) {
  const calls: Call[] = []
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> }
    const call = { ...body, auth: (init.headers as Record<string, string>).Authorization }
    calls.push(call)
    const next = replies.shift()
    const payload = typeof next === 'function' ? (next as (c: Call) => unknown)(call) : next
    return new Response(JSON.stringify(payload), { status, headers: { 'retry-after': '30' } })
  })
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch }
}

const TEAMS = { data: { teams: { nodes: [{ id: 't1', key: 'EVI', name: 'Evil' }, { id: 't2', key: 'OPS', name: 'Ops' }] } } }

const rawIssue = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  identifier: `EVI-${id}`,
  title: `Issue ${id}`,
  priority: 2,
  priorityLabel: 'High',
  estimate: null,
  dueDate: null,
  updatedAt: '2026-11-28T10:00:00.000Z',
  state: { id: 's1' },
  assignee: null,
  labels: { nodes: [{ name: 'bug', color: '#f00' }] },
  parent: { identifier: 'EVI-1' },
  project: { name: 'Voice' },
  ...extra
})

describe('LinearClient', () => {
  it('sends a personal key without Bearer and an OAuth token with it', async () => {
    const a = fake([TEAMS])
    await new LinearClient({ key: () => 'lin_api_x', fetch: a.fetch }).teams()
    expect(a.calls[0]?.auth).toBe('lin_api_x')
    const b = fake([TEAMS])
    await new LinearClient({ key: () => 'lin_oauth_y', fetch: b.fetch }).teams()
    expect(b.calls[0]?.auth).toBe('Bearer lin_oauth_y')
  })

  it('refuses without a key, before any request', async () => {
    const f = fake([])
    const c = new LinearClient({ key: () => undefined, fetch: f.fetch })
    expect(c.configured).toBe(false)
    await expect(c.teams()).rejects.toMatchObject({ code: 'NO_KEY' })
    expect(f.calls).toHaveLength(0)
  })

  it('builds the board for the requested team, flattening issues', async () => {
    const f = fake([
      TEAMS,
      {
        data: {
          team: {
            id: 't2',
            key: 'OPS',
            name: 'Ops',
            states: { nodes: [{ id: 's1', name: 'Todo', type: 'unstarted', color: '#ccc', position: 1 }] },
            issues: { nodes: [rawIssue('5')], pageInfo: { hasNextPage: true } }
          }
        }
      }
    ])
    const board = await new LinearClient({ key: () => 'k', fetch: f.fetch }).board('OPS')
    expect(f.calls[1]?.variables).toMatchObject({ teamId: 't2' })
    expect(board.team.key).toBe('OPS')
    expect(board.teams).toHaveLength(2)
    expect(board.truncated).toBe(true)
    expect(board.issues[0]).toMatchObject({ identifier: 'EVI-5', stateId: 's1', parent: 'EVI-1', project: 'Voice', labels: [{ name: 'bug' }] })
  })

  it('falls back to the first team when the saved one is gone', async () => {
    const f = fake([TEAMS, { data: { team: { id: 't1', key: 'EVI', name: 'Evil', states: { nodes: [] }, issues: { nodes: [], pageInfo: { hasNextPage: false } } } } }])
    await new LinearClient({ key: () => 'k', fetch: f.fetch }).board('gone')
    expect(f.calls[1]?.variables).toMatchObject({ teamId: 't1' })
  })

  it('sends only the fields that changed, with priority clamped to 0-4', async () => {
    const f = fake([{ data: { issueUpdate: { success: true, issue: { id: 'x' } } } }])
    const c = new LinearClient({ key: () => 'k', fetch: f.fetch })
    await c.update('EVI-3', { stateId: 's9', priority: 7 })
    expect(f.calls[0]?.variables).toEqual({ id: 'EVI-3', input: { stateId: 's9', priority: 4 } })
    await c.update('EVI-3', {})
    expect(f.calls).toHaveLength(1)
  })

  it('creates an issue with a trimmed title and rejects an empty one', async () => {
    const f = fake([{ data: { issueCreate: { success: true, issue: { id: 'n', identifier: 'EVI-20' } } } }])
    const c = new LinearClient({ key: () => 'k', fetch: f.fetch })
    await expect(c.create({ teamId: 't1', title: '  Ship it ', priority: 3 })).resolves.toEqual({ id: 'n', identifier: 'EVI-20' })
    expect(f.calls[0]?.variables).toEqual({ input: { teamId: 't1', title: 'Ship it', priority: 3 } })
    await expect(c.create({ teamId: 't1', title: '  ' })).rejects.toBeInstanceOf(LinearError)
  })

  it('turns GraphQL errors into readable ones, naming the rate limit wait', async () => {
    const f = fake([{ errors: [{ message: 'Too many', extensions: { code: 'RATELIMITED' } }] }], 429)
    await expect(new LinearClient({ key: () => 'k', fetch: f.fetch }).teams()).rejects.toThrow(/rate limit.*30/)
  })

  it('merges relations both ways and orders comments oldest first', async () => {
    const f = fake([
      {
        data: {
          issue: {
            ...rawIssue('2'),
            description: 'd',
            url: 'u',
            createdAt: 'c',
            state: { id: 's', name: 'Todo', type: 'unstarted', color: '#ccc' },
            creator: { name: 'Me' },
            children: { nodes: [{ identifier: 'EVI-9', title: 'kid', state: { name: 'Done' } }] },
            relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: 'EVI-3', title: 'b' } }] },
            inverseRelations: { nodes: [{ type: 'blocks', issue: { identifier: 'EVI-4', title: 'a' } }] },
            comments: {
              nodes: [
                { id: 'c2', body: 'later', createdAt: '2026-11-02', user: null },
                { id: 'c1', body: 'first', createdAt: '2026-11-01', user: { name: 'Me' } }
              ]
            }
          }
        }
      }
    ])
    const d = await new LinearClient({ key: () => 'k', fetch: f.fetch }).issue('EVI-2')
    expect(d.relations).toEqual([
      { type: 'blocks', identifier: 'EVI-3', title: 'b', inverse: false },
      { type: 'blocks', identifier: 'EVI-4', title: 'a', inverse: true }
    ])
    expect(d.children[0]?.state).toBe('Done')
    expect(d.comments.map((c) => c.body)).toEqual(['first', 'later'])
  })
})

describe('board ordering', () => {
  it('orders columns by state type, then position', () => {
    const s = (name: string, type: string, position: number): LinearState => ({ id: name, name, type, color: '', position })
    const out = orderStates([s('In Review', 'started', 1002), s('Done', 'completed', 3), s('Backlog', 'backlog', 0), s('In Progress', 'started', 2), s('Todo', 'unstarted', 1)])
    expect(out.map((x) => x.name)).toEqual(['Backlog', 'Todo', 'In Progress', 'In Review', 'Done'])
  })

  it('puts urgent first and no-priority last, newest first within a priority', () => {
    const i = (id: string, priority: number, updatedAt: string) => ({ id, priority, updatedAt }) as LinearIssue
    const out = orderIssues([i('none', 0, '3'), i('low', 4, '1'), i('urgent', 1, '1'), i('high-old', 2, '1'), i('high-new', 2, '2')])
    expect(out.map((x) => x.id)).toEqual(['urgent', 'high-new', 'high-old', 'low', 'none'])
  })
})
