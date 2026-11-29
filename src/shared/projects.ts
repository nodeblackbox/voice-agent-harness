/** Small pure helpers for the Projects panel and its voice tools. */
import type { ProjectNote } from './types'

/** vscode://file/ URL that opens a folder in VS Code (a path is cut into URL-safe pieces, slashes kept). */
export function vscodeFolderUrl(folder: string): string {
  const p = folder.replaceAll('\\', '/').replace(/\/+$/, '')
  return 'vscode://file/' + p.split('/').map((seg, i) => (i === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/')
}

/** A project's notes as plain text, one entry per line, the way Ava reads them: todos show their checkbox. */
export function formatNotes(notes: Array<Pick<ProjectNote, 'text' | 'kind' | 'done'>>): string {
  return notes
    .map((n) => {
      const text = n.text.replace(/\r?\n/g, '\n  ')
      return n.kind === 'todo' ? `- [${n.done ? 'x' : ' '}] ${text}` : n.kind === 'bullet' ? `- ${text}` : text
    })
    .join('\n')
}

/** URL that serves one file of a project's folder, read-only, through the main process (`ccws://projects/<id>/<path>`). */
export const projectFileUrl = (id: string, rel: string): string => `ccws://projects/${encodeURIComponent(id)}/${rel.split('/').map(encodeURIComponent).join('/')}`

/** The project id and relative path inside a `ccws://projects/...` URL's (still encoded) pathname; null when it names no file. */
export function parseProjectFilePath(pathname: string): { id: string; rel: string } | null {
  const parts = pathname.replace(/^\/+/, '').split('/')
  try {
    const id = decodeURIComponent(parts[0] ?? '')
    const rel = parts.slice(1).map(decodeURIComponent).join('/')
    return id && rel ? { id, rel } : null
  } catch {
    return null
  }
}

/** Pinned projects first; otherwise the order they came in (a stable sort, so creation order is kept). */
export function orderProjects<T extends { pinned?: boolean }>(projects: readonly T[]): T[] {
  return projects.map((p, i) => ({ p, i })).sort((a, b) => Number(!!b.p.pinned) - Number(!!a.p.pinned) || a.i - b.i).map((x) => x.p)
}

/** "3 notes, 2 of 4 todos done" for a project header. */
export function notesSummary(notes: Array<Pick<ProjectNote, 'kind' | 'done'>>): string {
  const todos = notes.filter((n) => n.kind === 'todo')
  const parts = [`${notes.length} ${notes.length === 1 ? 'entry' : 'entries'}`]
  if (todos.length) parts.push(`${todos.filter((t) => t.done).length} of ${todos.length} todos done`)
  return parts.join(', ')
}
