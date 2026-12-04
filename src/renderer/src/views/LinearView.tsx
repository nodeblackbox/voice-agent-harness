// Linear Kanban board: one column per workflow state; drag a card to move it, click it for details.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Eye, EyeOff, Plus, RefreshCw, Search, Sparkles, SquareKanban, X } from 'lucide-react'
import type { LinearBoard, LinearIssue, LinearJob, LinearState } from '@shared/linear'
import { PRIORITIES, orderIssues, orderStates } from '@shared/linear'
import { T, alpha } from '../theme'
import { useStore } from '../state/store'
import { Btn, IconBtn, Select } from '../components/primitives'
import { IssuePanel } from './linear/IssuePanel'
import { TidyPanel } from './linear/TidyPanel'
import { Avatar, LabelChip, PriorityIcon, StateIcon, ago } from './linear/bits'

const TEAM_KEY = 'va.linear.team'
const CLOSED_KEY = 'va.linear.showClosed'
/** Refresh the board this often while it is open (Linear allows 2,500 requests an hour per key). */
const POLL_MS = 60_000
const CLOSED = new Set(['canceled', 'duplicate'])

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const write = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* private mode: just don't remember */
  }
}

const cleanError = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function LinearView() {
  const pushToast = useStore((s) => s.pushToast)
  const [board, setBoard] = useState<LinearBoard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [showClosed, setShowClosed] = useState(read(CLOSED_KEY) === '1')
  const [selected, setSelected] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const [adding, setAdding] = useState<string | null>(null)
  const [tidying, setTidying] = useState(false)
  const [jobs, setJobs] = useState<LinearJob[]>([])
  // a session's job was handed over, checked or finished: its card may have moved by itself
  const reports = useStore((s) => s.reports)
  const [, tick] = useState(0)
  const teamRef = useRef<string | undefined>(read(TEAM_KEY) ?? undefined)

  const load = useCallback(async (teamId = teamRef.current): Promise<void> => {
    setLoading(true)
    try {
      const b = await window.api.linear.board(teamId)
      teamRef.current = b.team.id
      write(TEAM_KEY, b.team.id)
      setBoard(b)
      setError(null)
      // which cards are out with a session (an older main process, before a restart, cannot say)
      void window.api.linear.jobs?.().then(setJobs).catch(() => undefined)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const poll = setInterval(() => document.visibilityState === 'visible' && void load(), POLL_MS)
    const clock = setInterval(() => tick((n) => n + 1), 15_000)
    const focus = (): void => void load()
    window.addEventListener('focus', focus)
    return () => {
      clearInterval(poll)
      clearInterval(clock)
      window.removeEventListener('focus', focus)
    }
  }, [load])

  const seenReports = useRef(reports)
  useEffect(() => {
    if (seenReports.current === reports) return
    seenReports.current = reports
    void load()
  }, [reports, load])

  /** Optimistic: the card moves at once and moves back if Linear refuses. */
  const change = useCallback(
    async (id: string, patch: { stateId?: string; priority?: number }): Promise<void> => {
      const before = board
      if (board) {
        setBoard({
          ...board,
          issues: board.issues.map((i) =>
            i.id === id
              ? {
                  ...i,
                  ...(patch.stateId ? { stateId: patch.stateId } : {}),
                  ...(typeof patch.priority === 'number' ? { priority: patch.priority } : {}),
                  updatedAt: new Date().toISOString()
                }
              : i
          )
        })
      }
      try {
        await window.api.linear.update(id, patch)
        setVersion((v) => v + 1)
      } catch (e) {
        if (before) setBoard(before)
        pushToast('error', `Linear: ${cleanError(e)}`)
      }
    },
    [board, pushToast]
  )

  const create = async (stateId: string, title: string, priority: number): Promise<void> => {
    if (!board) return
    try {
      const made = await window.api.linear.create({ teamId: board.team.id, title, priority, stateId })
      pushToast('info', `Created ${made.identifier}`)
      setAdding(null)
      await load()
    } catch (e) {
      pushToast('error', `Linear: ${cleanError(e)}`)
    }
  }

  const columns = useMemo(() => {
    if (!board) return []
    const q = query.trim().toLowerCase()
    const match = (i: LinearIssue): boolean =>
      !q ||
      i.title.toLowerCase().includes(q) ||
      i.identifier.toLowerCase().includes(q) ||
      i.labels.some((l) => l.name.toLowerCase().includes(q)) ||
      (i.assignee?.name.toLowerCase().includes(q) ?? false) ||
      (i.project?.toLowerCase().includes(q) ?? false)
    return orderStates(board.states)
      .filter((s) => showClosed || !CLOSED.has(s.type))
      .map((s) => ({ state: s, issues: orderIssues(board.issues.filter((i) => i.stateId === s.id && match(i))) }))
  }, [board, query, showClosed])

  const openByIdentifier = (identifier: string): void => {
    const hit = board?.issues.find((i) => i.identifier === identifier)
    setSelected(hit?.id ?? identifier)
  }

  const noKey = error?.includes('LINEAR_API_KEY')

  return (
    <div className="flex-1 flex flex-col min-w-0" style={{ minHeight: 0 }}>
      <header className="flex items-center gap-3 px-5" style={{ height: 56, borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
        <SquareKanban size={17} style={{ color: T.violet }} />
        <h1 className="text-base font-semibold" style={{ margin: 0, color: T.text }}>
          Linear
        </h1>
        {board && board.teams.length > 1 ? (
          <Select value={board.team.id} width={170} options={board.teams.map((t) => ({ id: t.id, label: `${t.name} (${t.key})` }))} onChange={(v) => void load(v)} />
        ) : (
          board && (
            <span className="text-sm" style={{ color: T.text3 }}>
              {board.team.name} · {board.team.key}
            </span>
          )
        )}
        <div className="flex-1" />
        {board && (
          <span className="text-xs" style={{ color: T.text3 }}>
            {board.issues.length} issue{board.issues.length === 1 ? '' : 's'}
            {board.truncated ? ' (most recent)' : ''} · updated {ago(board.fetchedAt)}
          </span>
        )}
        <div className="flex items-center gap-2 rounded-lg px-2" style={{ height: 30, border: `1px solid ${T.border}`, background: T.bg, width: 220 }}>
          <Search size={13} style={{ color: T.text3, flexShrink: 0 }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter issues"
            aria-label="Filter issues"
            className="flex-1 text-sm outline-none bg-transparent"
            style={{ color: T.text, border: 'none', minWidth: 0 }}
          />
          {query && <IconBtn icon={X} label="Clear filter" w={20} size={12} onClick={() => setQuery('')} />}
        </div>
        <IconBtn
          icon={showClosed ? Eye : EyeOff}
          label={showClosed ? 'Hide canceled and duplicate columns' : 'Show canceled and duplicate columns'}
          w={30}
          size={15}
          active={showClosed}
          onClick={() => {
            setShowClosed(!showClosed)
            write(CLOSED_KEY, showClosed ? '0' : '1')
          }}
        />
        <span className={loading ? 'va-spin' : undefined} style={{ display: 'inline-flex' }}>
          <IconBtn icon={RefreshCw} label="Refresh" w={30} size={14} onClick={() => void load()} disabled={loading} />
        </span>
        <Btn small icon={Sparkles} disabled={!board} onClick={() => { setSelected(null); setTidying(true) }}>
          Tidy
        </Btn>
        <Btn small primary icon={Plus} disabled={!board} onClick={() => setAdding(columns.find((c) => c.state.type === 'unstarted')?.state.id ?? columns[0]?.state.id ?? null)}>
          New issue
        </Btn>
      </header>

      <div className="flex flex-1 min-h-0">
        {error && !board ? (
          <div className="flex-1 flex items-center justify-center p-8">
            <div className="flex flex-col items-center gap-3 text-center" style={{ maxWidth: 440 }}>
              <SquareKanban size={30} style={{ color: T.text3 }} />
              <div className="text-sm font-medium" style={{ color: T.text }}>
                {noKey ? 'Connect Linear' : "Couldn't load the board"}
              </div>
              <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55 }}>
                {noKey ? (
                  <>
                    Add a personal API key as <code style={{ fontFamily: T.mono }}>LINEAR_API_KEY</code> in the app's <code style={{ fontFamily: T.mono }}>.env</code>{' '}
                    (Linear → Settings → Security &amp; access), then restart the app.
                  </>
                ) : (
                  error
                )}
              </div>
              {!noKey && (
                <Btn small icon={RefreshCw} onClick={() => void load()}>
                  Try again
                </Btn>
              )}
            </div>
          </div>
        ) : !board ? (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: T.text3 }}>
            Loading the board…
          </div>
        ) : (
          <div className="va-scroll flex-1 flex gap-3 overflow-x-auto px-4 py-4" style={{ minHeight: 0, minWidth: 0 }}>
            {columns.map(({ state, issues }) => (
              <Column
                key={state.id}
                state={state}
                issues={issues}
                selected={selected}
                jobs={jobs}
                adding={adding === state.id}
                onAdd={() => setAdding(state.id)}
                onCancelAdd={() => setAdding(null)}
                onCreate={(title, priority) => create(state.id, title, priority)}
                onDropIssue={(id) => {
                  const issue = board.issues.find((i) => i.id === id)
                  if (issue && issue.stateId !== state.id) void change(id, { stateId: state.id })
                }}
                onSelect={(id) => { setTidying(false); setSelected(id) }}
              />
            ))}
          </div>
        )}
        {selected && board && (
          <IssuePanel
            id={selected}
            states={board.states}
            version={version}
            job={jobs.find((j) => j.issue === board.issues.find((i) => i.id === selected)?.identifier)}
            onClose={() => setSelected(null)}
            onChange={change}
            onOpen={openByIdentifier}
            onSent={() => { setVersion((v) => v + 1); setTimeout(() => void load(), 1500) }}
          />
        )}
        {tidying && !selected && board && (
          <TidyPanel teamId={board.team.id} onClose={() => setTidying(false)} onMoved={() => void load()} onOpen={openByIdentifier} />
        )}
      </div>
    </div>
  )
}

