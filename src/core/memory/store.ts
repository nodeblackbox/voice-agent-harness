import { DatabaseSync } from 'node:sqlite'
import { PROJECT_DESCRIPTION_MAX, PROJECT_NOTE_KINDS } from '@shared/types'
import type { ChatMessage, MemoryEntry, MemoryHistoryEntry, MemoryKind, MemoryScope, MemorySnapshot, Project, ProjectNote, ProjectNoteKind, ProjectNotePatch, Session } from '@shared/types'
import { DEFAULT_TUNING } from '@shared/tuning'

export const GLOBAL_SCOPE = 'global'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS scopes(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT, default_style_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS project_sessions(
  project_id TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY(project_id, session_id));
CREATE TABLE IF NOT EXISTS project_notes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS project_notes_project ON project_notes(project_id, created_at);
CREATE TABLE IF NOT EXISTS entries(
  id INTEGER PRIMARY KEY AUTOINCREMENT, scope_id TEXT NOT NULL, kind TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS entries_scope ON entries(scope_id, kind);
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(key, value, tags, content='entries', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS entries_ai AFTER INSERT ON entries BEGIN
  INSERT INTO entries_fts(rowid, key, value, tags) VALUES (new.id, new.key, new.value, new.tags); END;
CREATE TRIGGER IF NOT EXISTS entries_ad AFTER DELETE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, key, value, tags) VALUES ('delete', old.id, old.key, old.value, old.tags); END;
CREATE TRIGGER IF NOT EXISTS entries_au AFTER UPDATE ON entries BEGIN
  INSERT INTO entries_fts(entries_fts, rowid, key, value, tags) VALUES ('delete', old.id, old.key, old.value, old.tags);
  INSERT INTO entries_fts(rowid, key, value, tags) VALUES (new.id, new.key, new.value, new.tags); END;
CREATE TABLE IF NOT EXISTS entry_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER NOT NULL, before TEXT, after TEXT,
  source TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS entry_history_entry ON entry_history(entry_id, at);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL, role TEXT NOT NULL,
  text TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id, created_at);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(text, content='messages', content_rowid='rowid');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text); END;
`

type EntryRow = {
  id: number
  scope_id: string
  kind: string
  key: string
  value: string
  tags: string
  source: string
  created_at: number
  updated_at: number
}

type NoteRow = { id: number; project_id: string; text: string; source: string; kind: string; done: number; created_at: number; updated_at: number }

const toNote = (r: NoteRow): ProjectNote => ({
  id: r.id,
  projectId: r.project_id,
  text: r.text,
  source: r.source === 'agent' ? 'agent' : 'user',
  kind: (PROJECT_NOTE_KINDS as string[]).includes(r.kind) ? (r.kind as ProjectNoteKind) : 'note',
  done: r.done === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

/** One line: whitespace collapsed, cut to the card's limit. */
const clipDescription = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, PROJECT_DESCRIPTION_MAX)

const STOPWORDS = new Set(
  'a an the and or but if then so of to in on at for with by from as is are was were be been it this that these those i you we they he she my your our their me us them what when where which who how why do does did can could would should will just like about into over under up down out not no yes'.split(' ')
)

export function ftsQuery(text: string, maxTerms = 8): string | null {
  const words = (text.toLowerCase().match(/[a-z0-9']{3,}/g) ?? []).filter((w) => !STOPWORDS.has(w))
  const unique = [...new Set(words)].slice(0, maxTerms)
  if (!unique.length) return null
  return unique.map((w) => `"${w.replaceAll('"', '')}"`).join(' OR ')
}

