// The right-hand panel for one Linear issue: state, priority, description, links and comments.
import { useEffect, useState } from 'react'
import { ExternalLink, Send, X } from 'lucide-react'
import type { LinearIssueDetail, LinearJob, LinearState } from '@shared/linear'
import { PRIORITIES, orderStates } from '@shared/linear'
import { T } from '../../theme'
import { Btn, IconBtn, SectionTitle, Select } from '../../components/primitives'
import { Markdown } from '../claude/Markdown'
import { LabelChip, PriorityIcon, StateIcon } from './bits'
import { SendToSession } from './SendToSession'

const RELATION: Record<string, [string, string]> = {
  blocks: ['Blocks', 'Blocked by'],
  duplicate: ['Duplicate of', 'Duplicated by'],
  related: ['Related to', 'Related to'],
  similar: ['Similar to', 'Similar to']
}

export function IssuePanel({
  id,
  states,
  version,
  job,
  onClose,
  onChange,
  onOpen,
  onSent
}: {
  id: string
  states: LinearState[]
  /** Bumped by the board after it changes this issue, so the panel re-reads it. */
  version: number
  /** The session working on this issue right now, if any. */
  job?: LinearJob
  /** The issue was handed to a session: the board should look again. */
  onSent?: () => void
  onClose: () => void
  onChange: (id: string, patch: { stateId?: string; priority?: number }) => Promise<void>
  onOpen: (identifier: string) => void
}) {
  const [issue, setIssue] = useState<LinearIssueDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)

  const load = async (): Promise<void> => {
    try {
      setIssue(await window.api.linear.issue(id))
      setError(null)
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  useEffect(() => {
    setIssue(null)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, version])

  const send = async (): Promise<void> => {
    if (!issue || !comment.trim()) return
    setSending(true)
    try {
      await window.api.linear.comment(issue.id, comment)
      setComment('')
      await load()
    } finally {
      setSending(false)
    }
  }

  const stateOptions = orderStates(states).map((s) => ({ id: s.id, label: s.name }))
  const priorityOptions = PRIORITIES.map((p) => ({ id: String(p.value), label: p.label }))

  return (
    <aside
      aria-label="Issue details"
      className="flex flex-col"
      style={{ width: 440, flexShrink: 0, borderLeft: `1px solid ${T.border}`, background: T.surface, minHeight: 0 }}
    >
      <div className="flex items-center gap-2 px-4" style={{ height: 48, borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
        <span className="text-xs" style={{ fontFamily: T.mono, color: T.text3 }}>
          {issue?.identifier ?? id}
        </span>
        <div className="flex-1" />
        {issue && <IconBtn icon={ExternalLink} label="Open in Linear" w={28} size={14} onClick={() => void window.api.linear.open(issue.url)} />}
        <IconBtn icon={X} label="Close" w={28} size={15} onClick={onClose} />
      </div>

      <div className="va-scroll flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-5" style={{ minHeight: 0 }}>
        {error && (
          <div className="text-sm rounded-lg px-3 py-2" style={{ background: T.redTint, color: T.red }}>
            {error}
          </div>
        )}
        {!issue && !error && <div className="text-sm" style={{ color: T.text3 }}>Loading…</div>}
        {issue && (
          <>
            <h2 className="text-lg font-semibold" style={{ margin: 0, color: T.text, lineHeight: 1.35 }}>
              {issue.title}
            </h2>

            <div className="grid gap-x-3 gap-y-2 text-xs items-center" style={{ gridTemplateColumns: '84px 1fr' }}>
              <span style={{ color: T.text3 }}>Status</span>
              <div className="flex items-center gap-2">
                <StateIcon type={issue.state.type} color={issue.state.color} />
                <Select
                  value={issue.state.id}
                  width={190}
                  options={stateOptions}
                  onChange={(v) => void onChange(issue.id, { stateId: v }).then(load)}
                />
              </div>
              <span style={{ color: T.text3 }}>Priority</span>
              <div className="flex items-center gap-2">
                <PriorityIcon p={issue.priority} />
                <Select
                  value={String(issue.priority)}
                  width={190}
                  options={priorityOptions}
                  onChange={(v) => void onChange(issue.id, { priority: Number(v) }).then(load)}
                />
              </div>
              {issue.assignee && (
                <>
                  <span style={{ color: T.text3 }}>Assignee</span>
                  <span style={{ color: T.text2 }}>{issue.assignee}</span>
                </>
              )}
              {issue.project && (
                <>
                  <span style={{ color: T.text3 }}>Project</span>
                  <span style={{ color: T.text2 }}>{issue.project}</span>
                </>
              )}
              {(issue.estimate != null || issue.dueDate) && (
                <>
                  <span style={{ color: T.text3 }}>{issue.dueDate ? 'Due' : 'Estimate'}</span>
                  <span style={{ color: T.text2 }}>
                    {[issue.dueDate, issue.estimate != null ? `${issue.estimate} pts` : null].filter(Boolean).join(' · ')}
                  </span>
                </>
              )}
              {issue.labels.length > 0 && (
                <>
                  <span style={{ color: T.text3 }}>Labels</span>
                  <div className="flex flex-wrap gap-1">
                    {issue.labels.map((l) => (
                      <LabelChip key={l.name} name={l.name} color={l.color} />
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <SectionTitle>Description</SectionTitle>
              {issue.description?.trim() ? (
                <div className="text-sm" style={{ color: T.text2, lineHeight: 1.6 }}>
                  <Markdown text={issue.description} />
                </div>
              ) : (
                <div className="text-sm" style={{ color: T.text3 }}>No description.</div>
              )}
            </div>

            {!!window.api.linear.send && !['completed', 'canceled', 'duplicate'].includes(issue.state.type) && <SendToSession issue={issue} job={job} onSent={() => { onSent?.(); void load() }} />}

            {(issue.parent || issue.children.length > 0 || issue.relations.length > 0) && (
              <div className="flex flex-col gap-1.5">
                <SectionTitle>Linked issues</SectionTitle>
                {issue.parent && <LinkRow kind="Sub-issue of" identifier={issue.parent.identifier} title={issue.parent.title} onOpen={onOpen} />}
                {issue.children.map((c) => (
                  <LinkRow key={c.identifier} kind="Sub-issue" identifier={c.identifier} title={c.title} tail={c.state} onOpen={onOpen} />
                ))}
                {issue.relations.map((r) => (
                  <LinkRow
                    key={`${r.type}-${r.identifier}-${r.inverse}`}
                    kind={(RELATION[r.type] ?? [r.type, r.type])[r.inverse ? 1 : 0]}
                    identifier={r.identifier}
                    title={r.title}
                    onOpen={onOpen}
                  />
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <SectionTitle>Activity · {issue.comments.length} comment{issue.comments.length === 1 ? '' : 's'}</SectionTitle>
              {issue.comments.map((c) => (
                <div key={c.id} className="rounded-lg px-3 py-2" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
                  <div className="text-[11px] mb-1" style={{ color: T.text3 }}>
                    <span style={{ color: T.text2, fontWeight: 500 }}>{c.user ?? 'Someone'}</span> · {new Date(c.createdAt).toLocaleString()}
                  </div>
                  <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55 }}>
                    <Markdown text={c.body} />
                  </div>
                </div>
              ))}
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send()
                }}
                placeholder="Leave a comment… (Ctrl+Enter to send)"
                rows={3}
                className="text-sm rounded-lg px-3 py-2 outline-none resize-y"
                style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}`, fontFamily: 'inherit' }}
              />
              <div className="flex justify-end">
                <Btn small primary icon={Send} disabled={!comment.trim() || sending} onClick={() => void send()}>
                  {sending ? 'Sending…' : 'Comment'}
                </Btn>
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}

function LinkRow({ kind, identifier, title, tail, onOpen }: { kind: string; identifier: string; title: string; tail?: string; onOpen: (id: string) => void }) {
  return (
    <button
      onClick={() => onOpen(identifier)}
      className="flex items-center gap-2 text-xs rounded-md px-2 py-1.5 text-left"
      style={{ background: 'transparent', border: `1px solid ${T.border}`, color: T.text2, cursor: 'pointer' }}
    >
      <span style={{ color: T.text3, width: 82, flexShrink: 0 }}>{kind}</span>
      <span style={{ fontFamily: T.mono, color: T.text3, flexShrink: 0 }}>{identifier}</span>
      <span className="truncate flex-1">{title}</span>
      {tail && <span style={{ color: T.text3, flexShrink: 0 }}>{tail}</span>}
    </button>
  )
}
