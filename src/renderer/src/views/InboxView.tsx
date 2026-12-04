/**
 * The Inbox: one report per finished Claude Code session run. A job the assistant handed over is checked against
 * what was asked, so each report says what happened and what it led to: done, carried on by itself, a next step
 * waiting for a yes, or a question only the user can answer. Those two kinds sit on top until they are dealt with.
 */
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Check, CheckCheck, ChevronDown, ChevronRight, CircleCheck, CircleDot, CircleHelp, CornerDownRight, ExternalLink, Send, Trash2, X, type LucideIcon } from 'lucide-react'
import { DEFAULT_FOLLOW, FOLLOW_MODES, VERDICT_LABEL, unreadCount, waitingReports, type FollowMode, type ReportVerdict, type SessionReport } from '@shared/followup'
import { useStore } from '../state/store'
import { T, alpha } from '../theme'
import { Btn, Empty, Page } from '../components/primitives'
import { Markdown } from './claude/Markdown'

const LOOK: Record<ReportVerdict, { icon: LucideIcon; color: string }> = {
  done: { icon: CircleCheck, color: T.green },
  continued: { icon: CornerDownRight, color: T.cyan },
  suggested: { icon: ArrowRight, color: T.violet },
  needs_you: { icon: CircleHelp, color: T.amber },
  finished: { icon: CircleDot, color: T.text3 }
}

/** "just now", "12 min ago", "3 h ago", else the date. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

function Chip({ children, color = T.text2, tint }: { children: React.ReactNode; color?: string; tint?: string }) {
  return (
    <span className="inline-flex items-center rounded text-xs whitespace-nowrap" style={{ padding: '1px 6px', color, background: tint ?? T.raised, lineHeight: 1.5 }}>
      {children}
    </span>
  )
}

/** A labelled block inside an opened report. */
function Part({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs" style={{ color: T.text3, fontWeight: 500, letterSpacing: '0.02em' }}>{label}</div>
      {children}
    </div>
  )
}

