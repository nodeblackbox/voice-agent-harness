/**
 * Claude usage, under the login badge.
 *  - The plan's limits (5-hour, weekly, per-model weekly such as Fable): how much is used, when each resets, and
 *    which one binds. Read by the main process on a schedule (every 15 min by default), never per render.
 *  - Per interval: how much of the 5-hour limit each stretch used (from those readings) beside the tokens written
 *    in it (live, from the transcripts), over the last hours.
 *  - Today across every Claude Code session on this computer; this week by product; models and projects.
 * The card asks the main process every two minutes; that serves saved readings and re-reads only local files.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Gauge, RefreshCw } from 'lucide-react'
import type { CcLimit, CcUsage } from '@shared/claude'
import { modelLabel } from '@shared/claude'
import { perInterval } from '@shared/planHistory'
import { T, alpha } from '../../theme'

/** 1234 → 1.2k, 67247511 → 67.2M. */
export function tokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`
  return String(n)
}

/** "in 3 h 20 min" / "Sat 15:00". */
export function resetsIn(iso: string | undefined, now = Date.now()): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const mins = Math.max(0, Math.round((t - now) / 60_000))
  if (mins < 60) return `resets in ${mins} min`
  if (mins < 24 * 60) return `resets in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`
  return `resets ${new Date(t).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

const barColor = (used: number) => (used >= 90 ? T.red : used >= 70 ? T.amber : T.claude)

export const ago = (t: number | undefined, now = Date.now()): string => {
  if (t === undefined) return 'never'
  const m = Math.round((now - t) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`
}

function Limit({ l }: { l: CcLimit }) {
  const used = Math.min(100, Math.max(0, l.used))
  return (
    <div className="flex flex-col gap-1" title={`${used.toFixed(1)}% of the ${l.label.toLowerCase()} used${l.binding ? '. This is the limit that would stop you first.' : ''}`}>
      <div className="flex items-baseline gap-1.5 text-xs">
        <span className="truncate" style={{ color: T.text2 }}>{l.label}</span>
        {l.binding && <span aria-label="binding" style={{ width: 5, height: 5, borderRadius: 5, background: barColor(used), flexShrink: 0, alignSelf: 'center' }} />}
        <span style={{ color: barColor(used), fontFamily: T.mono }}>{used < 10 ? used.toFixed(1) : Math.round(used)}%</span>
        <span className="ml-auto truncate" style={{ color: T.text3 }}>{resetsIn(l.resetsAt)}</span>
      </div>
      <div className="rounded-full overflow-hidden" style={{ height: 4, background: alpha(T.text3, 18) }}>
        <div style={{ width: `${Math.max(used, 1.5)}%`, height: '100%', background: barColor(used), borderRadius: 4, transition: 'width 400ms' }} />
      </div>
    </div>
  )
}

const HOURS_SHOWN = 6

/** The last few hours in intervals: share of the 5-hour limit each used (plan readings) over tokens written (live). */
function Intervals({ usage }: { usage: CcUsage }) {
  const step = usage.everyMin * 60_000
  const now = usage.at
  const to = Math.floor(now / step) * step + step
  const from = to - HOURS_SHOWN * 3600_000
  const plan = useMemo(() => perInterval(usage.history, 'session', from, to, step), [usage.history, from, to, step])
  // tokens per interval from today's 15-minute slots (before midnight: none)
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const written = plan.map((p) => {
    let n = 0, any = false
    for (let t = p.start; t < p.start + step; t += 15 * 60_000) {
      const q = Math.floor((t - midnight) / (15 * 60_000))
      if (q >= 0 && q < 96 && t <= now) { n += usage.today.quarters[q] ?? 0; any = true }
    }
    return any ? n : null
  })
  const maxPlan = Math.max(2, ...plan.map((p) => p.used ?? 0))
  const maxTok = Math.max(1, ...written.map((w) => w ?? 0))
  const hh = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const cols = plan.map((p, i) => ({ ...p, written: written[i] ?? null, current: now >= p.start && now < p.start + step }))
  const bar = (v: number | null, max: number, color: string, h: number, current: boolean) => (
    <div style={{ height: h, display: 'flex', alignItems: 'flex-end' }}>
      <div style={{ width: '100%', height: v === null ? 2 : `${v ? Math.max(6, (v / max) * 100) : 4}%`, borderRadius: 1.5, background: v === null ? alpha(T.text3, 10) : v ? (current ? color : alpha(color, 62)) : alpha(T.text3, 20) }} />
    </div>
  )
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline text-[10px] uppercase tracking-wider" style={{ color: T.text3 }}>
        <span>Every {usage.everyMin} min</span>
        <span className="ml-auto normal-case tracking-normal" style={{ color: T.text3 }}>last {HOURS_SHOWN} h</span>
      </div>
      <div className="flex gap-px" role="img" aria-label={`5-hour limit used and tokens written per ${usage.everyMin} minutes`}>
        {cols.map((c) => (
          <div key={c.start} className="flex-1 flex flex-col gap-0.5" title={`${hh(c.start)}–${hh(c.start + step)}${c.current ? ' (now)' : ''}\n5-hour limit: ${c.used === null ? 'no reading' : `+${c.used.toFixed(1)}%`}\nWritten: ${c.written === null ? 'n/a' : `${tokens(c.written)} tokens`}`}>
            {bar(c.used, maxPlan, T.claude, 34, c.current)}
            {bar(c.written, maxTok, T.violet, 18, c.current)}
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[10px]" style={{ color: T.text3, fontFamily: T.mono }}>
        <span>{hh(from)}</span><span>{hh(from + (to - from) / 2)}</span><span>now</span>
      </div>
      <div className="flex gap-3 text-[10px]" style={{ color: T.text3 }}>
        <span className="inline-flex items-center gap-1"><span style={{ width: 7, height: 7, borderRadius: 2, background: T.claude }} />5-hour limit used</span>
        <span className="inline-flex items-center gap-1"><span style={{ width: 7, height: 7, borderRadius: 2, background: T.violet }} />tokens written</span>
      </div>
    </div>
  )
}

function Products({ rows }: { rows: CcUsage['products'] }) {
  const shown = rows.filter((r) => r.percent > 0)
  if (!shown.length) return null
  const colors = [T.claude, T.cyan, T.violet, T.green, T.amber]
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[10px] uppercase tracking-wider" style={{ color: T.text3 }}>This week by product</div>
      <div className="flex rounded-full overflow-hidden" style={{ height: 5 }}>
        {shown.map((r, i) => <div key={r.name} title={`${r.name} ${r.percent}%`} style={{ width: `${r.percent}%`, background: colors[i % colors.length] }} />)}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs" style={{ color: T.text3 }}>
        {shown.map((r, i) => (
          <span key={r.name} className="inline-flex items-center gap-1">
            <span style={{ width: 6, height: 6, borderRadius: 6, background: colors[i % colors.length] }} />
            {r.name} <span style={{ color: T.text2, fontFamily: T.mono }}>{r.percent}%</span>
          </span>
        ))}
      </div>
    </div>
  )
}

function Hours({ hours }: { hours: number[] }) {
  const max = Math.max(1, ...hours)
  const now = new Date().getHours()
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider mb-1" style={{ color: T.text3 }}>Replies by hour, today</div>
      <div className="flex items-end gap-px" style={{ height: 24 }} aria-label="Replies per hour today">
        {hours.map((n, h) => (
          <div key={h} title={`${String(h).padStart(2, '0')}:00 · ${n} replies`} style={{ flex: 1, height: `${n ? Math.max(8, (n / max) * 100) : 4}%`, background: n ? (h === now ? T.claude : alpha(T.claude, 55)) : alpha(T.text3, 14), borderRadius: 1 }} />
        ))}
      </div>
      <div className="flex justify-between text-[10px] mt-0.5" style={{ color: T.text3, fontFamily: T.mono }}>
        <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
      </div>
    </div>
  )
}

function Breakdown({ title, rows }: { title: string; rows: Array<{ name: string; replies: number; output: number }> }) {
  if (!rows.length) return null
  const max = Math.max(1, ...rows.map((r) => r.output))
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[10px] uppercase tracking-wider" style={{ color: T.text3 }}>{title}</div>
      {rows.slice(0, 5).map((r) => (
        <div key={r.name} className="flex items-center gap-2 text-xs" title={`${r.replies} replies · ${r.output.toLocaleString()} tokens written`}>
          <span className="truncate" style={{ color: T.text2, width: 104, flexShrink: 0 }}>{r.name}</span>
          <div className="flex-1 rounded-full overflow-hidden" style={{ height: 3, background: alpha(T.text3, 14) }}>
            <div style={{ width: `${(r.output / max) * 100}%`, height: '100%', background: alpha(T.claude, 70) }} />
          </div>
          <span style={{ color: T.text3, fontFamily: T.mono, width: 38, textAlign: 'right', flexShrink: 0 }}>{tokens(r.output)}</span>
        </div>
      ))}
    </div>
  )
}

export function useClaudeUsage() {
  const [usage, setUsage] = useState<CcUsage | null>(null)
  const [checking, setChecking] = useState(false)
  const refresh = useCallback(async (fresh = false) => {
    if (typeof window.api.claude?.usage !== 'function') return
    setChecking(true)
    try { setUsage(await window.api.claude.usage(fresh)) } catch { /* keep the last reading */ } finally { setChecking(false) }
  }, [])
  useEffect(() => {
    void refresh()
    const t = setInterval(() => void refresh(), 120_000)
    return () => clearInterval(t)
  }, [refresh])
  return { usage, checking, refresh }
}

export function UsageCard() {
  const { usage, checking, refresh } = useClaudeUsage()
  const [open, setOpen] = useState(false)
  if (typeof window.api.claude?.usage !== 'function') return null
  const d = usage?.today
  const limits = usage?.limits ?? []
  // closed: the 5-hour and weekly limits, plus any other that is binding or getting close
  const shown = open ? limits : limits.filter((l) => l.key === 'session' || l.key === 'weekly' || l.binding || l.used >= 70)
  return (
    <div className="rounded-lg px-2.5 py-2 flex flex-col gap-2" style={{ background: T.surface, border: `1px solid ${T.border}` }}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 text-xs font-medium flex-1 min-w-0 text-left" style={{ color: T.text, cursor: 'pointer' }}>
          <Gauge size={13} style={{ color: T.claude, flexShrink: 0 }} />
          Usage
          {open ? <ChevronDown size={12} style={{ color: T.text3 }} /> : <ChevronRight size={12} style={{ color: T.text3 }} />}
        </button>
        <button type="button" aria-label="Refresh usage" title="Refresh (the plan is read at most every 2 minutes)" disabled={checking} onClick={() => void refresh(true)} className="inline-flex items-center justify-center rounded-md" style={{ width: 22, height: 22, color: T.text3, cursor: checking ? 'default' : 'pointer' }}>
          <RefreshCw size={11} className={checking ? 'va-spin' : undefined} />
        </button>
      </div>
      {!usage && <div className="text-xs" style={{ color: T.text3 }}>Reading…</div>}
      {shown.map((l) => <Limit key={l.key} l={l} />)}
      {open && usage && <Intervals usage={usage} />}
      {d && (
        <div className="text-xs leading-relaxed" style={{ color: T.text3 }} title="Every Claude Code session on this computer today, from the terminal, IDE and this app">
          Today <span style={{ color: T.text2 }}>{d.replies.toLocaleString()}</span> replies · <span style={{ color: T.text2 }}>{d.sessions}</span> session{d.sessions === 1 ? '' : 's'}
          <br />
          <span style={{ color: T.text2, fontFamily: T.mono }}>{tokens(d.output)}</span> written · <span style={{ color: T.text2, fontFamily: T.mono }}>{tokens(d.input)}</span> read
          {d.input > 0 && <span> ({Math.round((d.cacheRead / d.input) * 100)}% cached)</span>}
        </div>
      )}
      {open && usage && d && (
        <div className="flex flex-col gap-3 pt-2" style={{ borderTop: `1px solid ${T.border}` }}>
          <Products rows={usage.products} />
          <Hours hours={d.hours} />
          <Breakdown title="Models today" rows={d.byModel.map((m) => ({ name: modelLabel(m.model), replies: m.replies, output: m.output }))} />
          <Breakdown title="Projects today" rows={d.byProject.map((p) => ({ name: p.project, replies: p.replies, output: p.output }))} />
        </div>
      )}
      {usage && (
        <div className="text-[10px]" style={{ color: usage.error ? T.amber : T.text3 }} title={usage.error}>
          {usage.error && !limits.length ? usage.error : `Plan read ${ago(usage.checkedAt, usage.at)} · every ${usage.everyMin} min${usage.error ? ' · last try failed' : ''}`}
        </div>
      )}
    </div>
  )
}
