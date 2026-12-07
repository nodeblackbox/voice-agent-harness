import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, Ban, Check, ClipboardList, Code, Coins, Copy, Ellipsis, Eye, FileCode, FolderGit2, FolderOpen, FolderPlus, FolderTree, History, ListChecks, Octagon, Pencil, Play, Plus, RotateCcw, Send,
  ShieldAlert, Square, Trash2, Undo2, Wrench, X, Zap, type LucideIcon
} from 'lucide-react'
import { DEFAULT_CC_EFFORT, modelLabel, type CcAnswer, type CcEffort, type CcEvent, type CcMode, type CcPending, type CcQuestion, type CcSession } from '@shared/claude'
import { DEFAULT_HANDOFF, type ClaudeSettings } from '@shared/types'
import { T, alpha, TERM } from '../theme'
import { keyedProviders, useStore } from '../state/store'
import { statusColor, statusLabel, waitingOnUser } from '../state/claude'
import { Btn, Card, Dot, Empty, Page, SectionTitle, Select, Tag, TextInput, Toggle } from '../components/primitives'
import { AccountBadge, costNote, useClaudeAccount } from './claude/Account'
import { UsageCard } from './claude/Usage'
import { Activity as ActivityFeed } from './claude/Activity'
import { Browse } from './claude/Browse'
import { ClaudeMark, CLAUDE_ORANGE } from './claude/ClaudeMark'
import { FileMenuProvider } from './claude/FileMenu'
import { Files, RestartNotice, useWorkspaceFiles } from './claude/Files'
import { Inspector } from './claude/Inspector'
import { ContextBar, ContextMeter } from './claude/Context'
import { Markdown } from './claude/Markdown'
import { MODES, ModeBadge, ModeChooser, ModeMenu, modeOf } from './claude/Mode'
import { EffortChooser, ModelChooser, ModelMenu, useCcDefaults } from './claude/Model'
import { useDraft } from '../state/inputDrafts'
import { Preview } from './claude/Preview'
import { ago, isHtml, localUrls, touchedFiles, turnStart } from './claude/feed'

const EMPTY: CcEvent[] = []
/** The mode sessions without one of their own use (older saved sessions). */
const useDefaultMode = (): CcMode => useStore((s) => s.settings?.claude?.defaultMode) ?? 'auto'
const isBusy = (s: CcSession) => s.status === 'running' || s.status === 'needs_input' || s.status === 'needs_permission'

function useAnswer(id: string) {
  const pushToast = useStore((s) => s.pushToast)
  return async (answer: CcAnswer) => {
    const r = await window.api.claude.answer(id, answer)
    if (!r.ok) pushToast('error', r.error)
  }
}

/** Run a session action and toast its error, if any. */
function useCheck() {
  const pushToast = useStore((s) => s.pushToast)
  return async (p: Promise<{ ok: boolean; error?: string }>) => {
    const r = await p
    if (!r.ok) pushToast('error', r.error ?? 'Failed')
    return r.ok
  }
}

/** One question's options. `picked`: the chosen option numbers (1-based). */
function QuestionOptions({ q, picked, onPick }: { q: CcQuestion; picked: number[]; onPick: (n: number) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        {q.header && <Tag>{q.header}</Tag>}
        <span className="text-sm" style={{ color: T.text }}>{q.question}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {q.options.map((o, i) => {
          const n = i + 1
          const on = picked.includes(n)
          return (
            <button
              key={o.label}
              type="button"
              aria-pressed={on}
              onClick={() => onPick(n)}
              className="text-left rounded-lg px-3 py-2 text-sm"
              style={{ background: on ? T.cyanTint : T.bg, border: `1px solid ${on ? T.cyanBorder : T.border}`, color: T.text, cursor: 'pointer' }}
            >
              <span style={{ color: T.amber, fontFamily: T.mono }}>{n}</span> {o.label}
              {o.description && <span style={{ color: T.text3 }}> — {o.description}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * The questions of one AskUserQuestion. A single plain question answers on the tap; a multi-select one,
 * or several questions, collect the picks and send them together with one Confirm (the session needs
 * every answer at once).
 */
function Questions({ id, qs }: { id: string; qs: CcQuestion[] }) {
  const answer = useAnswer(id)
  const [picked, setPicked] = useState<number[][]>(() => qs.map(() => []))
  const [text, setText] = useState('')
  const single = qs.length === 1
  const needsConfirm = !single || !!qs[0]?.multiSelect
  const pick = (qi: number, n: number) => {
    const q = qs[qi]!
    const cur = picked[qi] ?? []
    if (single && !q.multiSelect) return void answer({ kind: 'choice', choices: [n] })
    // several questions take one option each (that is what the session can be told)
    const nextFor = single && q.multiSelect ? (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]) : [n]
    setPicked(picked.map((p, i) => (i === qi ? nextFor : p)))
  }
  const left = picked.filter((p) => !p.length).length
  const confirm = () => void answer({ kind: 'choice', choices: single ? picked[0]! : picked.map((p) => p[0]!) })
  return (
    <div className="flex flex-col gap-4">
      {qs.map((q, i) => <QuestionOptions key={q.question} q={q} picked={picked[i] ?? []} onPick={(n) => pick(i, n)} />)}
      {needsConfirm && (
        <div className="flex items-center gap-2">
          <Btn small primary icon={Check} disabled={left > 0} onClick={confirm}>{single ? 'Confirm choice' : 'Confirm choices'}</Btn>
          {!single && left > 0 && <span className="text-xs" style={{ color: T.text3 }}>{left} more to pick</span>}
        </div>
      )}
      {single && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer({ kind: 'text', text: text.trim() }) }}>
          <TextInput value={text} onChange={setText} placeholder="Or type something else…" />
          <Btn small type="submit" icon={Send} disabled={!text.trim()}>Send</Btn>
        </form>
      )}
    </div>
  )
}

const BUILD_MODES: CcMode[] = ['ask', 'auto', 'bypass']

/** A finished plan: read it, approve it into a building mode, or send it back with changes. */
function PlanReview({ session, plan }: { session: CcSession; plan: Extract<CcPending, { kind: 'plan' }> }) {
  const answer = useAnswer(session.id)
  const fallback = useDefaultMode()
  const [then, setThen] = useState<CcMode>(fallback === 'plan' ? 'auto' : fallback)
  const [changes, setChanges] = useState('')
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg px-4 py-3 overflow-y-auto text-sm" style={{ maxHeight: 300, background: T.bg, border: `1px solid ${T.border}` }}>
        <Markdown text={plan.plan || plan.summary} />
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <Btn small primary icon={Check} onClick={() => void answer({ kind: 'allow', mode: then })}>Approve and build</Btn>
        <span className="text-xs" style={{ color: T.text3 }}>in</span>
        <div role="radiogroup" aria-label="Build in mode" className="inline-flex gap-0.5 rounded-lg p-0.5" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
          {BUILD_MODES.map((k) => {
            const x = MODES[k]
            const on = k === then
            return (
              <button key={k} type="button" role="radio" aria-checked={on} title={x.blurb} onClick={() => setThen(k)} className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs" style={{ cursor: 'pointer', color: on ? x.color : T.text3, background: on ? `${alpha(x.color, 9)}` : 'transparent' }}>
                <x.icon size={11} /> {x.label}
              </button>
            )
          })}
        </div>
      </div>
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (changes.trim()) void answer({ kind: 'deny', reason: changes.trim() }) }}>
        <TextInput value={changes} onChange={setChanges} placeholder="Or say what to change, and it re-plans…" />
        <Btn small type="submit" icon={Undo2} disabled={!changes.trim()}>Send back</Btn>
      </form>
    </div>
  )
}

