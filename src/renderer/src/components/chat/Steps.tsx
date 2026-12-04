import { memo, useEffect, useState } from 'react'
import { AlertTriangle, BookOpen, Bot, Brain, Check, ChevronDown, ChevronRight, Clock, ExternalLink, FolderSearch, Globe, Loader2, Minus, Plug, Quote, Workflow, Wrench, type LucideIcon } from 'lucide-react'
import type { ToolActivity, ToolSource } from '@shared/types'
import { T, alpha } from '../../theme'
import { faviconUrl, formatElapsed, hostOf, truncate } from '../../lib/format'
import { Markdown } from '../../views/claude/Markdown'

const ICONS: Record<ToolActivity['kind'], LucideIcon> = {
  search: Globe,
  read: BookOpen,
  memory: Brain,
  mcp: Plug,
  time: Clock,
  claude: Bot,
  diagram: Workflow,
  files: FolderSearch,
  other: Wrench
}

export function useElapsedMs(startedAt: number, endedAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (endedAt !== undefined) return
    const id = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(id)
  }, [endedAt])
  return Math.max(0, (endedAt ?? now) - startedAt)
}

function SourceChip({ source }: { source: ToolSource }) {
  const [broken, setBroken] = useState(false)
  return (
    <button
      onClick={() => void window.api.shell.open(source.url)}
      title={source.snippet ? `${source.title}\n\n${source.snippet}` : source.url}
      className="inline-flex items-center gap-1.5 rounded-full pl-1.5 pr-2.5 py-1 text-xs va-fade"
      style={{ background: T.surface, border: `1px solid ${T.border}`, color: T.text2, cursor: 'pointer', maxWidth: 240 }}
    >
      {broken ? (
        <Globe size={12} style={{ color: T.text3, flexShrink: 0 }} />
      ) : (
        <img src={faviconUrl(source.url)} width={14} height={14} alt="" style={{ borderRadius: 3, flexShrink: 0 }} onError={() => setBroken(true)} />
      )}
      <span className="truncate">{truncate(source.title || hostOf(source.url), 40)}</span>
      <span className="shrink-0" style={{ color: T.text3, fontFamily: T.mono }}>
        {hostOf(source.url)}
      </span>
      <ExternalLink size={10} style={{ color: T.text3, flexShrink: 0 }} />
    </button>
  )
}

/** The model's own short task for a session, as it wrote it in the call. */
function taskOf(tool: ToolActivity): string {
  const i = (tool.input ?? {}) as { prompt?: unknown; task?: unknown }
  return typeof i.prompt === 'string' ? i.prompt : typeof i.task === 'string' ? i.task : ''
}

const OWN_WORDS = "## The user's own words"