const toEntry = (r: EntryRow): MemoryEntry => ({
  id: r.id,
  scopeId: r.scope_id,
  kind: r.kind as MemoryKind,
  key: r.key,
  value: r.value,
  tags: r.tags ? r.tags.split(',').filter(Boolean) : [],
  source: r.source as MemoryEntry['source'],
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export class MemoryStore {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec(SCHEMA)
    // columns added after the first release: older databases get them here, new ones already have them
    this.addColumn('projects', 'description', "TEXT NOT NULL DEFAULT ''")
    this.addColumn('project_notes', 'kind', "TEXT NOT NULL DEFAULT 'note'")
    this.addColumn('project_notes', 'done', 'INTEGER NOT NULL DEFAULT 0')
    this.addColumn('projects', 'pinned', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureScope(GLOBAL_SCOPE, 'Global')
  }

  private addColumn(table: string, column: string, def: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`)
  }

  close(): void {
    this.db.close()
  }

  // ---- scopes / projects ------------------------------------------------------------------
  ensureScope(id: string, name: string): void {
    this.db
      .prepare('INSERT INTO scopes(id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name')
      .run(id, name, Date.now())
  }

  scopes(): MemoryScope[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.name, (SELECT COUNT(*) FROM entries e WHERE e.scope_id = s.id) AS count
         FROM scopes s ORDER BY CASE WHEN s.id = ? THEN 0 ELSE 1 END, s.name`
      )
      .all(GLOBAL_SCOPE) as Array<{ id: string; name: string; count: number }>
    return rows
  }

  projects(): Project[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY pinned DESC, created_at').all() as Array<{
      id: string
      name: string
      path: string | null
      description: string | null
      pinned: number | null
      default_style_id: string | null
      created_at: number
    }>
    const links = this.db.prepare('SELECT project_id, session_id FROM project_sessions ORDER BY rowid').all() as Array<{ project_id: string; session_id: string }>
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      path: r.path ?? undefined,
      description: r.description || undefined,
      defaultStyleId: r.default_style_id ?? undefined,
      ...(r.pinned ? { pinned: true } : {}),
      sessionIds: links.filter((l) => l.project_id === r.id).map((l) => l.session_id),
      createdAt: r.created_at
    }))
  }

  /** Create or update a project. Its linked sessions are left alone (see linkSession); a missing description keeps the stored one. */
  saveProject(p: Project): void {
    const description = p.description === undefined ? null : clipDescription(p.description)
    this.db
      .prepare(
        `INSERT INTO projects(id, name, path, description, default_style_id, created_at) VALUES (?, ?, ?, COALESCE(?, ''), ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, default_style_id = excluded.default_style_id,
           description = COALESCE(?, description)`
      )
      .run(p.id, p.name, p.path ?? null, description, p.defaultStyleId ?? null, p.createdAt, description)
    this.ensureScope(p.id, p.name)
  }

  /** Set the one-line description shown on the project's card. An empty string clears it. */
  setProjectDescription(id: string, description: string): boolean {
    return Number(this.db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(clipDescription(description), id).changes) > 0
  }

  /** Pin or unpin a project: pinned ones list first in the Projects panel. False when there is no such project. */
  setProjectPinned(id: string, pinned: boolean): boolean {
    return Number(this.db.prepare('UPDATE projects SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id).changes) > 0
  }

  linkSession(projectId: string, sessionId: string): void {
    this.db.prepare('INSERT OR IGNORE INTO project_sessions(project_id, session_id) VALUES (?, ?)').run(projectId, sessionId)
  }

  unlinkSession(projectId: string, sessionId: string): void {
    this.db.prepare('DELETE FROM project_sessions WHERE project_id = ? AND session_id = ?').run(projectId, sessionId)
  }

  deleteProject(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM entries WHERE scope_id = ?').run(id)
    this.db.prepare('DELETE FROM scopes WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM project_notes WHERE project_id = ?').run(id)
    this.db.prepare('DELETE FROM project_sessions WHERE project_id = ?').run(id)
  }

  // ---- project notes: entries kept with a project (paragraphs, bullets, todos), separate from memory entries ----
  notes(projectId: string): ProjectNote[] {
    const rows = this.db.prepare('SELECT * FROM project_notes WHERE project_id = ? ORDER BY created_at, id').all(projectId) as NoteRow[]
    return rows.map(toNote)
  }

  addNote(projectId: string, text: string, source: ProjectNote['source'], kind: ProjectNoteKind = 'note'): ProjectNote {
    const now = Date.now()
    const r = this.db
      .prepare('INSERT INTO project_notes(project_id, text, source, kind, done, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
      .run(projectId, text.trim(), source, kind, now, now)
    return toNote(this.db.prepare('SELECT * FROM project_notes WHERE id = ?').get(Number(r.lastInsertRowid)) as NoteRow)
  }

  /** Change any of a note's text, kind and checkbox. Empty text is ignored (delete the note instead). */
  updateNote(id: number, patch: ProjectNotePatch): ProjectNote | undefined {
    const cur = this.db.prepare('SELECT * FROM project_notes WHERE id = ?').get(id) as NoteRow | undefined
    if (!cur) return undefined
    const text = patch.text?.trim() ? patch.text.trim() : cur.text
    const kind = patch.kind && PROJECT_NOTE_KINDS.includes(patch.kind) ? patch.kind : cur.kind
    const done = patch.done === undefined ? cur.done : patch.done ? 1 : 0
    this.db.prepare('UPDATE project_notes SET text = ?, kind = ?, done = ?, updated_at = ? WHERE id = ?').run(text, kind, done, Date.now(), id)
    return toNote(this.db.prepare('SELECT * FROM project_notes WHERE id = ?').get(id) as NoteRow)
  }

  deleteNote(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM project_notes WHERE id = ?').run(id).changes) > 0
  }

  // ---- entries ----------------------------------------------------------------------------
  list(scopeId: string, query?: string): MemoryEntry[] {
    const q = query ? ftsQuery(query) : null
    if (q) {
      const rows = this.db
        .prepare(
          `SELECT e.* FROM entries_fts f JOIN entries e ON e.id = f.rowid
           WHERE entries_fts MATCH ? AND e.scope_id = ? ORDER BY bm25(entries_fts) LIMIT 100`
        )
        .all(q, scopeId) as EntryRow[]
      return rows.map(toEntry)
    }
    const rows = this.db.prepare('SELECT * FROM entries WHERE scope_id = ? ORDER BY updated_at DESC').all(scopeId) as EntryRow[]
    return rows.map(toEntry)
  }

  get(id: number): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as EntryRow | undefined
    return row ? toEntry(row) : undefined
  }

  /** The entry with this key in a scope, case-insensitively. */
  findByKey(scopeId: string, key: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM entries WHERE scope_id = ? AND lower(key) = lower(?)').get(scopeId, key) as EntryRow | undefined
    return row ? toEntry(row) : undefined
  }

  private snapshot(e: MemoryEntry | undefined): MemorySnapshot | null {
    return e ? { key: e.key, value: e.value, kind: e.kind, tags: e.tags } : null
  }

  private record(entryId: number, before: MemorySnapshot | null, after: MemorySnapshot | null, source: string): void {
    this.db
      .prepare('INSERT INTO entry_history(entry_id, before, after, source, at) VALUES (?, ?, ?, ?, ?)')
      .run(entryId, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, source, Date.now())
  }

  upsert(e: {
    id?: number
    scopeId: string
    kind?: MemoryKind
    key: string
    value: string
    tags?: string[]
    source: MemoryEntry['source']
  }): MemoryEntry {
    const now = Date.now()
    const tags = (e.tags ?? []).map((t) => t.trim()).filter(Boolean).join(',')
    const kind = e.kind ?? 'fact'
    if (e.id) {
      const before = this.snapshot(this.get(e.id))
      this.db
        .prepare('UPDATE entries SET scope_id = ?, kind = ?, key = ?, value = ?, tags = ?, updated_at = ? WHERE id = ?')
        .run(e.scopeId, kind, e.key, e.value, tags, now, e.id)
      const after = this.get(e.id)!
      this.record(e.id, before, this.snapshot(after), e.source)
      return after
    }
    const existing = this.findByKey(e.scopeId, e.key)
    if (existing) {
      this.db
        .prepare('UPDATE entries SET kind = ?, value = ?, tags = ?, source = ?, updated_at = ? WHERE id = ?')
        .run(kind, e.value, tags, e.source, now, existing.id)
      const after = this.get(existing.id)!
      this.record(existing.id, this.snapshot(existing), this.snapshot(after), e.source)
      return after
    }
    const res = this.db
      .prepare('INSERT INTO entries(scope_id, kind, key, value, tags, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(e.scopeId, kind, e.key, e.value, tags, e.source, now, now)
    const created = this.get(Number(res.lastInsertRowid))!
    this.record(created.id, null, this.snapshot(created), e.source)
    return created
  }

  /** Edit an existing entry in place: replace the value, append to it, or substitute a phrase. */
  update(id: number, patch: { value?: string; append?: string; replace?: { find: string; with: string }; tags?: string[]; key?: string; kind?: MemoryKind }, source: MemoryEntry['source']): { before: MemoryEntry; after: MemoryEntry } {
    const before = this.get(id)
    if (!before) throw new Error(`no memory entry #${id}`)
    let value = before.value
    if (patch.value !== undefined) value = patch.value
    if (patch.replace) {
      if (!value.includes(patch.replace.find)) throw new Error(`"${patch.replace.find}" is not in the current value`)
      value = value.replace(patch.replace.find, patch.replace.with)
    }
    if (patch.append) value = `${value.trimEnd()}${/[.!?]$/.test(value.trimEnd()) ? '' : '.'} ${patch.append.trim()}`
    const tags = patch.tags ?? before.tags
    this.db
      .prepare('UPDATE entries SET kind = ?, key = ?, value = ?, tags = ?, source = ?, updated_at = ? WHERE id = ?')
      .run(patch.kind ?? before.kind, patch.key ?? before.key, value, tags.map((t) => t.trim()).filter(Boolean).join(','), source, Date.now(), id)
    const after = this.get(id)!
    this.record(id, this.snapshot(before), this.snapshot(after), source)
    return { before, after }
  }

  delete(id: number, source: MemoryEntry['source'] = 'ui'): void {
    const before = this.get(id)
    this.db.prepare('DELETE FROM entries WHERE id = ?').run(id)
    if (before) this.record(id, this.snapshot(before), null, source)
  }

  history(entryId: number, limit = 20): MemoryHistoryEntry[] {
    const rows = this.db.prepare('SELECT * FROM entry_history WHERE entry_id = ? ORDER BY at DESC, id DESC LIMIT ?').all(entryId, limit) as Array<{
      id: number
      entry_id: number
      before: string | null
      after: string | null
      source: string
      at: number
    }>
    return rows.map((r) => ({ id: r.id, entryId: r.entry_id, before: r.before ? (JSON.parse(r.before) as MemorySnapshot) : null, after: r.after ? (JSON.parse(r.after) as MemorySnapshot) : null, source: r.source, at: r.at }))
  }

  /** Put the entry back the way it was before the given history row (re-creating it if it was deleted). */
  undo(historyId: number, scopeId?: string): MemoryEntry | undefined {
    const row = this.db.prepare('SELECT * FROM entry_history WHERE id = ?').get(historyId) as { entry_id: number; before: string | null; after: string | null } | undefined
    if (!row) return undefined
    const before = row.before ? (JSON.parse(row.before) as MemorySnapshot) : null
    const current = this.get(row.entry_id)
    if (!before) {
      // undoing a creation
      if (current) this.delete(row.entry_id, 'ui')
      return undefined
    }
    const tags = before.tags.join(',')
    const now = Date.now()
    if (current) {
      this.db.prepare('UPDATE entries SET kind = ?, key = ?, value = ?, tags = ?, source = ?, updated_at = ? WHERE id = ?').run(before.kind, before.key, before.value, tags, 'ui', now, row.entry_id)
    } else {
      const scope = scopeId ?? GLOBAL_SCOPE
      this.db
        .prepare('INSERT INTO entries(id, scope_id, kind, key, value, tags, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.entry_id, scope, before.kind, before.key, before.value, tags, 'ui', now, now)
    }
    const after = this.get(row.entry_id)!
    this.record(row.entry_id, this.snapshot(current), this.snapshot(after), 'ui')
    return after
  }

  profile(scopeIds: string[], limit: number = DEFAULT_TUNING.memory.profileLimit): MemoryEntry[] {
    if (limit <= 0) return []
    const marks = scopeIds.map(() => '?').join(',')
    const rows = this.db
      .prepare(`SELECT * FROM entries WHERE kind = 'profile' AND scope_id IN (${marks}) ORDER BY updated_at DESC LIMIT ?`)
      .all(...scopeIds, limit) as EntryRow[]
    return rows.map(toEntry)
  }

  /** BM25 hits for `text`. `minScore` is a floor on |bm25| (FTS5 ranks are negative, lower = better); 0 disables it. */
  relevant(text: string, scopeIds: string[], limit: number = DEFAULT_TUNING.memory.relevantLimit, minScore = 0): MemoryEntry[] {
    const q = ftsQuery(text)
    if (!q || limit <= 0) return []
    const marks = scopeIds.map(() => '?').join(',')
    const rows = this.db
      .prepare(
        `SELECT e.*, bm25(entries_fts) AS rank FROM entries_fts f JOIN entries e ON e.id = f.rowid
         WHERE entries_fts MATCH ? AND e.scope_id IN (${marks}) AND e.kind != 'profile'
           AND (? <= 0 OR -bm25(entries_fts) >= ?)
         ORDER BY rank LIMIT ?`
      )
      .all(q, ...scopeIds, minScore, minScore, limit) as Array<EntryRow & { rank: number }>
    return rows.map(toEntry)
  }

  // ---- sessions / messages ----------------------------------------------------------------
  createSession(s: Session): void {
    this.db.prepare('INSERT INTO sessions(id, title, project_id, created_at) VALUES (?, ?, ?, ?)').run(s.id, s.title, s.projectId, s.createdAt)
  }

  renameSession(id: string, title: string): void {
    this.db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id)
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE session_id = ?').run(id)
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }

  sessions(): Session[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
         FROM sessions s ORDER BY s.created_at DESC LIMIT 200`
      )
      .all() as Array<{ id: string; title: string; project_id: string; created_at: number; message_count: number }>
    return rows.map((r) => ({ id: r.id, title: r.title, projectId: r.project_id, createdAt: r.created_at, messageCount: r.message_count }))
  }

  saveMessage(m: ChatMessage): void {
    this.db
      .prepare(
        `INSERT INTO messages(id, session_id, turn_id, role, text, json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET text = excluded.text, json = excluded.json`
      )
      .run(m.id, m.sessionId, m.turnId, m.role, m.text, JSON.stringify(m), m.createdAt)
  }

  deleteMessage(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id)
  }

  messages(sessionId: string): ChatMessage[] {
    const rows = this.db.prepare('SELECT json FROM messages WHERE session_id = ? ORDER BY created_at, rowid').all(sessionId) as Array<{ json: string }>
    return rows.map((r) => JSON.parse(r.json) as ChatMessage)
  }

  /** The newest user messages across all conversations, newest first. */
  recentUserMessages(limit: number): ChatMessage[] {
    const rows = this.db.prepare("SELECT json FROM messages WHERE role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as Array<{ json: string }>
    return rows.map((r) => JSON.parse(r.json) as ChatMessage)
  }

  /** Past messages matching `query`, other sessions only. `minScore` is a floor on |bm25| (0 = off). */
  searchHistory(query: string, excludeSessionId: string | null, limit = 8, minScore = 0): Array<{ text: string; role: string; createdAt: number; sessionTitle: string }> {
    const q = ftsQuery(query)
    if (!q || limit <= 0) return []
    const rows = this.db
      .prepare(
        `SELECT m.text, m.role, m.created_at, s.title FROM messages_fts f
         JOIN messages m ON m.rowid = f.rowid JOIN sessions s ON s.id = m.session_id
         WHERE messages_fts MATCH ? AND m.role IN ('user', 'assistant') AND (? IS NULL OR m.session_id != ?)
           AND (? <= 0 OR -bm25(messages_fts) >= ?)
         ORDER BY bm25(messages_fts) LIMIT ?`
      )
      .all(q, excludeSessionId, excludeSessionId, minScore, minScore, limit) as Array<{ text: string; role: string; created_at: number; title: string }>
    return rows.map((r) => ({ text: r.text, role: r.role, createdAt: r.created_at, sessionTitle: r.title }))
  }
}
