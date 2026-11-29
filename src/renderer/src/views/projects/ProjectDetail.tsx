/** What is inside the focused project: its files, its notes, and the Claude Code sessions working in its folder. */
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Project } from '@shared/types'
import { sessionsForProject } from '@shared/projectSessions'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'
import { statusColor, statusLabel } from '../../state/claude'
import { Card, Dot } from '../../components/primitives'
import { ClaudeMark } from '../claude/ClaudeMark'
import { ProjectFiles } from './ProjectFiles'
import { ProjectNotes } from './ProjectNotes'

type Tab = 'files' | 'notes' | 'claude'

export function ProjectDetail({ project }: { project: Project }) {
  const sessions = useStore((s) => s.claudeSessions)
  const setView = useStore((s) => s.setView)
  const selectClaude = useStore((s) => s.selectClaude)
  const [tab, setTab] = useState<Tab>('files')
  const [noteCount, setNoteCount] = useState<number | null>(null)
  useEffect(() => setNoteCount(null), [project.id])
  const mine = sessionsForProject(sessions, project)

  const tabs: Array<[Tab, string, number | null]> = [
    ['files', 'Files', null],
    ['notes', 'Notes', noteCount],
    ['claude', 'Claude sessions', mine.length]
  ]
  return (
    <Card pad={0}>
      <div className="flex items-center gap-1 px-3 pt-2" style={{ borderBottom: `1px solid ${T.border}` }}>
        <span className="text-sm font-medium pr-3 truncate" style={{ color: T.text }}>{project.name}</span>
        {tabs.map(([id, label, n]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-pressed={tab === id}
            className="text-xs px-2.5 py-2"
            style={{ cursor: 'pointer', background: 'transparent', color: tab === id ? T.text : T.text3, borderBottom: `2px solid ${tab === id ? T.cyan : 'transparent'}`, marginBottom: -1 }}
          >
            {label}
            {n ? <span style={{ marginLeft: 5, color: T.text3 }}>{n}</span> : null}
          </button>
        ))}
      </div>
      <div className="p-4">
        {tab === 'files' && <ProjectFiles project={project} />}
        {/* kept mounted so the Notes count is known before the tab is opened */}
        <div style={{ display: tab === 'notes' ? undefined : 'none' }}><ProjectNotes project={project} onCount={setNoteCount} /></div>
        {tab === 'claude' && (
          <div className="flex flex-col gap-2">
            {!project.path && <div className="text-sm py-4" style={{ color: T.text3 }}>Add a folder to this project to see the Claude sessions working in it.</div>}
            {project.path && mine.length === 0 && (
              <div className="text-sm py-4" style={{ color: T.text3 }}>No Claude session is working in this folder. Ask Ava to start one on “{project.name}”.</div>
            )}
            {mine.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => { selectClaude(s.id); setView('claude') }}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-left"
                style={{ cursor: 'pointer', background: T.bg, border: `1px solid ${T.border}` }}
              >
                <ClaudeMark size={16} working={s.status === 'running'} color={s.status === 'stopped' ? T.text3 : undefined} />
                <div className="flex-1 min-w-0 flex flex-col">
                  <span className="text-sm truncate" style={{ color: T.text }}>{s.name}</span>
                  <span className="text-xs truncate" style={{ color: T.text3, fontFamily: T.mono }}>{s.workspace}</span>
                </div>
                <span className="flex items-center gap-1.5 text-xs rounded px-1.5 py-0.5" style={{ color: T.text2, background: alpha(statusColor(s.status, T), 10) }}>
                  <Dot color={statusColor(s.status, T)} size={6} pulse={s.status === 'running' || !!s.pending} />
                  {statusLabel(s.status)}
                </span>
                <ChevronRight size={14} style={{ color: T.text3 }} />
              </button>
            ))}
          </div>
        )}
      </div>
    </Card>
  )
}
