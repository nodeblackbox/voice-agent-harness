/** The selected project: header (name, description, folder, actions), its Claude sessions, and the File Explorer and Notes tabs. */
import { useEffect, useState } from 'react'
import { ChevronRight, Pencil, Play, Trash2, X, Zap } from 'lucide-react'
import { PROJECT_DESCRIPTION_MAX, type Project } from '@shared/types'
import { sessionsForProject } from '@shared/projectSessions'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'
import { statusColor, statusLabel } from '../../state/claude'
import { Btn, Dot, IconBtn } from '../../components/primitives'
import { ClaudeMark } from '../claude/ClaudeMark'
import { ProjectFiles } from './ProjectFiles'
import { ProjectForm, type ProjectFormValue } from './ProjectForm'
import { ProjectNotes } from './ProjectNotes'

type Tab = 'files' | 'notes'

function Description({ project, onSave }: { project: Project; onSave: (text: string) => void }) {
  const [text, setText] = useState(project.description ?? '')
  useEffect(() => setText(project.description ?? ''), [project.id, project.description])
  const commit = () => {
    if (text.trim() !== (project.description ?? '')) onSave(text)
  }
  return (
    <input
      value={text}
      maxLength={PROJECT_DESCRIPTION_MAX}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setText(project.description ?? '')
      }}
      placeholder="Add a short description (shown on the card)"
      aria-label="Project description"
      className="text-sm w-full rounded-md px-2 py-1"
      style={{ color: T.text2, background: 'transparent', border: '1px solid transparent' }}
      onFocus={(e) => (e.currentTarget.style.border = `1px solid ${T.border}`)}
      onBlurCapture={(e) => (e.currentTarget.style.border = '1px solid transparent')}
    />
  )
}

export function ProjectDetail({ project, active, onToggleActive, onSave, onDelete }: { project: Project; active: boolean; onToggleActive: () => void; onSave: (f: ProjectFormValue) => void; onDelete: () => void }) {
  const sessions = useStore((s) => s.claudeSessions)
  const claudeOn = useStore((s) => !!s.settings?.claude?.enabled)
  const setView = useStore((s) => s.setView)
  const selectClaude = useStore((s) => s.selectClaude)
  const reloadProjects = useStore((s) => s.reloadProjects)
  const pushToast = useStore((s) => s.pushToast)
  const [tab, setTab] = useState<Tab>('files')
  const [noteCount, setNoteCount] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    setNoteCount(null)
    setEditing(false)
    setConfirmDelete(false)
  }, [project.id])
  const mine = sessionsForProject(sessions, project)

  const describe = async (text: string) => {
    await window.api.projects.setDescription(project.id, text)
    await reloadProjects()
  }
  const unlink = async (sessionId: string) => {
    await window.api.projects.unlinkSession(project.id, sessionId)
    await reloadProjects()
  }
  const startClaude = async () => {
    const r = await window.api.claude.start(project.name, undefined, project.path)
    if (!r.ok) return pushToast('warn', r.error)
    await window.api.projects.linkSession(project.id, r.session.id)
    await reloadProjects()
    selectClaude(r.session.id)
  }

  if (editing) {
    return (
      <div className="p-5 flex-1 min-w-0">
        <ProjectForm
          initial={{ id: project.id, name: project.name, description: project.description ?? '', path: project.path ?? '', defaultStyleId: project.defaultStyleId ?? '' }}
          onSave={(f) => {
            onSave(f)
            setEditing(false)
          }}
          onCancel={() => setEditing(false)}
        />
      </div>
    )
  }

  const tabs: Array<[Tab, string, number | null]> = [
    ['files', 'File Explorer', null],
    ['notes', 'Notes', noteCount]
  ]
  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <div className="px-5 pt-4 flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold truncate flex-1" style={{ color: T.text, margin: 0 }}>
            {project.name}
          </h1>
          <Btn small icon={Zap} primary={active} onClick={onToggleActive}>
            {active ? 'Active project' : 'Make active'}
          </Btn>
          <IconBtn icon={Pencil} label="Edit project" size={14} w={28} onClick={() => setEditing(true)} />
          {confirmDelete ? (
            <>
              <Btn small danger icon={Trash2} onClick={onDelete}>
                Delete project and its notes
              </Btn>
              <IconBtn icon={X} label="Keep project" size={14} w={28} onClick={() => setConfirmDelete(false)} />
            </>
          ) : (
            <IconBtn icon={Trash2} label="Delete project" size={14} w={28} onClick={() => setConfirmDelete(true)} />
          )}
        </div>
        <Description project={project} onSave={(t) => void describe(t)} />
        <div className="flex items-center gap-2 flex-wrap">
          {mine.map((s) => {
            const linked = project.sessionIds?.includes(s.id)
            return (
              <span key={s.id} className="inline-flex items-center rounded-lg" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
                <button
                  type="button"
                  onClick={() => {
                    selectClaude(s.id)
                    setView('claude')
                  }}
                  title={s.workspace}
                  className="inline-flex items-center gap-2 text-xs px-2 py-1.5"
                  style={{ cursor: 'pointer', color: T.text }}
                >
                  <ClaudeMark size={13} working={s.status === 'running'} color={s.status === 'stopped' ? T.text3 : undefined} />
                  <span className="truncate" style={{ maxWidth: 160 }}>
                    {s.name}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded px-1" style={{ color: T.text2, background: alpha(statusColor(s.status, T), 10) }}>
                    <Dot color={statusColor(s.status, T)} size={5} pulse={s.status === 'running' || !!s.pending} />
                    {statusLabel(s.status)}
                  </span>
                  <ChevronRight size={11} style={{ color: T.text3 }} />
                </button>
                {linked && (
                  <button type="button" aria-label={`Unlink ${s.name}`} title="Unlink from this project" onClick={() => void unlink(s.id)} className="px-1.5 py-1.5" style={{ cursor: 'pointer', color: T.text3 }}>
                    <X size={11} />
                  </button>
                )}
              </span>
            )
          })}
          {mine.length === 0 && (
            <span className="text-xs" style={{ color: T.text3 }}>
              No Claude session linked.
            </span>
          )}
          {claudeOn && project.path && (
            <Btn small icon={Play} onClick={() => void startClaude()}>
              Start Claude here
            </Btn>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1 px-4 mt-3" role="tablist" style={{ borderBottom: `1px solid ${T.border}` }}>
        {tabs.map(([id, label, n]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className="text-sm px-3 py-2"
            style={{ cursor: 'pointer', background: 'transparent', color: tab === id ? T.text : T.text3, borderBottom: `2px solid ${tab === id ? T.cyan : 'transparent'}`, marginBottom: -1 }}
          >
            {label}
            {n ? <span style={{ marginLeft: 6, color: T.text3, fontSize: 11 }}>{n}</span> : null}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 flex flex-col px-5 py-4 overflow-y-auto va-scroll">
        {tab === 'files' && <ProjectFiles project={project} />}
        {/* kept mounted so the Notes count is known before the tab is opened */}
        <div style={{ display: tab === 'notes' ? undefined : 'none' }}>
          <ProjectNotes project={project} onCount={setNoteCount} />
        </div>
      </div>
    </div>
  )
}
