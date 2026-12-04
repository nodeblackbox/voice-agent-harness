import { describe, expect, it, vi } from 'vitest'
import type { LinearIssue, LinearState } from '@shared/linear'
import { BoardKeeper, openIssues, parseTidy, tidyPrompt } from './tidy'

const states: LinearState[] = [
  { id: 't', name: 'Todo', type: 'unstarted', color: '', position: 1 },
  { id: 'p', name: 'In Progress', type: 'started', color: '', position: 2 },
  { id: 'r', name: 'In Review', type: 'started', color: '', position: 3 },
  { id: 'd', name: 'Done', type: 'completed', color: '', position: 4 },
  { id: 'x', name: 'Canceled', type: 'canceled', color: '', position: 5 },
  { id: 'u', name: 'Duplicate', type: 'duplicate', color: '', position: 6 }
]
const issue = (n: number, title: string, stateId = 't'): LinearIssue => ({ id: `id${n}`, identifier: `EVI-${n}`, title, priority: 0, priorityLabel: 'No priority', estimate: null, dueDate: null, updatedAt: '2026-11-29T00:00:00Z', stateId, assignee: null, labels: [], parent: null, project: null })
const issues = [issue(34, 'Show context usage per Claude Code session'), issue(20, 'Show project files like a file explorer'), issue(25, "Show each project's files and folders"), issue(9, 'Old and shipped', 'd')]
const json = (o: object) => JSON.stringify(o)

describe('openIssues / tidyPrompt', () => {
  it('only open issues go to the model, with their column and the evidence', () => {
    const open = openIssues(issues, states)
    expect(open.map((i) => i.identifier)).toEqual(['EVI-34', 'EVI-20', 'EVI-25'])
    const p = tidyPrompt({ states, issues: open, evidence: '2ad340b Triggers: session context and compacting' })
    expect(p).toContain('- In Review: started')
    expect(p).toContain('EVI-34 | Todo | No priority | 2026-11-29 | Show context usage per Claude Code session')
    expect(p).toContain('2ad340b Triggers')
  })
})

describe('parseTidy', () => {
  const open = openIssues(issues, states)
  it('keeps the moves that can be made', () => {
    const r = parseTidy(json({ moves: [{ issue: 'evi-34', to: 'in review', reason: 'Shipped.', evidence: '2ad340b', sure: true }, { issue: 'EVI-20', to: 'Duplicate', duplicate_of: 'EVI-25', reason: 'Same ask.' }], notes: 'Two are vague.' }), open, states)
    expect(r?.notes).toBe('Two are vague.')
    expect(r?.moves).toEqual([
      { issue: 'EVI-34', title: 'Show context usage per Claude Code session', from: 'Todo', to: 'In Review', reason: 'Shipped.', evidence: '2ad340b', sure: true },
      { issue: 'EVI-20', title: 'Show project files like a file explorer', from: 'Todo', to: 'Duplicate', reason: 'Same ask.', sure: false, duplicateOf: 'EVI-25' }
    ])
  })
  it('drops unknown issues and columns, moves to the same column, cancellations and duplicates of nothing', () => {
    const r = parseTidy(json({ moves: [{ issue: 'EVI-999', to: 'Done' }, { issue: 'EVI-34', to: 'Shipped' }, { issue: 'EVI-34', to: 'Todo' }, { issue: 'EVI-34', to: 'Canceled' }, { issue: 'EVI-20', to: 'Duplicate', duplicate_of: 'EVI-20' }, { issue: 'EVI-9', to: 'Todo' }] }), open, states)
    expect(r?.moves).toEqual([])
  })
  it('is null when the answer is not JSON', () => expect(parseTidy('looks fine to me', open, states)).toBeNull())
})

describe('BoardKeeper', () => {
  function make(answer: string) {
    const client = { board: vi.fn(async () => ({ team: { id: 'T', key: 'EVI', name: 'Evi' }, teams: [], states, issues, truncated: false, fetchedAt: 0 })), update: vi.fn(async () => undefined), comment: vi.fn(async () => undefined) }
    const link = vi.fn(async () => undefined)
    const k = new BoardKeeper({ client, link, evidence: async () => 'commits', model: async () => answer, now: () => 5 })
    return { k, client, link }
  }
  const answer = json({ moves: [{ issue: 'EVI-34', to: 'In Review', reason: 'Shipped.', evidence: '2ad340b', sure: true }, { issue: 'EVI-20', to: 'Duplicate', duplicate_of: 'EVI-25', reason: 'Same ask.', sure: false }], notes: '' })

  it('proposes, then applies only the sure moves unless issues are named', async () => {
    const { k, client, link } = make(answer)
    expect(await k.propose()).toMatchObject({ team: 'EVI', looked: 3, moves: [{ issue: 'EVI-34' }, { issue: 'EVI-20' }] })
    expect(await k.apply()).toEqual({ applied: [{ issue: 'EVI-34', to: 'In Review' }], failed: [] })
    expect(client.update).toHaveBeenCalledWith('id34', { stateId: 'r' })
    expect(client.comment).toHaveBeenCalledWith('id34', 'Board tidy: Shipped. (2ad340b)')
    expect(k.last?.moves.map((m) => m.issue)).toEqual(['EVI-20'])
    expect(await k.apply(['evi-20'])).toEqual({ applied: [{ issue: 'EVI-20', to: 'Duplicate' }], failed: [] })
    expect(link).toHaveBeenCalledWith('EVI-20', 'EVI-25')
    expect(client.update).toHaveBeenCalledTimes(1)
  })

  it('a move that fails is reported and stays proposed', async () => {
    const { k, client } = make(answer)
    await k.propose()
    client.update.mockRejectedValueOnce(new Error('offline'))
    expect(await k.apply()).toEqual({ applied: [], failed: [{ issue: 'EVI-34', error: 'offline' }] })
    expect(k.last?.moves).toHaveLength(2)
  })

  it('says so when the check comes back unusable', async () => {
    await expect(make('nope').k.propose()).rejects.toThrow('did not come back')
  })
})