function PendingCard({ session, pending }: { session: CcSession; pending: CcPending }) {
  const answer = useAnswer(session.id)
  const plan = pending.kind === 'plan'
  const accent = plan ? T.cyan : T.amber
  const shell = pending.toolName === 'PowerShell' || pending.toolName === 'Bash'
  const reason = pending.kind === 'permission' ? pending.reason : undefined
  // "yes, and stop asking": Auto stops plain shell questions; what the fence asks about needs Bypass
  const next: CcMode = reason ? 'bypass' : 'auto'
  return (
    <Card pad={14} style={{ background: plan ? alpha(T.cyan, 6) : T.amberTint, border: `1px solid ${accent}` }}>
      <div className="flex items-center gap-2 mb-2">
        {plan ? <ClipboardList size={14} style={{ color: accent }} /> : <Dot color={accent} pulse />}
        <span className="text-sm font-medium" style={{ color: accent }}>
          {pending.kind === 'question' ? 'Needs your answer' : plan ? `Plan ready: ${pending.summary}` : 'Needs your approval'}
        </span>
        <span className="text-xs" style={{ color: T.text3, flexShrink: 0 }}>say it, or tap</span>
      </div>
      {pending.kind === 'question' ? (
        <Questions key={pending.questions.map((q) => q.question).join('\n')} id={session.id} qs={pending.questions} />
      ) : pending.kind === 'plan' ? (
        <PlanReview session={session} plan={pending} />
      ) : (
        <div className="flex flex-col gap-3">
          {reason && (
            <div className="inline-flex items-center gap-1.5 text-xs" style={{ color: T.amber }}>
              <ShieldAlert size={12} style={{ flexShrink: 0 }} /> <span className="break-all">{reason[0]!.toUpperCase() + reason.slice(1)}</span>
            </div>
          )}
          <div className="va-term rounded-lg px-3 py-2 text-xs break-all" style={{ border: `1px solid ${T.border}`, color: TERM.bright }}>
            {shell && <span style={{ color: T.green }}>{pending.toolName === 'PowerShell' ? 'PS> ' : '$ '}</span>}
            {pending.summary.replace(/^Run:\s*/, '')}
          </div>
          <div className="flex gap-1.5 flex-wrap">
            <Btn small primary icon={Check} onClick={() => void answer({ kind: 'allow' })}>Approve</Btn>
            <Btn small icon={MODES[next].icon} onClick={() => void answer({ kind: 'allow', mode: next })}>
              {reason ? 'Approve, and Bypass from now on' : 'Approve, and stop asking (Auto)'}
            </Btn>
            <Btn small danger icon={Ban} onClick={() => void answer({ kind: 'deny' })}>Deny</Btn>
          </div>
        </div>
      )}
    </Card>
  )
}

function StatusPill({ status }: { status: CcSession['status'] }) {
  const c = statusColor(status, T)
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs" style={{ background: `${alpha(c, 9)}`, color: c, border: `1px solid ${alpha(c, 25)}`, flexShrink: 0 }}>
      <Dot color={c} size={6} pulse={status === 'running' || status === 'needs_input' || status === 'needs_permission'} />
      {statusLabel(status)}
    </span>
  )
}

