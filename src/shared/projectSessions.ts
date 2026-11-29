/** Which Claude Code sessions belong to a project: the ones working in the project's folder or inside it. */
import type { CcSession } from './claude'
import type { Project } from './types'

const key = (p: string): string => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()

export function sessionsForProject<S extends Pick<CcSession, 'workspace'>>(sessions: S[], project: Pick<Project, 'path'>): S[] {
  if (!project.path?.trim()) return []
  const root = key(project.path)
  return sessions.filter((s) => {
    const w = key(s.workspace)
    return w === root || w.startsWith(`${root}/`)
  })
}

/** The project a session works in (the deepest matching folder), if any. */
export function projectOfSession(projects: Project[], session: Pick<CcSession, 'workspace'>): Project | undefined {
  return projects
    .filter((p) => sessionsForProject([session], p).length)
    .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]
}
