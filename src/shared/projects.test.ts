import { describe, expect, it } from 'vitest'
import type { Project } from './types'
import { projectBadge, projectOfSession, sessionsForProject } from './projectSessions'
import { formatNotes, notesSummary, vscodeFolderUrl } from './projects'

const ws = (id: string, workspace: string, status: 'idle' | 'running' | 'stopped' | 'needs_input' = 'idle') => ({ id, workspace, status })
const proj = (over: Partial<Project> = {}): Project => ({ id: 'p', name: 'P', path: 'D:\\code\\docs', createdAt: 1, ...over })

describe('sessionsForProject', () => {
  it('counts sessions working in the folder or inside it, and ones linked by id', () => {
    const all = [ws('a', 'd:/code/docs/'), ws('b', 'D:\\code\\docs\\sub'), ws('c', 'D:\\code\\docs-old'), ws('d', 'E:\\else')]
    expect(sessionsForProject(all, proj()).map((s) => s.id)).toEqual(['a', 'b'])
    expect(sessionsForProject(all, proj({ sessionIds: ['d'] })).map((s) => s.id)).toEqual(['a', 'b', 'd'])
  })

  it('counts only linked sessions for a project without a folder', () => {
    expect(sessionsForProject([ws('a', 'D:\\x')], proj({ path: undefined }))).toEqual([])
    expect(sessionsForProject([ws('a', 'D:\\x')], proj({ path: undefined, sessionIds: ['a'] }))).toHaveLength(1)
  })
})

describe('projectOfSession', () => {
  it('prefers an explicit link, then the deepest folder', () => {
    const outer = proj({ id: 'outer', path: 'D:\\code' })
    const inner = proj({ id: 'inner', path: 'D:\\code\\docs' })
    const linked = proj({ id: 'linked', path: undefined, sessionIds: ['s'] })
    expect(projectOfSession([outer, inner], ws('s', 'D:\\code\\docs\\x'))?.id).toBe('inner')
    expect(projectOfSession([outer, inner, linked], ws('s', 'D:\\code\\docs\\x'))?.id).toBe('linked')
    expect(projectOfSession([outer], ws('s', 'E:\\other'))).toBeUndefined()
  })
})

describe('projectBadge', () => {
  it('says whether a session is linked and whether it is running', () => {
    expect(projectBadge([], proj())).toMatchObject({ state: 'none', count: 0 })
    expect(projectBadge([ws('a', 'D:\\code\\docs', 'stopped')], proj())).toMatchObject({ state: 'linked', label: 'Claude linked' })
    expect(projectBadge([ws('a', 'D:\\code\\docs', 'idle'), ws('b', 'D:\\code\\docs', 'running')], proj())).toMatchObject({ state: 'running', count: 2, label: 'Claude running (2)' })
  })

  it('shows a session that waits on the user above one that is running', () => {
    const s = [ws('a', 'D:\\code\\docs', 'running'), ws('b', 'D:\\code\\docs', 'needs_input')]
    expect(projectBadge(s, proj()).state).toBe('attention')
  })
})

describe('vscodeFolderUrl', () => {
  it('builds a vscode://file URL with forward slashes and the drive colon kept', () => {
    expect(vscodeFolderUrl('D:\\Downloads\\VoiceAiChatBot')).toBe('vscode://file/D:/Downloads/VoiceAiChatBot')
    expect(vscodeFolderUrl('D:\\My Code\\a&b#1\\')).toBe('vscode://file/D:/My%20Code/a%26b%231')
  })
})

describe('notes text', () => {
  const notes = [
    { text: 'A paragraph', kind: 'note' as const, done: false },
    { text: 'a bullet', kind: 'bullet' as const, done: false },
    { text: 'open task', kind: 'todo' as const, done: false },
    { text: 'done task\nsecond line', kind: 'todo' as const, done: true }
  ]
  it('formats entries one per line with todo checkboxes', () => {
    expect(formatNotes(notes)).toBe('A paragraph\n- a bullet\n- [ ] open task\n- [x] done task\n  second line')
    expect(formatNotes([])).toBe('')
  })
  it('summarises entries and todo progress', () => {
    expect(notesSummary(notes)).toBe('4 entries, 1 of 2 todos done')
    expect(notesSummary([notes[0]!])).toBe('1 entry')
  })
})

describe('orderProjects', () => {
  it('puts pinned projects first and keeps the given order otherwise', async () => {
    const { orderProjects } = await import('./projects')
    const list = [{ id: 'a' }, { id: 'b', pinned: true }, { id: 'c' }, { id: 'd', pinned: true }]
    expect(orderProjects(list).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c'])
    expect(list.map((p) => p.id)).toEqual(['a', 'b', 'c', 'd'])
  })
})