function SessionMenu({ session, onClose }: { session: CcSession; onClose: () => void }) {
  const pushToast = useStore((s) => s.pushToast)
  const check = useCheck()
  const [confirm, setConfirm] = useState<'reset' | 'remove' | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose() }
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', h)
    document.addEventListener('keydown', k)
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k) }
  }, [onClose])
  const run = (p: Promise<{ ok: boolean; error?: string }>) => { void check(p); onClose() }
  const item = (Icon: LucideIcon, title: string, sub: string, onClick: () => void, color: string = T.text) => (
    <button type="button" onClick={onClick} className="va-tree-row w-full flex items-start gap-2.5 px-3 py-2 text-left" style={{ cursor: 'pointer', background: 'transparent' }}>
      <Icon size={14} style={{ color, marginTop: 2, flexShrink: 0 }} />
      <span className="flex flex-col min-w-0">
        <span className="text-sm" style={{ color }}>{title}</span>
        <span className="text-xs truncate" style={{ color: T.text3 }}>{sub}</span>
      </span>
    </button>
  )
  return (
    <div ref={ref} className="absolute rounded-xl shadow-2xl overflow-hidden va-fade py-1" style={{ top: 'calc(100% + 6px)', right: 0, width: 280, background: T.raised, border: `1px solid ${T.border}`, zIndex: 40 }}>
      {item(FolderOpen, 'Open folder', 'In File Explorer', () => run(window.api.claude.open(session.id, '', 'default')))}
      {item(Code, 'Open in VS Code', 'Look at or edit the files yourself', () => run(window.api.claude.open(session.id, '', 'code')))}
      {item(Copy, 'Copy folder path', session.workspace, () => { void navigator.clipboard?.writeText(session.workspace); pushToast('info', 'Path copied'); onClose() })}
      {typeof window.api.claude.addFolder === 'function' && item(FolderPlus, 'Also work in another folder…', 'Edits there without asking; deletes still ask', () => {
        onClose()
        void window.api.claude.pickFolder().then((p) => { if (p) void check(window.api.claude.addFolder(session.id, p)) })
      })}
      <div style={{ height: 1, background: T.border, margin: '4px 0' }} />
      {confirm === 'reset'
        ? item(RotateCcw, 'Click again to start fresh', 'Forgets the conversation. Files stay.', () => run(window.api.claude.reset(session.id)), T.amber)
        : item(RotateCcw, 'Fresh start', 'New conversation, same folder', () => setConfirm('reset'))}
      {confirm === 'remove' ? (
        <>
          {item(Trash2, 'Remove, keep the folder', 'Off the list; files stay on disk', () => run(window.api.claude.remove(session.id)), T.red)}
          {!session.external && item(Trash2, 'Remove and delete the folder', `Deletes ${session.workspace.split(/[\\/]/).pop()} and its files for good`, () => run(window.api.claude.remove(session.id, true)), T.red)}
        </>
      ) : (
        item(Trash2, 'Remove session', session.external ? 'Take it off the list (your project folder is never deleted)' : 'Take it off the list, optionally deleting its folder', () => setConfirm('remove'), T.red)
      )}
    </div>
  )
}

