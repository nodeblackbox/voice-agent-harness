/** One project in the left column: name, one-line description, and whether a Claude Code session is linked and running. */
import { FolderKanban, Pin } from 'lucide-react'
import type { CcSession } from '@shared/claude'
import type { Project } from '@shared/types'
import { projectBadge } from '@shared/projectSessions'
import { T, alpha } from '../../theme'
import { Dot } from '../../components/primitives'

const BADGE_COLOR = { none: T.text3, linked: T.green, running: T.violet, attention: T.amber } as const

export function ClaudeBadge({ project, sessions }: { project: Project; sessions: CcSession[] }) {
  const b = projectBadge(sessions, project)
  const color = BADGE_COLOR[b.state]
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs"
      title={b.label}
      data-badge={b.state}
      style={{ color: b.state === 'none' ? T.text3 : T.text2, background: b.state === 'none' ? 'transparent' : alpha(color, 12), border: b.state === 'none' ? `1px dashed ${T.border}` : '1px solid transparent', fontSize: 10.5 }}
    >
      <Dot color={color} size={6} pulse={b.state === 'running' || b.state === 'attention'} />
      {b.label}
    </span>
  )
}

export function ProjectCard({ project, sessions, selected, active, onClick, onPin }: { project: Project; sessions: CcSession[]; selected: boolean; active: boolean; onClick: () => void; onPin?: () => void }) {
  return (
    <div className="relative" data-pinned={project.pinned ? 'true' : 'false'}>
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className="flex flex-col gap-1.5 rounded-xl p-3 text-left w-full"
      style={{ cursor: 'pointer', background: selected ? alpha(T.cyan, 8) : T.surface, border: `1px solid ${selected ? alpha(T.cyan, 40) : T.border}`, boxShadow: selected ? `inset 2px 0 0 ${T.cyan}` : undefined, paddingRight: onPin ? 36 : undefined }}
    >
      <span className="flex items-center gap-2 min-w-0">
        <FolderKanban size={14} style={{ color: selected ? T.cyan : T.text3, flexShrink: 0 }} />
        <span className="text-sm font-medium truncate flex-1" style={{ color: T.text }}>{project.name}</span>
        {active && <span className="text-xs" style={{ color: T.cyan, fontSize: 10.5 }}>active</span>}
      </span>
      <span className="text-xs truncate" style={{ color: project.description ? T.text2 : T.text3, fontStyle: project.description ? undefined : 'italic' }}>
        {project.description || 'No description yet'}
      </span>
      <ClaudeBadge project={project} sessions={sessions} />
    </button>
    {onPin && (
      <button
        type="button"
        onClick={onPin}
        aria-label={project.pinned ? `Unpin ${project.name}` : `Pin ${project.name}`}
        title={project.pinned ? 'Pinned to the top. Click to unpin' : 'Pin to the top'}
        className="absolute flex items-center justify-center rounded-md"
        style={{ top: 8, right: 8, width: 24, height: 24, cursor: 'pointer', background: project.pinned ? alpha(T.amber, 14) : 'transparent', border: '1px solid transparent', color: project.pinned ? T.amber : T.text3 }}
      >
        <Pin size={13} style={{ fill: project.pinned ? T.amber : 'none', transform: project.pinned ? undefined : 'rotate(45deg)' }} />
      </button>
    )}
    </div>
  )
}
