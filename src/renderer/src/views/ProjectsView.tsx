/** Projects: a list of project cards on the left; the selected project's File Explorer and Notes on the right (same shape as the Claude Code view). */
import { useEffect, useMemo, useState } from 'react'
import { FolderKanban, Plus } from 'lucide-react'
import type { Project } from '@shared/types'
import { orderProjects } from '@shared/projects'
import { T } from '../theme'
import { useStore } from '../state/store'
import { Btn, Empty } from '../components/primitives'
import { ProjectCard } from './projects/ProjectCard'
import { ProjectDetail } from './projects/ProjectDetail'
import { ProjectForm, type ProjectFormValue } from './projects/ProjectForm'

export function ProjectsView() {
  const projects = useStore((s) => s.projects)
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const reloadProjects = useStore((s) => s.reloadProjects)
  const focus = useStore((s) => s.projectFocus)
  const setFocus = useStore((s) => s.setProjectFocus)
  const sessions = useStore((s) => s.claudeSessions)
  const [adding, setAdding] = useState(false)

  useEffect(() => void reloadProjects(), [reloadProjects])
  const ordered = useMemo(() => orderProjects(projects), [projects])
  const current = projects.find((p) => p.id === focus) ?? ordered[0]
  const togglePin = async (id: string, pinned: boolean): Promise<void> => {
    await window.api.projects.setPinned(id, pinned)
    await reloadProjects()
  }
  const activeId = settings?.projectId ?? ''

  const save = async (f: ProjectFormValue) => {
    const existing = projects.find((p) => p.id === f.id)
    const project: Project = {
      id: f.id ?? crypto.randomUUID(),
      name: f.name.trim(),
      description: f.description.trim(),
      path: f.path.trim() || undefined,
      defaultStyleId: f.defaultStyleId || undefined,
      createdAt: existing?.createdAt ?? Date.now()
    }
    await window.api.projects.save(project)
    await reloadProjects()
    setAdding(false)
    setFocus(project.id)
  }

  const remove = async (id: string) => {
    await window.api.projects.delete(id)
    await reloadProjects()
    if (focus === id) setFocus(null)
    if (activeId === id) await updateSettings({ projectId: '' })
  }

  return (
    <div className="flex flex-1 min-w-0">
      <aside className="flex flex-col gap-2 p-3 overflow-y-auto va-scroll" style={{ width: 300, background: T.rail, borderRight: `1px solid ${T.border}`, flexShrink: 0 }}>
        <div className="flex items-center justify-between px-1 pb-1">
          <span className="inline-flex items-center gap-2 text-sm font-medium" style={{ color: T.text }}>
            <FolderKanban size={16} /> Projects
          </span>
          <Btn small icon={Plus} onClick={() => setAdding(true)}>
            Add
          </Btn>
        </div>
        {adding && <ProjectForm initial={{ name: '', description: '', path: '', defaultStyleId: '' }} onSave={(f) => void save(f)} onCancel={() => setAdding(false)} />}
        {projects.length === 0 && !adding && <Empty>No projects yet. Tap Add, or say “add a project called landing page”.</Empty>}
        {ordered.map((p) => (
          <ProjectCard key={p.id} project={p} sessions={sessions} selected={p.id === current?.id} active={p.id === activeId} onClick={() => setFocus(p.id)} onPin={() => void togglePin(p.id, !p.pinned)} />
        ))}
      </aside>
      <main className="flex flex-1 min-w-0 min-h-0" aria-label="Project details">
        {current ? (
          <ProjectDetail
            key={current.id}
            project={current}
            active={current.id === activeId}
            onToggleActive={() => void updateSettings({ projectId: current.id === activeId ? '' : current.id })}
            onSave={(f) => void save(f)}
            onDelete={() => void remove(current.id)}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: T.text3 }}>
            Pick a project, or add one, to see its files and notes.
          </div>
        )}
      </main>
    </div>
  )
}