function Header({ session, touched, toolCalls }: { session: CcSession; touched: number; toolCalls: number }) {
  const check = useCheck()
  const fallback = useDefaultMode()
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(session.name)
  const rename = () => {
    setEditing(false)
    if (name.trim() && name.trim() !== session.name) void check(window.api.claude.rename(session.id, name.trim()))
    else setName(session.name)
  }
  return (
    <div className="flex items-center gap-3 px-5 py-3.5" style={{ borderBottom: `1px solid ${T.border}`, background: `linear-gradient(180deg, ${alpha(T.claude, 7)}, transparent)` }}>
      <div className="flex items-center justify-center rounded-xl" style={{ width: 40, height: 40, background: alpha(T.claude, 10), border: `1px solid ${alpha(T.claude, 25)}`, flexShrink: 0 }}>
        <ClaudeMark size={24} working={session.status === 'running'} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          {editing ? (
            <input
              autoFocus
              aria-label="Session name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={rename}
              onKeyDown={(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') { setName(session.name); setEditing(false) } }}
              className="text-base font-semibold rounded px-1"
              style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}`, minWidth: 0 }}
            />
          ) : (
            <button type="button" onClick={() => { setName(session.name); setEditing(true) }} title="Rename" className="group inline-flex items-center gap-1.5 min-w-0" style={{ cursor: 'text', background: 'transparent' }}>
              <span className="text-base font-semibold truncate" style={{ color: T.text }}>{session.name}</span>
              <Pencil size={11} className="opacity-0 group-hover:opacity-100" style={{ color: T.text3, flexShrink: 0 }} />
            </button>
          )}
          <StatusPill status={session.status} />
          {session.external && (
            <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs" title="It works in this real project folder (fenced to it: going outside, deleting and pushing ask unless it is in Bypass mode)" style={{ background: alpha(T.steel, 10), color: T.steel, border: `1px solid ${alpha(T.steel, 30)}`, flexShrink: 0 }}>
              <FolderGit2 size={11} /> your project
            </span>
          )}
        </div>
        <button type="button" onClick={() => void check(window.api.claude.open(session.id, '', 'default'))} className="text-xs truncate block max-w-full text-left" style={{ color: T.text3, fontFamily: T.mono, cursor: 'pointer', background: 'transparent' }} title="Open folder">
          {session.workspace}
        </button>
        {!!session.folders?.length && (
          <div className="flex flex-wrap gap-1 mt-1">
            {session.folders.map((f) => (
              <span key={f} title={`Also works in ${f}: edits without asking, deletes ask`} className="inline-flex items-center gap-1 rounded-full pl-2 pr-1 text-xs max-w-full" style={{ height: 20, background: alpha(T.steel, 10), color: T.steel, border: `1px solid ${alpha(T.steel, 28)}`, fontFamily: T.mono }}>
                <FolderPlus size={10} style={{ flexShrink: 0 }} />
                <span className="truncate" style={{ maxWidth: 200 }}>{f.split(/[\\/]/).filter(Boolean).pop() ?? f}</span>
                <button type="button" aria-label={`Stop working in ${f}`} onClick={() => void check(window.api.claude.removeFolder(session.id, f))} className="inline-flex items-center justify-center rounded-full" style={{ width: 14, height: 14, cursor: 'pointer', background: 'transparent', color: T.text3 }}>
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="hidden xl:flex items-center gap-3 text-xs" style={{ color: T.text3, fontFamily: T.mono }}>
        <span title={costNote(session)} className="inline-flex items-center gap-1"><Coins size={11} />${session.costUsd.toFixed(3)}</span>
        <span title="Files changed" className="inline-flex items-center gap-1"><FileCode size={11} />{touched}</span>
        <span title="Tool calls" className="inline-flex items-center gap-1"><Wrench size={11} />{toolCalls}</span>
      </div>
      <ContextMeter session={session} />
      <ModelMenu session={session} />
      <ModeMenu session={session} fallback={fallback} />
      <Btn small danger icon={Octagon} disabled={!isBusy(session)} onClick={() => void check(window.api.claude.interrupt(session.id, false))}>Interrupt</Btn>
      <Btn small icon={Square} disabled={session.status === 'stopped'} onClick={() => void check(window.api.claude.stop(session.id))}>Stop</Btn>
      <div className="relative">
        <button type="button" aria-label="More session actions" onClick={() => setMenu(!menu)} className="inline-flex items-center justify-center rounded-lg" style={{ width: 28, height: 26, background: menu ? T.raised : T.surface, border: `1px solid ${T.border}`, color: T.text2, cursor: 'pointer' }}>
          <Ellipsis size={14} />
        </button>
        {menu && <SessionMenu session={session} onClose={() => setMenu(false)} />}
      </div>
    </div>
  )
}

function Composer({ session, insert }: { session: CcSession; insert?: { text: string; n: number } | null }) {
  const check = useCheck()
  const { text, setText, sent, onUndoKey } = useDraft(`claude:${session.id}`)
  const box = useRef<HTMLTextAreaElement>(null)
  // "Mention in message" from a file's right-click menu: add the path to the draft and put the cursor after it
  useEffect(() => {
    if (!insert) return
    setText((t) => (t && !/\s$/.test(t) ? `${t} ` : t) + insert.text + ' ')
    requestAnimationFrame(() => {
      const el = box.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }, [insert])
  const busy = isBusy(session)
  const send = (now: boolean) => {
    const t = text.trim()
    if (!t) return
    sent(t)
    void check(window.api.claude.send(session.id, t, now))
  }
  return (
    <div className="px-4 pb-4 pt-2 flex flex-col gap-2" style={{ borderTop: `1px solid ${T.border}` }}>
      {session.queued.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionTitle>Queued ({session.queued.length}) · runs in order when the current task finishes</SectionTitle>
          {session.queued.map((q, i) => (
            <div key={`${i}-${q}`} className="flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm va-fade" style={{ background: T.surface, border: `1px dashed ${T.border}`, color: T.text2 }}>
              <span className="inline-flex items-center justify-center rounded-full text-xs" style={{ width: 18, height: 18, background: T.raised, color: T.text3, fontFamily: T.mono, flexShrink: 0 }}>{i + 1}</span>
              <span className="flex-1 truncate">{q}</span>
              <button type="button" aria-label="Remove queued prompt" onClick={() => void check(window.api.claude.dequeue(session.id, i))} style={{ color: T.text3, cursor: 'pointer' }}><X size={14} /></button>
            </div>
          ))}
        </div>
      )}
      <form className="flex gap-2 items-end rounded-xl p-2" style={{ background: T.surface, border: `1px solid ${busy ? alpha(T.claude, 35) : T.border}` }} onSubmit={(e) => { e.preventDefault(); send(false) }}>
        <textarea
          ref={box}
          aria-label="Message to this session"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (onUndoKey(e)) return; if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(false) } }}
          rows={2}
          placeholder={busy ? 'Add to the queue, or switch it to something else…' : 'Tell this session what to do…'}
          className="flex-1 p-1.5 text-sm resize-none"
          style={{ background: 'transparent', color: T.text, border: 'none' }}
        />
        <div className="flex gap-1.5 items-end">
          {busy && <Btn small icon={Zap} disabled={!text.trim()} onClick={() => send(true)}>Send now</Btn>}
          <Btn small primary type="submit" icon={Send} disabled={!text.trim()}>{busy ? 'Queue' : 'Send'}</Btn>
        </div>
      </form>
    </div>
  )
}

type Tab = 'activity' | 'files' | 'preview'

function Detail({ session }: { session: CcSession }) {
  const events = useStore((s) => s.claudeOutput[session.id]) ?? EMPTY
  const [tab, setTab] = useState<Tab>('activity')
  const [file, setFile] = useState<string | null>(null)
  const [page, setPage] = useState<string | null>(null)
  const touched = useMemo(() => touchedFiles(events, session.workspace), [events, session.workspace])
  const toolCalls = useMemo(() => events.filter((e) => e.kind === 'tool').length, [events])
  // bumps whenever a tool finishes or a turn ends: the file tree and the preview refresh on it
  const pulse = useMemo(() => events.filter((e) => e.kind === 'tool_result' || e.kind === 'result').length, [events])
  const { files, refresh, unavailable } = useWorkspaceFiles(session.id, pulse)
  const openFile = (rel: string) => { setFile(rel); setTab('files') }
  const [insert, setInsert] = useState<{ text: string; n: number } | null>(null)
  const mention = useCallback((rel: string) => setInsert((p) => ({ text: `\`${rel}\``, n: (p?.n ?? 0) + 1 })), [])
  const preview = useCallback((rel: string) => { setPage(rel); setTab('preview') }, [])
  const fileCount = (files ?? []).filter((f) => !f.dir).length
  const hasPage = (files ?? []).some((f) => !f.dir && isHtml(f.path))
  const detected = useMemo(() => localUrls(events), [events])
  const tabs: Array<{ id: Tab; label: string; icon: LucideIcon; badge?: string }> = [
    { id: 'activity', label: 'Activity', icon: Activity, badge: toolCalls ? String(toolCalls) : undefined },
    { id: 'files', label: 'Files', icon: FolderTree, badge: unavailable ? '!' : files ? String(fileCount) : undefined },
    { id: 'preview', label: 'Preview', icon: Eye, badge: hasPage || detected.length ? 'live' : undefined }
  ]
  return (
    <FileMenuProvider id={session.id} workspace={session.workspace} onPreview={preview} onMention={mention}>
    <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
      <Header session={session} touched={touched.length} toolCalls={toolCalls} />
      {session.pending && <div className="px-5 pt-3"><PendingCard session={session} pending={session.pending} /></div>}
      <div className="flex items-center gap-1 px-4" style={{ borderBottom: `1px solid ${T.border}` }} role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className="inline-flex items-center gap-1.5 px-3 py-2.5 text-sm"
            style={{ color: tab === t.id ? T.text : T.text3, borderBottom: `2px solid ${tab === t.id ? CLAUDE_ORANGE : 'transparent'}`, marginBottom: -1, cursor: 'pointer', background: 'transparent' }}
          >
            <t.icon size={14} />
            {t.label}
            {t.badge && <span className="text-xs rounded-full px-1.5" style={{ background: t.badge === 'live' ? alpha(T.green, 12) : T.raised, color: t.badge === 'live' ? T.green : T.text3 }}>{t.badge}</span>}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 flex">
        {tab === 'activity' && (
          <>
            <div className="flex-1 min-w-0 flex flex-col">
              <ActivityFeed events={events} running={isBusy(session)} waiting={!!session.pending} since={turnStart(events)} workspace={session.workspace} onOpenFile={openFile} />
            </div>
            <Inspector session={session} events={events} touched={touched} onOpenFile={openFile} />
          </>
        )}
        {tab === 'files' && (
          <Files
            id={session.id}
            workspace={session.workspace}
            files={files}
            refresh={() => void refresh()}
            unavailable={unavailable}
            touched={touched}
            selected={file}
            onSelect={setFile}
            onPreview={preview}
          />
        )}
        {tab === 'preview' && (unavailable ? <RestartNotice what="the live preview" /> : <Preview id={session.id} files={files} page={page} onPage={setPage} pulse={pulse} detected={detected} />)}
      </div>
      <Composer session={session} insert={insert} />
    </div>
    </FileMenuProvider>
  )
}