function ReportCard({ r, onOpenSession }: { r: SessionReport; onOpenSession: (id: string) => void }) {
  const waiting = !r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested')
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const look = LOOK[r.verdict]
  const Icon = look.icon

  const toggle = () => {
    setOpen(!open)
    if (!open && !r.read) void window.api.reports.read([r.id])
  }
  const act = async (action: 'send' | 'reply' | 'dismiss', body = '') => {
    setBusy(true)
    setError('')
    const res = await window.api.reports.act(r.id, action, body)
    setBusy(false)
    if (!res.ok) setError(res.error)
    else {
      setText('')
      setEditing(false)
    }
  }

  return (
    <article
      aria-label={`${r.session}: ${VERDICT_LABEL[r.verdict]}`}
      className="rounded-xl va-fade"
      style={{ background: T.surface, border: `1px solid ${waiting ? alpha(look.color, 45) : T.border}`, overflow: 'hidden' }}
    >
      <div role="button" tabIndex={0} aria-expanded={open} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }} className="flex items-start gap-3" style={{ padding: '12px 14px', cursor: 'pointer' }}>
        <Icon size={16} style={{ color: look.color, flexShrink: 0, marginTop: 2 }} />
        <div className="flex flex-col gap-1" style={{ minWidth: 0, flex: 1 }}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm" style={{ color: T.text, fontWeight: 600 }}>{r.session}</span>
            <Chip color={look.color} tint={alpha(look.color, 12)}>{r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested') ? 'Dealt with' : VERDICT_LABEL[r.verdict]}</Chip>
            {r.issue && <Chip>{r.issue}</Chip>}
            {r.moved && <span className="text-xs" style={{ color: T.text3 }}>{r.moved}</span>}
            <span className="text-xs" style={{ color: T.text3, marginLeft: 'auto' }}>{ago(r.at)}</span>
            {!r.read && <span aria-label="Unread" style={{ width: 7, height: 7, borderRadius: '50%', background: T.cyan, flexShrink: 0 }} />}
          </div>
          <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55 }}>{r.headline}.</div>
        </div>
        {open ? <ChevronDown size={14} style={{ color: T.text3, flexShrink: 0, marginTop: 3 }} /> : <ChevronRight size={14} style={{ color: T.text3, flexShrink: 0, marginTop: 3 }} />}
      </div>

      {waiting && r.verdict === 'needs_you' && (
        <div className="flex flex-col gap-2" style={{ padding: '0 14px 12px 43px' }}>
          <div className="text-sm rounded-lg" style={{ padding: '8px 10px', background: alpha(T.amber, 9), borderLeft: `2px solid ${alpha(T.amber, 60)}`, color: T.text, lineHeight: 1.55 }}>{r.question}</div>
          <div className="flex items-end gap-2">
            <textarea
              aria-label={`Answer for ${r.session}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && text.trim()) { e.preventDefault(); void act('reply', text) } }}
              placeholder="Your answer, or say it to the assistant"
              rows={1}
              className="text-sm rounded-lg flex-1"
              style={{ padding: '7px 10px', background: T.bg, border: `1px solid ${T.border}`, color: T.text, resize: 'vertical', minHeight: 34, outline: 'none', fontFamily: 'inherit' }}
            />
            <Btn primary small icon={Send} disabled={busy || !text.trim()} onClick={() => void act('reply', text)}>Answer</Btn>
            <Btn small icon={X} disabled={busy} onClick={() => void act('dismiss')}>Dismiss</Btn>
          </div>
        </div>
      )}

      {waiting && r.verdict === 'suggested' && (
        <div className="flex flex-col gap-2" style={{ padding: '0 14px 12px 43px' }}>
          {editing ? (
            <textarea
              aria-label={`Next step for ${r.session}`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              className="text-sm rounded-lg"
              style={{ padding: '8px 10px', background: T.bg, border: `1px solid ${T.border}`, color: T.text, resize: 'vertical', outline: 'none', fontFamily: 'inherit', lineHeight: 1.55 }}
            />
          ) : (
            <div className="text-sm rounded-lg" style={{ padding: '8px 10px', background: alpha(T.violet, 8), borderLeft: `2px solid ${alpha(T.violet, 55)}`, color: T.text, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{r.next}</div>
          )}
          <div className="flex items-center gap-2">
            <Btn primary small icon={Send} disabled={busy || (editing && !text.trim())} onClick={() => void act('send', editing ? text : '')}>Send it</Btn>
            {!editing && <Btn small disabled={busy} onClick={() => { setText(r.next ?? ''); setEditing(true) }}>Change it first</Btn>}
            <Btn small icon={X} disabled={busy} onClick={() => void act('dismiss')}>Dismiss</Btn>
          </div>
        </div>
      )}
      {error && <div className="text-xs" style={{ padding: '0 14px 10px 43px', color: T.red }}>{error}</div>}

      {open && (
        <div className="flex flex-col gap-3" style={{ padding: '12px 14px 14px 43px', borderTop: `1px solid ${T.border}`, background: alpha(T.raised, 40) }}>
          {r.verdict === 'continued' && r.next && (
            <Part label="Sent on with">
              <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{r.next}</div>
            </Part>
          )}
          {r.reason && (
            <Part label="Why">
              <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55 }}>{r.reason}</div>
            </Part>
          )}
          {r.ask && (
            <Part label="What you asked">
              <div className="text-sm" style={{ color: T.text2, lineHeight: 1.55, paddingLeft: 10, borderLeft: `2px solid ${T.borderStrong}`, whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto' }}>{r.ask}</div>
            </Part>
          )}
          <Part label={`Its reply${typeof r.changedFiles === 'number' && r.changedFiles > 0 ? ` · ${r.changedFiles} uncommitted file${r.changedFiles === 1 ? '' : 's'}` : ''}`}>
            <div className="text-sm va-scroll" style={{ color: T.text2, maxHeight: 320, overflowY: 'auto' }}>
              <Markdown text={r.summary || 'Nothing was said.'} />
            </div>
          </Part>
          <button type="button" onClick={() => onOpenSession(r.sessionId)} className="self-start inline-flex items-center gap-1.5 text-xs" style={{ color: T.cyan, background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }}>
            <ExternalLink size={12} /> Open the session
          </button>
        </div>
      )}
    </article>
  )
}

/** How far the assistant goes by itself when a session finishes. */
function ModeSwitch() {
  const claude = useStore((s) => s.settings?.claude)
  const updateSettings = useStore((s) => s.updateSettings)
  if (!claude) return null
  const f = { ...DEFAULT_FOLLOW, ...(claude.followUp ?? {}) }
  const pick = (mode: FollowMode) => void updateSettings({ claude: { ...claude, followUp: { ...f, mode } } })
  const current = FOLLOW_MODES.find((m) => m.id === f.mode) ?? FOLLOW_MODES[0]!
  return (
    <div className="flex items-center gap-3 flex-wrap rounded-xl" style={{ padding: '10px 14px', background: T.surface, border: `1px solid ${T.border}` }}>
      <div role="radiogroup" aria-label="When a session finishes" className="inline-flex rounded-lg" style={{ padding: 2, background: T.bg, border: `1px solid ${T.border}` }}>
        {FOLLOW_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={m.id === f.mode}
            onClick={() => pick(m.id)}
            className="text-xs rounded-md"
            style={{ padding: '4px 10px', border: 'none', cursor: 'pointer', color: m.id === f.mode ? T.text : T.text3, background: m.id === f.mode ? T.raised : 'transparent', fontWeight: m.id === f.mode ? 600 : 400 }}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="text-xs" style={{ color: T.text2, lineHeight: 1.5, flex: 1, minWidth: 220 }}>{current.blurb}</div>
    </div>
  )
}

export function InboxView() {
  const reports = useStore((s) => s.reports)
  const setView = useStore((s) => s.setView)
  const selectClaude = useStore((s) => s.selectClaude)
  const waiting = useMemo(() => waitingReports(reports), [reports])
  const rest = useMemo(() => reports.filter((r) => !waiting.includes(r)), [reports, waiting])
  const unread = unreadCount(reports)
  // the time labels move on while the view is open
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])
  const openSession = (id: string) => {
    selectClaude(id)
    setView('claude')
  }
  return (
    <Page
      title="Inbox"
      sub="What your Claude Code sessions finished, checked against what you asked for."
      actions={
        <div className="flex items-center gap-2">
          <Btn small icon={CheckCheck} disabled={!unread} onClick={() => void window.api.reports.read()}>Mark all read</Btn>
          <Btn small icon={Trash2} disabled={!rest.some((r) => r.read)} onClick={() => void window.api.reports.clear()}>Clear read</Btn>
        </div>
      }
    >
      <ModeSwitch />
      {!reports.length && (
        <Empty>
          Nothing yet. When a session finishes a job, its report lands here: what it did, whether that covers what you asked, and what happened next.
        </Empty>
      )}
      {waiting.length > 0 && (
        <section aria-label="Waiting on you" className="flex flex-col gap-2">
          <h2 className="text-xs flex items-center gap-2" style={{ color: T.amber, margin: 0, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            Waiting on you <span style={{ color: T.text3, fontWeight: 400 }}>{waiting.length}</span>
          </h2>
          {waiting.map((r) => <ReportCard key={r.id} r={r} onOpenSession={openSession} />)}
        </section>
      )}
      {rest.length > 0 && (
        <section aria-label="Reports" className="flex flex-col gap-2">
          <h2 className="text-xs flex items-center gap-2" style={{ color: T.text3, margin: 0, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            {waiting.length ? 'Earlier' : 'Reports'} <span style={{ fontWeight: 400 }}>{rest.length}</span>
            {!waiting.length && <span className="inline-flex items-center gap-1" style={{ color: T.green, fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}><Check size={12} /> nothing is waiting on you</span>}
          </h2>
          {rest.map((r) => <ReportCard key={r.id} r={r} onOpenSession={openSession} />)}
        </section>
      )}
    </Page>
  )
}