function Column({
  state,
  issues,
  selected,
  jobs,
  adding,
  onAdd,
  onCancelAdd,
  onCreate,
  onDropIssue,
  onSelect
}: {
  state: LinearState
  issues: LinearIssue[]
  selected: string | null
  jobs: LinearJob[]
  adding: boolean
  onAdd: () => void
  onCancelAdd: () => void
  onCreate: (title: string, priority: number) => Promise<void>
  onDropIssue: (id: string) => void
  onSelect: (id: string) => void
}) {
  const [over, setOver] = useState(false)
  return (
    <section
      aria-label={`${state.name} column`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('application/x-linear-issue')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const id = e.dataTransfer.getData('application/x-linear-issue')
        if (id) onDropIssue(id)
      }}
      className="flex flex-col rounded-xl"
      style={{
        width: 284,
        flexShrink: 0,
        minHeight: 0,
        background: over ? alpha(T.violet, 8) : alpha(T.surface, 60),
        border: `1px solid ${over ? T.violetBorder : 'transparent'}`,
        transition: 'background .12s, border-color .12s'
      }}
    >
      <div className="flex items-center gap-2 px-3" style={{ height: 40, flexShrink: 0 }}>
        <StateIcon type={state.type} color={state.color} />
        <span className="text-sm font-medium" style={{ color: T.text }}>
          {state.name}
        </span>
        <span className="text-xs" style={{ color: T.text3 }}>
          {issues.length}
        </span>
        <div className="flex-1" />
        <IconBtn icon={Plus} label={`New issue in ${state.name}`} w={24} size={13} onClick={onAdd} />
      </div>
      <div className="va-scroll flex-1 overflow-y-auto px-2 pb-2 flex flex-col gap-2" style={{ minHeight: 0 }}>
        {adding && <QuickAdd onCreate={onCreate} onCancel={onCancelAdd} />}
        {issues.map((i) => (
          <IssueCard key={i.id} issue={i} job={jobs.find((j) => j.issue === i.identifier)} active={selected === i.id} onClick={() => onSelect(i.id)} />
        ))}
        {issues.length === 0 && !adding && (
          <div className="text-xs text-center rounded-lg py-5" style={{ color: T.text3, border: `1px dashed ${T.border}` }}>
            Drop issues here
          </div>
        )}
      </div>
    </section>
  )
}