function SessionCard({ s, active, picked, onClick }: { s: CcSession; active: boolean; picked?: boolean; onClick: () => void }) {
  const fallback = useDefaultMode()
  const working = s.status === 'running'
  const c = statusColor(s.status, T)
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left rounded-xl p-3 flex flex-col gap-1.5 va-fade"
      style={{
        cursor: 'pointer',
        background: active ? T.raised : T.surface,
        border: `1px solid ${picked ? T.red : s.pending ? T.amber : active ? alpha(T.claude, 45) : T.border}`,
        opacity: picked === false ? 0.75 : 1,
        boxShadow: active ? `0 0 0 3px ${alpha(T.claude, 8)}` : undefined
      }}
    >
      <div className="flex items-center gap-2">
        {picked !== undefined && (
          <span className="inline-flex items-center justify-center rounded" style={{ width: 15, height: 15, border: `1px solid ${picked ? T.red : T.text3}`, background: picked ? T.red : 'transparent', flexShrink: 0 }}>
            {picked && <Check size={11} style={{ color: T.bg }} />}
          </span>
        )}
        <ClaudeMark size={16} working={working} color={s.status === 'stopped' ? T.text3 : undefined} />
        <span className="text-sm font-medium truncate flex-1" style={{ color: T.text }}>{s.name}</span>
        {s.external && <FolderGit2 size={12} style={{ color: T.steel, flexShrink: 0 }} aria-label="your project" />}
        <span className="text-xs inline-flex items-center gap-1" style={{ color: c, flexShrink: 0 }}>
          <Dot color={c} size={6} pulse={working || !!s.pending} />
          {statusLabel(s.status)}
        </span>
      </div>
      <div className="text-xs" style={{ color: s.pending ? T.amber : T.text3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.45 }}>
        {s.pending ? (s.pending.kind === 'question' ? 'Asking: ' : s.pending.kind === 'plan' ? 'Plan ready: ' : '') + s.pending.summary : s.lastSummary || (s.status === 'idle' ? 'Ready for a task' : statusLabel(s.status))}
      </div>
      <div className="flex items-center gap-1.5 text-xs whitespace-nowrap" style={{ color: T.text3, fontFamily: T.mono, fontSize: 10.5 }}>
        <span className="flex-1 min-w-0 truncate" title={costNote(s)}>${s.costUsd.toFixed(2)} · {s.turns} turns · {ago(s.updatedAt)}</span>
        {s.running && <span title={`${modelLabel(s.running.model)}, ${s.running.effort} effort`} style={{ color: T.violet, flexShrink: 0 }}>{modelLabel(s.running.model)}</span>}
        <ModeBadge mode={modeOf(s, fallback)} />
        {s.queued.length > 0 && <span className="rounded-full px-1.5" style={{ background: T.bg, color: T.text2, flexShrink: 0 }}>+{s.queued.length}</span>}
      </div>
      <ContextBar session={s} />
    </button>
  )
}

type Folders = Array<{ name: string; path: string; mtime: number; inUse: boolean }>