/** What a session was handed: the written brief, then the user's own words set apart as a quote. */
function Brief({ session, text }: { session: string; text: string }) {
  const at = text.indexOf(OWN_WORDS)
  const brief = (at >= 0 ? text.slice(0, at) : text).replace(/\n-{3,}\s*$/, '').trim()
  const words = at >= 0 ? text.slice(at + OWN_WORDS.length).split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2)) : []
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs" style={{ color: T.text3 }}>
        Handed to <span style={{ color: T.text2, fontWeight: 500 }}>{session}</span>
      </div>
      <div className="text-xs" style={{ color: T.text2, lineHeight: 1.6 }}>
        <Markdown text={brief} />
      </div>
      {words.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs" style={{ color: T.text3 }}>
            <Quote size={11} /> Your own words, sent with it
          </div>
          {words.map((w, i) => (
            <div key={i} className="text-xs" style={{ color: T.text2, lineHeight: 1.6, paddingLeft: 10, borderLeft: `2px solid ${alpha(T.cyan, 40)}`, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {w}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const HANDS_OVER = new Set(['claude_send', 'claude_start'])
/** Steps quicker than this show no duration. */
const QUICK_MS = 100

/** One thing the assistant did on the way to its reply: what, to what, how it went, how long it took. */
export const StepRow = memo(function StepRow({ tool, first }: { tool: ToolActivity; first: boolean }) {
  const elapsed = useElapsedMs(tool.startedAt, tool.endedAt)
  const [open, setOpen] = useState(false)
  const Icon = ICONS[tool.kind] ?? Wrench
  const running = tool.status === 'running'
  const error = tool.status === 'error'
  const cancelled = tool.status === 'cancelled'
  const sources = tool.sources ?? []
  const briefs = tool.briefs ?? []
  const task = HANDS_OVER.has(tool.name) ? taskOf(tool) : ''
  // a task goes to the session a few seconds after the call returns, once its full brief is written
  const writing = HANDS_OVER.has(tool.name) && !running && !error && !cancelled && !briefs.length && /^(sending|started)$/.test(tool.detail ?? '') && Date.now() - (tool.endedAt ?? 0) < 60_000
  const more = briefs.length > 0 || !!task
  const tint = error ? T.amber : cancelled ? T.text3 : T.violet

  return (
    <div style={{ borderTop: first ? 'none' : `1px solid ${T.border}`, opacity: cancelled ? 0.65 : 1 }}>
      <div
        role={more ? 'button' : undefined}
        tabIndex={more ? 0 : undefined}
        aria-expanded={more ? open : undefined}
        onClick={more ? () => setOpen(!open) : undefined}
        onKeyDown={more ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(!open) } } : undefined}
        title={more ? (open ? 'Hide what was sent' : 'Show what was sent') : tool.detail}
        className="flex items-center gap-2.5 px-3 text-xs"
        style={{ minHeight: 34, cursor: more ? 'pointer' : 'default' }}
      >
        <span className={`inline-flex items-center justify-center rounded-md ${running ? 'va-glow' : ''}`} style={{ width: 22, height: 22, flexShrink: 0, background: alpha(tint, 12), color: tint }}>
          <Icon size={12} className={running ? 'va-spin-slow' : undefined} />
        </span>
        <span className={running ? 'va-shimmer' : undefined} style={{ fontWeight: 500, color: error ? T.amber : T.text, flexShrink: 0 }}>
          {tool.label}
        </span>
        <span className="truncate" style={{ color: T.text3, minWidth: 0, flex: 1 }}>
          {tool.summary ? (tool.kind === 'search' ? `“${tool.summary}”` : tool.summary) : ''}
        </span>
        {tool.server && (
          <span className="rounded px-1.5 py-0.5" style={{ background: alpha(T.violet, 16), color: T.violet, fontFamily: T.mono, fontSize: 10, flexShrink: 0 }}>
            {tool.server}
          </span>
        )}
        {writing ? (
          <span className="va-shimmer" style={{ color: T.violet, flexShrink: 0 }}>writing its brief</span>
        ) : (
          (error || (!running && !cancelled && tool.detail)) && (
            <span className="truncate" style={{ color: error ? T.amber : T.text2, flexShrink: 0, maxWidth: 220 }}>
              {error ? (tool.detail ? truncate(tool.detail, 60) : 'failed') : tool.detail}
            </span>
          )
        )}
        {/* a step that took no time to speak of has no time worth showing */}
        {(cancelled || running || elapsed >= QUICK_MS) && <span style={{ color: T.text3, fontFamily: T.mono, flexShrink: 0 }}>{cancelled ? 'cancelled' : formatElapsed(elapsed)}</span>}
        <span style={{ width: 14, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: running ? T.violet : error ? T.amber : cancelled ? T.text3 : T.green }}>
          {running ? <Loader2 size={12} className="va-spin" /> : error ? <AlertTriangle size={12} /> : cancelled ? <Minus size={12} /> : <Check size={12} />}
        </span>
        {/* the slot is kept on every row so the ticks line up down the block */}
        <span style={{ width: 12, flexShrink: 0, display: 'inline-flex', color: T.text3 }}>{more && (open ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}</span>
      </div>
      {more && open && (
        <div className="px-3 pb-3 flex flex-col gap-3 va-fade" style={{ paddingLeft: 44 }}>
          {briefs.length > 0 ? (
            briefs.map((b, i) => <Brief key={i} session={b.session} text={b.text} />)
          ) : (
            <div className="text-xs" style={{ color: T.text2, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{task}</div>
          )}
        </div>
      )}
      {sources.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-2.5" style={{ paddingLeft: 44 }}>
          {sources.slice(0, 8).map((s, i) => (
            <SourceChip key={`${s.url}-${i}`} source={s} />
          ))}
        </div>
      )}
      {tool.diff && (
        <div className="px-3 pb-2.5" style={{ paddingLeft: 44 }}>
          <MemoryDiff before={tool.diff.before} after={tool.diff.after} />
        </div>
      )}
    </div>
  )
})

/** Steps shown before the rest fold behind "N more". */
const STEPS_SHOWN = 5

/** Everything the assistant did in one turn, as one block between its thinking and its reply. */
export function StepList({ steps }: { steps: Array<{ id: string; tool: ToolActivity }> }) {
  const [all, setAll] = useState(false)
  if (!steps.length) return null
  const busy = steps.some((s) => s.tool.status === 'running')
  // while it works every step shows; a finished turn keeps the first few and folds the rest
  const shown = all || busy || steps.length <= STEPS_SHOWN ? steps : steps.slice(0, STEPS_SHOWN - 1)
  const hidden = steps.length - shown.length
  return (
    <section aria-label="Steps" className="self-start va-slide rounded-xl" style={{ width: 'min(78%, 620px)', minWidth: 0, border: `1px solid ${T.border}`, background: alpha(T.surface, 55), overflow: 'hidden' }}>
      {shown.map((s, i) => (
        <StepRow key={s.id} tool={s.tool} first={i === 0} />
      ))}
      {hidden > 0 && (
        <button type="button" onClick={() => setAll(true)} className="w-full text-xs text-left px-3" style={{ height: 30, color: T.text3, background: 'transparent', border: 'none', borderTop: `1px solid ${T.border}`, cursor: 'pointer' }}>
          {hidden} more step{hidden === 1 ? '' : 's'}
        </button>
      )}
    </section>
  )
}

/** Word-level diff of a memory edit: removed words struck through in red, added words in green. */
export function wordDiff(before: string, after: string): Array<{ text: string; kind: 'same' | 'removed' | 'added' }> {
  const tokens = (s: string): string[] => s.split(/(\s+|[.,;:!?()"])/).filter((w) => w !== '')
  const a = tokens(before)
  const b = tokens(after)
  // longest common subsequence over words
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  const out: Array<{ text: string; kind: 'same' | 'removed' | 'added' }> = []
  let i = 0
  let j = 0
  const push = (text: string, kind: 'same' | 'removed' | 'added'): void => {
    const last = out.at(-1)
    if (last && last.kind === kind) last.text += text
    else out.push({ text, kind })
  }
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push(a[i]!, 'same')
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push(a[i++]!, 'removed')
    else push(b[j++]!, 'added')
  }
  while (i < a.length) push(a[i++]!, 'removed')
  while (j < b.length) push(b[j++]!, 'added')
  return out
}

function MemoryDiff({ before, after }: { before: string; after: string }) {
  const parts = wordDiff(before, after)
  return (
    <div className="text-xs px-3 py-2 rounded-lg" style={{ background: T.bg, border: `1px solid ${T.border}`, maxWidth: 560, lineHeight: 1.6, wordBreak: 'break-word' }}>
      {parts.map((p, i) =>
        p.kind === 'same' ? (
          <span key={i} style={{ color: T.text2 }}>
            {p.text}
          </span>
        ) : p.kind === 'removed' ? (
          <span key={i} style={{ color: T.red, background: T.redTint, textDecoration: 'line-through', borderRadius: 2 }}>
            {p.text}
          </span>
        ) : (
          <span key={i} style={{ color: T.green, background: alpha(T.green, 12), borderRadius: 2 }}>
            {p.text}
          </span>
        )
      )}
    </div>
  )
}
