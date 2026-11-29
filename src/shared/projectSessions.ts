/** Which Claude Code sessions belong to a project: the ones linked to it, and the ones working in its folder or inside it. */
import type { CcSession } from './claude'
import type { Project } from './types'

const key = (p: string): string => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()

type SessionLike = Pick<CcSession, 'workspace'> & { id?: string }

export function sessionsForProject<S extends SessionLike>(sessions: S[], project: Pick<Project, 'path' | 'sessionIds'>): S[] {
  const linked = new Set(project.sessionIds ?? [])
  const root = project.path?.trim() ? key(project.path) : null
  return sessions.filter((s) => {
    if (s.id && linked.has(s.id)) return true
    if (!root) return false
    const w = key(s.workspace)
    return w === root || w.startsWith(`${root}/`)
  })
}

/** The project a session works in: a project it is linked to, else the one with the deepest matching folder. */
export function projectOfSession(projects: Project[], session: SessionLike): Project | undefined {
  const linked = session.id ? projects.find((p) => p.sessionIds?.includes(session.id!)) : undefined
  if (linked) return linked
  return projects
    .filter((p) => sessionsForProject([session], { path: p.path }).length)
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]
}

export type ProjectBadge = {
  /** none: no session linked. linked: sessions exist but none is working. running: one is working. attention: one waits on the user. */
  state: 'none' | 'linked' | 'running' | 'attention'
  count: number
  label: string
}

/** The small badge on a project card: is a Claude Code session linked, and is it running. */
export function projectBadge(sessions: Array<SessionLike & Pick<CcSession, 'status'>>, project: Pick<Project, 'path' | 'sessionIds'>): ProjectBadge {
  const mine = sessionsForProject(sessions, project)
  if (!mine.length) return { state: 'none', count: 0, label: 'No Claude session' }
  const waiting = mine.filter((s) => s.status === 'needs_input' || s.status === 'needs_permission').length
  const running = mine.filter((s) => s.status === 'running').length
  const n = mine.length > 1 ? ` (${mine.length})` : ''
  if (waiting) return { state: 'attention', count: mine.length, label: `Claude waiting on you${n}` }
  if (running) return { state: 'running', count: mine.length, label: `Claude running${n}` }
  return { state: 'linked', count: mine.length, label: `Claude linked${n}` }
}