function NewSession({ onDone, root }: { onDone: () => void; root: string }) {
  const pushToast = useStore((s) => s.pushToast)
  const selectClaude = useStore((s) => s.selectClaude)
  const [name, setName] = useState('')
  const { text: task, setText: setTask, sent: taskSent } = useDraft('claude:new-session-task')
  // '' = a new sandbox folder; a folder name under the root; or a full path chosen with Browse
  const [folder, setFolder] = useState('')
  const [folders, setFolders] = useState<Folders>([])
  const [mode, setMode] = useState<CcMode>(useDefaultMode())
  const defaults = useCcDefaults()
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState<CcEffort | ''>('')
  useEffect(() => {
    if (typeof window.api.claude.folders !== 'function') return
    void window.api.claude.folders().then(setFolders, () => setFolders([]))
  }, [])
  const outside = /^[a-z]:[\\/]|^[\\/]/i.test(folder) && !folder.toLowerCase().startsWith(root.toLowerCase())
  const browse = async () => {
    const p = await window.api.claude.pickFolder()
    if (p) setFolder(p)
  }
  const go = async () => {
    const r = await window.api.claude.start(name.trim(), task.trim() || undefined, folder || undefined, mode, model || undefined, effort || undefined)
    if (!r.ok) return pushToast('error', r.error)
    taskSent(task)
    selectClaude(r.session.id)
    onDone()
  }
  const chip = (on: boolean) => ({ cursor: 'pointer', background: on ? alpha(T.claude, 15) : T.bg, color: on ? T.claudeText : T.text3, border: `1px solid ${on ? alpha(T.claude, 40) : T.border}` })
  return (
    <Card pad={12} className="flex flex-col gap-2" style={{ border: `1px solid ${alpha(T.claude, 40)}` }}>
      <TextInput value={name} onChange={setName} placeholder="Session name, e.g. landing page" autoFocus />
      <textarea value={task} onChange={(e) => setTask(e.target.value)} rows={3} placeholder="First task (optional)" className="w-full rounded-lg p-2 text-sm resize-none" style={{ background: T.bg, color: T.text, border: `1px solid ${T.border}` }} />
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Works in</SectionTitle>
        <div className="flex gap-1.5 flex-wrap">
          <button type="button" onClick={() => setFolder('')} className="text-xs rounded-full px-2.5 py-0.5" style={chip(!folder)}>New folder</button>
          {folders.slice(0, 6).map((f) => (
            <button key={f.path} type="button" onClick={() => setFolder(f.name)} title={f.inUse ? 'Another session works here too' : f.path} className="text-xs rounded-full px-2.5 py-0.5" style={chip(folder === f.name)}>
              {f.name}
              {f.inUse && <span style={{ display: 'inline-block', width: 5, height: 5, borderRadius: 5, background: T.violet, marginLeft: 5, verticalAlign: 'middle' }} />}
            </button>
          ))}
          {typeof window.api.claude.pickFolder === 'function' && (
            <button type="button" onClick={() => void browse()} className="text-xs rounded-full px-2.5 py-0.5 inline-flex items-center gap-1" style={chip(outside)}>
              <FolderOpen size={11} /> Browse…
            </button>
          )}
        </div>
        {folder && (
          <div className="text-xs truncate" style={{ color: T.text3, fontFamily: T.mono }} title={folder}>
            {/^[a-z]:[\\/]|^[\\/]/i.test(folder) ? folder : `${root}\\${folder}`}
          </div>
        )}
        {outside && (
          <div className="text-xs rounded-lg px-2 py-1.5" style={{ background: T.amberTint, color: T.amber, lineHeight: 1.5 }}>
            Your real files: it can edit inside this folder. {mode === 'bypass' ? 'In Bypass it can also delete, push and reach outside it without asking.' : 'Deleting, pushing and other folders ask you first.'}
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Mode</SectionTitle>
        <ModeChooser value={mode} onChange={setMode} label="Mode for this session" />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Model</SectionTitle>
        <ModelChooser value={model} onChange={setModel} inherit="Default" inheritNote={`Uses the default from Settings: ${defaults.model ? modelLabel(defaults.model) : "Claude Code's own"}.`} label="Model for this session" />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Thinking effort</SectionTitle>
        <EffortChooser value={effort} onChange={setEffort} inherit="Default" inheritNote={`Uses the default from Settings: ${defaults.effort}.`} label="Effort for this session" />
      </div>
      <div className="flex gap-1.5 justify-end">
        <Btn small onClick={onDone} icon={X}>Cancel</Btn>
        <Btn small primary icon={Play} disabled={!name.trim()} onClick={() => void go()}>Start</Btn>
      </div>
    </Card>
  )
}

function ClaudeSettingsCard({ s }: { s: ClaudeSettings }) {
  const updateSettings = useStore((st) => st.updateSettings)
  const models = useStore((st) => st.models)
  const keys = useStore((st) => st.keys)
  const keyed = useMemo(() => keyedProviders(keys), [keys])
  const set = (patch: Partial<ClaudeSettings>) => void updateSettings({ claude: { ...s, ...patch } })
  const h = { ...DEFAULT_HANDOFF, ...(s.handoff ?? {}) }
  const setH = (patch: Partial<typeof h>) => set({ handoff: { ...h, ...patch } })
  return (
    <Card pad={14} className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm" style={{ color: T.text }}>Voice control of Claude Code</div>
          <div className="text-xs" style={{ color: T.text3 }}>Lets the voice agent start, steer, interrupt and answer sessions.</div>
        </div>
        <Toggle on={s.enabled} onChange={(v) => set({ enabled: v })} />
      </div>
      <div className="flex flex-col gap-1">
        <SectionTitle>Workspace folder (sessions can only touch their own sub-folder of this)</SectionTitle>
        <TextInput value={s.workspaceRoot} onChange={(v) => set({ workspaceRoot: v })} />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Default mode for new sessions (switch any session from its header)</SectionTitle>
        <ModeChooser value={s.defaultMode ?? 'auto'} onChange={(v) => set({ defaultMode: v })} label="Default mode" />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Default model for new sessions (switch any session from its header)</SectionTitle>
        <ModelChooser value={s.model ?? ''} onChange={(v) => set({ model: v })} inherit="Claude Code's" inheritNote="Whatever Claude Code picks by itself (usually Sonnet)." label="Default model" />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>Default thinking effort</SectionTitle>
        <EffortChooser value={s.effort ?? DEFAULT_CC_EFFORT} onChange={(v) => set({ effort: v || DEFAULT_CC_EFFORT })} label="Default effort" />
      </div>
      <div className="flex flex-col gap-1.5">
        <SectionTitle>While planning (Plan mode): model and effort</SectionTitle>
        <ModelChooser value={s.planModel ?? ''} onChange={(v) => set({ planModel: v })} inherit="Same" inheritNote="Plans on the session's normal model." label="Plan mode model" />
        <EffortChooser value={s.planEffort ?? ''} onChange={(v) => set({ planEffort: v || undefined })} inherit="Same" inheritNote="Plans with the session's normal effort." label="Plan mode effort" />
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-sm" style={{ color: T.text }}>Write a full brief from the conversation</div>
            <div className="text-xs" style={{ color: T.text3, lineHeight: 1.45 }}>
              Before a task goes to a session, a model rewrites it with your own words, the context, constraints and what done looks like. Adds a few seconds in the background; the voice reply is not held up.
            </div>
          </div>
          <Toggle on={h.enabled} onChange={(v) => setH({ enabled: v })} />
        </div>
        {h.enabled && (
          <>
            <div className="flex flex-col gap-1">
              <SectionTitle>Written by</SectionTitle>
              <Select
                value={h.model}
                onChange={(v) => setH({ model: v })}
                options={[{ id: '', label: 'Same as the voice model' }, ...models.map((m) => {
                  const locked = keyed !== null && !keyed.has(m.provider)
                  return { id: m.id, label: `${m.label} · ${m.providerLabel}${locked ? ' · no key' : ''}`, disabled: locked }
                })]}
              />
            </div>
            <div className="flex flex-col gap-1">
              <SectionTitle>Reads the last</SectionTitle>
              <span className="inline-flex items-center gap-2">
                <input type="range" aria-label="Messages the brief writer reads" min={2} max={40} step={1} value={h.turns} onChange={(e) => setH({ turns: Number(e.target.value) })} style={{ flex: 1 }} />
                <span className="text-xs" style={{ color: T.text, fontFamily: T.mono, whiteSpace: 'nowrap' }}>{h.turns} messages</span>
              </span>
            </div>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <div className="text-sm" style={{ color: T.text }}>Open sessions at once</div>
          <div className="text-xs" style={{ color: T.text3 }}>Counts the ones that are idle, working or waiting on you; stopped ones stay in the list and don't count. Each open session is a running Claude Code process.</div>
        </div>
        <span className="inline-flex items-center gap-2 shrink-0">
          <input type="range" aria-label="Open sessions at once" min={1} max={24} step={1} value={s.maxSessions} onChange={(e) => set({ maxSessions: Number(e.target.value) })} style={{ width: 140 }} />
          <span className="text-sm" style={{ color: T.text, fontFamily: T.mono, width: 22, textAlign: 'right' }}>{s.maxSessions}</span>
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <div className="text-sm" style={{ color: T.text }}>Read plan usage every</div>
          <div className="text-xs" style={{ color: T.text3 }}>How often the Usage card reads your plan limits, and the length of each bar in its chart. The usage service turns away frequent requests, so keep this at 10 minutes or more. Today's token counts are read from this computer and stay live.</div>
        </div>
        <Select
          value={String(s.usageEveryMin ?? 15)}
          onChange={(v) => set({ usageEveryMin: Number(v) })}
          options={[{ id: '10', label: '10 minutes' }, { id: '15', label: '15 minutes' }, { id: '30', label: '30 minutes' }, { id: '60', label: 'Hour' }]}
          width={140}
        />
      </div>
    </Card>
  )
}

const EXAMPLES: Array<[string, string]> = [
  ['“Start a session called landing page and build a one-page site for a bakery.”', 'Creates a sandboxed folder and gets Claude Code working.'],
  ['“Also add a contact form.”', 'Queued behind what it is doing now.'],
  ['“How is landing page going?”', 'A short spoken summary of what just happened.'],
  ['“The second one.” / “Yes, go ahead.”', 'Answers its question or approval when it asks you.'],
  ['“Plan it first.” / “Put landing page in plan mode.”', 'It works out a plan and changes nothing until you say go.'],
  ['“Looks good, go ahead.” / “Change step two to use Postgres.”', 'Approves the plan, or sends it back to re-plan.'],
  ['“Put it on bypass.” / “Yes, and stop asking me.”', 'Switches how much it does without asking you.'],
  ['“Hold on, stop that.”', 'Interrupts it; it keeps its context and can carry on.'],
  ['“What files did it make?”', 'Lists what is in its folder. The Files tab shows them all.'],
  ['“Start landing page over.”', 'Fresh conversation in the same folder.'],
  ['“Shut down landing page.”', 'Stops it; send it anything later to resume.']
]

function HowTo({ root }: { root: string }) {
  return (
    <Card pad={16} className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-sm font-medium" style={{ color: T.text }}>
        <ClaudeMark size={18} /> How it works
      </div>
      <div className="text-xs" style={{ color: T.text2, lineHeight: 1.6 }}>
        Turn on <b style={{ color: T.violet }}>Claude</b> (button next to Voice in chat, or here). Then just talk: the voice agent starts and steers Claude Code sessions for you,
        reads out their questions, and tells you when they finish. Watch each one work in <b style={{ color: T.text }}>Activity</b>, browse its folder in{' '}
        <b style={{ color: T.text }}>Files</b>, and see web pages it builds live in <b style={{ color: T.text }}>Preview</b>. Each session can only touch its own folder inside{' '}
        <code style={{ fontFamily: T.mono, color: T.text }}>{root}</code>.
      </div>
      <div className="flex flex-col gap-2">
        {EXAMPLES.map(([say, does]) => (
          <div key={say} className="flex flex-col">
            <span className="text-sm" style={{ color: T.cyan }}>{say}</span>
            <span className="text-xs" style={{ color: T.text3 }}>{does}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}

export function ClaudeView() {
  const settings = useStore((s) => s.settings)
  const sessions = useStore((s) => s.claudeSessions)
  const selected = useStore((s) => s.claudeSelected)
  const selectClaude = useStore((s) => s.selectClaude)
  const reloadClaude = useStore((s) => s.reloadClaude)
  const [creating, setCreating] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  const [picking, setPicking] = useState<Set<string> | null>(null)
  const who = useClaudeAccount()
  const [deleteFolders, setDeleteFolders] = useState(false)
  const pushToast = useStore((s) => s.pushToast)
  const prune = async () => {
    if (!picking?.size) return
    const results = await Promise.all([...picking].map((id) => window.api.claude.remove(id, deleteFolders && !sessions.find((s) => s.id === id)?.external)))
    const failed = results.filter((x) => !x.ok)
    pushToast(failed.length ? 'warn' : 'info', failed.length ? `${results.length - failed.length} removed; ${(failed[0] as { error: string }).error}` : `Removed ${results.length} session${results.length > 1 ? 's' : ''}${deleteFolders ? ' and their folders' : ''}`)
    setPicking(null)
    setDeleteFolders(false)
  }

  useEffect(() => { void reloadClaude() }, [reloadClaude])
  const waiting = useMemo(() => waitingOnUser(sessions), [sessions])
  const current = sessions.find((s) => s.id === selected) ?? sessions[0]

  if (!settings) return null
  // The window reloads on its own during development, but the main process does not: an app started
  // before this feature existed has no Claude backend yet.
  if (!settings.claude || !window.api.claude) {
    return (
      <Page title="Claude Code" sub="Run several Claude Code sessions in the background and manage them with your voice.">
        <Card pad={16} style={{ background: T.amberTint, border: `1px solid ${T.amber}` }}>
          <div className="text-sm font-medium" style={{ color: T.amber }}>Restart the app to load Claude Code</div>
          <div className="text-xs mt-1" style={{ color: T.text2 }}>
            This window is newer than the running app. Close it and run <code style={{ fontFamily: T.mono }}>pnpm dev</code> again.
          </div>
        </Card>
      </Page>
    )
  }
  if (!settings.claude.enabled) {
    return (
      <Page title="Claude Code" sub="Run several Claude Code sessions in the background and manage them with your voice.">
        <ClaudeSettingsCard s={settings.claude} />
        <HowTo root={settings.claude.workspaceRoot} />
      </Page>
    )
  }

  const running = sessions.filter((s) => s.status === 'running').length
  return (
    <div className="flex flex-1 min-w-0">
      <aside className="flex flex-col gap-2 p-3 overflow-y-auto va-scroll" style={{ width: 280, background: T.rail, borderRight: `1px solid ${T.border}`, flexShrink: 0 }}>
        <div className="flex items-center justify-between px-1 pb-1">
          <span className="inline-flex items-center gap-2 text-sm font-medium" style={{ color: T.text }}>
            <ClaudeMark size={16} working={running > 0} /> Sessions
          </span>
          <span className="flex gap-1">
            {sessions.length > 0 && <Btn small icon={picking ? X : ListChecks} onClick={() => { setPicking(picking ? null : new Set()); setDeleteFolders(false) }}>{picking ? 'Done' : 'Select'}</Btn>}
            {!picking && <Btn small icon={Plus} onClick={() => setCreating(true)}>New</Btn>}
          </span>
        </div>
        <AccountBadge {...who} />
        <UsageCard />
        {sessions.length > 0 && (
          <div className="flex items-center gap-3 px-1 text-xs" style={{ color: T.text3 }}>
            <span>{sessions.length} total</span>
            {running > 0 && <span style={{ color: T.violet }}>{running} working</span>}
            <span className="ml-auto" title={costNote(null, who.account?.billing === 'subscription' ? who.account.plan ?? 'Claude' : undefined)} style={{ fontFamily: T.mono }}>${sessions.reduce((n, s) => n + s.costUsd, 0).toFixed(2)}</span>
          </div>
        )}
        {waiting.length > 0 && (
          <div className="rounded-lg px-3 py-2 text-xs" style={{ background: T.amberTint, color: T.amber, border: `1px solid ${T.amber}` }}>
            {waiting.length} waiting on you
          </div>
        )}
        {creating && <NewSession root={settings.claude.workspaceRoot} onDone={() => setCreating(false)} />}
        {sessions.length === 0 && !creating && <Empty>No sessions yet. Say “start a session called landing page” or tap New.</Empty>}
        {sessions.map((s) => (
          <SessionCard
            key={s.id}
            s={s}
            active={!picking && !browsing && s.id === current?.id}
            picked={picking ? picking.has(s.id) : undefined}
            onClick={() => {
              if (picking) {
                const n = new Set(picking)
                if (n.has(s.id)) n.delete(s.id)
                else n.add(s.id)
                setPicking(n)
              } else {
                setBrowsing(false)
                selectClaude(s.id)
              }
            }}
          />
        ))}
        {picking && (
          <div className="rounded-xl p-3 flex flex-col gap-2 va-fade" style={{ background: T.surface, border: `1px solid ${T.border}` }}>
            <div className="flex gap-1.5">
              <Btn small onClick={() => setPicking(new Set(sessions.filter((x) => x.status === 'stopped' || x.status === 'idle').map((x) => x.id)))}>All not working</Btn>
              <Btn small onClick={() => setPicking(new Set())}>None</Btn>
            </div>
            <label className="flex items-center gap-2 text-xs" style={{ color: deleteFolders ? T.red : T.text2, cursor: 'pointer' }}>
              <input type="checkbox" checked={deleteFolders} onChange={(e) => setDeleteFolders(e.target.checked)} />
              Also delete their sandbox folders
            </label>
            <Btn small danger icon={Trash2} disabled={!picking.size} onClick={() => void prune()}>
              Remove {picking.size || ''} session{picking.size === 1 ? '' : 's'}
            </Btn>
          </div>
        )}
        <button
          type="button"
          onClick={() => setBrowsing(!browsing)}
          className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left mt-1"
          style={{ cursor: 'pointer', background: browsing ? alpha(T.claude, 10) : 'transparent', border: `1px dashed ${browsing ? alpha(T.claude, 50) : T.border}` }}
        >
          <History size={15} style={{ color: T.claude, flexShrink: 0 }} />
          <span className="flex flex-col min-w-0">
            <span className="text-sm" style={{ color: T.text }}>Your other sessions</span>
            <span className="text-xs" style={{ color: T.text3 }}>From the terminal, IDE and other apps</span>
          </span>
        </button>
        <div className="flex-1" />
        <button type="button" className="text-xs flex items-center gap-1 px-1" style={{ color: T.text3, cursor: 'pointer' }} onClick={() => setShowSettings(!showSettings)}>
          {showSettings ? 'Hide settings' : 'Settings'}
        </button>
        {showSettings && <ClaudeSettingsCard s={settings.claude} />}
      </aside>
      {browsing ? (
        <Browse onClose={() => setBrowsing(false)} onAttached={(id) => { selectClaude(id); setBrowsing(false) }} />
      ) : current ? (
        <Detail key={current.id} session={current} />
      ) : (
        <div className="va-scroll flex-1 overflow-y-auto p-6">
          <div className="mx-auto" style={{ maxWidth: 640 }}>
            <HowTo root={settings.claude.workspaceRoot} />
          </div>
        </div>
      )}
    </div>
  )
}
