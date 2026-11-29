import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROJECT_DESCRIPTION_MAX, type Project } from '@shared/types'
import { MemoryStore } from './store'

let dir: string
let store: MemoryStore
const file = () => join(dir, 'm.sqlite')
const project = (over: Partial<Project> = {}): Project => ({ id: 'p1', name: 'Docs', createdAt: 1, ...over })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'va-projects-'))
  store = new MemoryStore(file())
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('project descriptions', () => {
  it('stores a one-line description, clipped, and keeps it when a save does not mention one', () => {
    store.saveProject(project({ description: '  Landing page\nfor the   app ' }))
    expect(store.projects()[0]?.description).toBe('Landing page for the app')
    store.saveProject(project({ name: 'Docs 2' }))
    expect(store.projects()[0]).toMatchObject({ name: 'Docs 2', description: 'Landing page for the app' })
    store.saveProject(project({ description: 'x'.repeat(500) }))
    expect(store.projects()[0]?.description).toHaveLength(PROJECT_DESCRIPTION_MAX)
  })

  it('sets and clears a description by id, and says when the project is unknown', () => {
    store.saveProject(project())
    expect(store.setProjectDescription('p1', 'Handbook')).toBe(true)
    expect(store.projects()[0]?.description).toBe('Handbook')
    store.setProjectDescription('p1', '')
    expect(store.projects()[0]?.description).toBeUndefined()
    expect(store.setProjectDescription('nope', 'x')).toBe(false)
  })
})

describe('project notes', () => {
  beforeEach(() => store.saveProject(project()))

  it('keeps notes, bullets and todos in the order they were added', () => {
    store.addNote('p1', 'First thought', 'user')
    store.addNote('p1', 'a bullet', 'agent', 'bullet')
    store.addNote('p1', 'ship it', 'user', 'todo')
    expect(store.notes('p1').map((n) => [n.kind, n.text, n.done, n.source])).toEqual([
      ['note', 'First thought', false, 'user'],
      ['bullet', 'a bullet', false, 'agent'],
      ['todo', 'ship it', false, 'user']
    ])
  })

  it('ticks a todo, edits text and kind, and ignores an empty text', () => {
    const todo = store.addNote('p1', 'ship it', 'user', 'todo')
    expect(store.updateNote(todo.id, { done: true })?.done).toBe(true)
    expect(store.updateNote(todo.id, { done: true })?.text).toBe('ship it')
    expect(store.updateNote(todo.id, { text: '   ' })?.text).toBe('ship it')
    expect(store.updateNote(todo.id, { text: 'ship v2', kind: 'bullet', done: false })).toMatchObject({ text: 'ship v2', kind: 'bullet', done: false })
    expect(store.updateNote(999, { text: 'x' })).toBeUndefined()
  })

  it('deletes a project with its notes and session links', () => {
    store.addNote('p1', 'n', 'user')
    store.linkSession('p1', 's1')
    store.deleteProject('p1')
    expect(store.notes('p1')).toEqual([])
    store.saveProject(project())
    expect(store.projects()[0]?.sessionIds).toEqual([])
  })
})

describe('linked Claude sessions', () => {
  it('links once, lists in link order, unlinks, and is untouched by saveProject', () => {
    store.saveProject(project())
    store.linkSession('p1', 'cc1')
    store.linkSession('p1', 'cc2')
    store.linkSession('p1', 'cc1')
    expect(store.projects()[0]?.sessionIds).toEqual(['cc1', 'cc2'])
    store.saveProject(project({ name: 'Renamed', sessionIds: [] }))
    expect(store.projects()[0]?.sessionIds).toEqual(['cc1', 'cc2'])
    store.unlinkSession('p1', 'cc1')
    expect(store.projects()[0]?.sessionIds).toEqual(['cc2'])
  })
})

describe('upgrading an older database', () => {
  it('adds the new columns and keeps the old projects and notes', () => {
    store.close()
    rmSync(file())
    const old = new DatabaseSync(file())
    old.exec(`
      CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, default_style_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE project_notes(id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO projects VALUES ('old', 'Old one', 'D:/old', NULL, 5);
      INSERT INTO project_notes(project_id, text, source, created_at, updated_at) VALUES ('old', 'kept note', 'user', 5, 5);
    `)
    old.close()
    store = new MemoryStore(file())
    expect(store.projects()[0]).toMatchObject({ id: 'old', name: 'Old one', path: 'D:/old', sessionIds: [] })
    expect(store.projects()[0]?.description).toBeUndefined()
    expect(store.notes('old')[0]).toMatchObject({ text: 'kept note', kind: 'note', done: false })
    // a second open must not try to add the columns again
    store.close()
    store = new MemoryStore(file())
    expect(store.notes('old')).toHaveLength(1)
  })
})

describe('pinned projects', () => {
  it('lists pinned projects first, survives a re-save and a reopen, and refuses an unknown id', () => {
    store.saveProject(project({ id: 'a', name: 'A', createdAt: 1 }))
    store.saveProject(project({ id: 'b', name: 'B', createdAt: 2 }))
    store.saveProject(project({ id: 'c', name: 'C', createdAt: 3 }))
    expect(store.projects().map((p) => p.id)).toEqual(['a', 'b', 'c'])
    expect(store.setProjectPinned('c', true)).toBe(true)
    expect(store.setProjectPinned('nope', true)).toBe(false)
    store.saveProject(project({ id: 'c', name: 'C renamed', createdAt: 3 }))
    store.close()
    store = new MemoryStore(file())
    expect(store.projects().map((p) => [p.id, !!p.pinned])).toEqual([['c', true], ['a', false], ['b', false]])
    store.setProjectPinned('c', false)
    expect(store.projects().map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })

  it('adds the column to a database made before pinning existed', () => {
    store.close()
    const db = new DatabaseSync(file())
    db.exec('ALTER TABLE projects DROP COLUMN pinned')
    db.close()
    store = new MemoryStore(file())
    store.saveProject(project())
    expect(store.setProjectPinned('p1', true)).toBe(true)
  })
})