function IssueCard({ issue, job, active, onClick }: { issue: LinearIssue; job?: LinearJob; active: boolean; onClick: () => void }) {
  const [dragging, setDragging] = useState(false)
  return (
    <article
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-linear-issue', issue.id)
        e.dataTransfer.effectAllowed = 'move'
        setDragging(true)
      }}
      onDragEnd={() => setDragging(false)}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
      tabIndex={0}
      aria-label={`${issue.identifier} ${issue.title}`}
      className="rounded-lg px-3 py-2.5 flex flex-col gap-2 outline-none"
      style={{
        background: active ? T.raised : T.surface,
        border: `1px solid ${active ? T.violetBorder : T.border}`,
        boxShadow: active ? `0 0 0 1px ${T.violetBorder}` : undefined,
        cursor: 'grab',
        opacity: dragging ? 0.4 : 1
      }}
    >
      <div className="flex items-center gap-2">
        <span className="text-[11px]" style={{ fontFamily: T.mono, color: T.text3 }}>
          {issue.identifier}
        </span>
        {issue.parent && (
          <span className="text-[10.5px] truncate" style={{ color: T.text3 }}>
            ↳ {issue.parent}
          </span>
        )}
        <div className="flex-1" />
        {issue.assignee && <Avatar name={issue.assignee.name} url={issue.assignee.avatarUrl} />}
      </div>
      <div className="text-[13px]" style={{ color: T.text, lineHeight: 1.4 }}>
        {issue.title}
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="inline-flex items-center justify-center rounded" style={{ width: 20, height: 20, border: `1px solid ${T.border}` }} title={issue.priorityLabel}>
          <PriorityIcon p={issue.priority} size={12} />
        </span>
        {issue.labels.slice(0, 3).map((l) => (
          <LabelChip key={l.name} name={l.name} color={l.color} />
        ))}
        {issue.estimate != null && (
          <span className="text-[10.5px] rounded px-1.5" style={{ color: T.text3, border: `1px solid ${T.border}` }}>
            {issue.estimate} pt
          </span>
        )}
        {issue.dueDate && (
          <span className="text-[10.5px] rounded px-1.5" style={{ color: new Date(issue.dueDate) < new Date() ? T.red : T.text3, border: `1px solid ${T.border}` }}>
            due {issue.dueDate.slice(5)}
          </span>
        )}
      </div>
      {issue.project && (
        <div className="text-[11px] truncate" style={{ color: T.text3 }}>
          {issue.project}
        </div>
      )}
      {job && (
        <div className="text-[11px] inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 self-start" style={{ color: T.claudeText, background: alpha(T.claude, 12), maxWidth: '100%' }} title={`The Claude Code session "${job.session}" is working on this`}>
          <span className="va-pulse" style={{ width: 6, height: 6, borderRadius: '50%', background: T.claude, flexShrink: 0 }} />
          <span className="truncate">{job.session} is on it</span>
        </div>
      )}
    </article>
  )
}

function QuickAdd({ onCreate, onCancel }: { onCreate: (title: string, priority: number) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState('0')
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    if (!title.trim() || busy) return
    setBusy(true)
    await onCreate(title.trim(), Number(priority))
    setBusy(false)
  }
  return (
    <div className="rounded-lg p-2 flex flex-col gap-2" style={{ background: T.surface, border: `1px solid ${T.violetBorder}` }}>
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void submit()
          if (e.key === 'Escape') onCancel()
        }}
        placeholder="Issue title"
        aria-label="New issue title"
        className="text-[13px] rounded-md px-2 py-1.5 outline-none"
        style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}` }}
      />
      <div className="flex items-center gap-1.5">
        <Select value={priority} width={128} options={PRIORITIES.map((p) => ({ id: String(p.value), label: p.label }))} onChange={setPriority} />
        <div className="flex-1" />
        <IconBtn icon={X} label="Cancel" w={26} size={13} onClick={onCancel} />
        <Btn small primary icon={Check} disabled={!title.trim() || busy} onClick={() => void submit()}>
          {busy ? 'Adding…' : 'Add'}
        </Btn>
      </div>
    </div>
  )
}
