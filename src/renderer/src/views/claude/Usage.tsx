/**
 * Today's Claude Code usage, under the login badge: the plan's 5-hour and weekly windows (how much is used and
 * when each resets), and what every Claude Code session on this computer used today (replies, tokens written and
 * read). Opens for the hour-by-hour shape, models and projects. Refreshes every two minutes while shown.
 */
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Gauge, RefreshCw } from 'lucide-react'
import type { CcPlanWindow, CcUsage } from '@shared/claude'
import { T, alpha } from '../../theme'
import { modelLabel } from '@shared/claude'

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

function Window({ label, w }: { label: string; w: CcPlanWindow }) {
  const used = Math.min(100, Math.max(0, w.used))
  return (
    <div className="flex flex-col gap-1" title={`${used.toFixed(1)}% of the ${label.toLowerCase()} limit used`}>
      <div className="flex items-baseline gap-2 text-xs">
        <span style={{ color: T.text2 }}>{label}</span>
        <span style={{ color: barColor(used), fontFamily: T.mono }}>{Math.round(used)}%</span>
        <span className="ml-auto truncate" style={{ color: T.text3 }}>{resetsIn(w.resetsAt)}</span>
      </div>
      <div className="rounded-full overflow-hidden" style={{ height: 4, background: alpha(T.text3, 18) }}>
        <div style={{ width: `${Math.max(used, 1.5)}%`, height: '100%', background: barColor(used), borderRadius: 4, transition: 'width 400ms' }} />
      </div>
    </div>
  )
}

function Hours({ hours }: { hours: number[] }) {
  const max = Math.max(1, ...hours)
  const now = new Date().getHours()
  return (
    <div>
      <div className="flex items-end gap-px" style={{ height: 28 }} aria-label="Replies per hour today">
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
  const plan = usage?.plan
  return (
    <div className="rounded-lg px-2.5 py-2 flex flex-col gap-2" style={{ background: T.surface, border: `1px solid ${T.border}` }}>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 text-xs font-medium flex-1 min-w-0 text-left" style={{ color: T.text, cursor: 'pointer' }}>
          <Gauge size={13} style={{ color: T.claude, flexShrink: 0 }} />
          Usage today
          {open ? <ChevronDown size={12} style={{ color: T.text3 }} /> : <ChevronRight size={12} style={{ color: T.text3 }} />}
        </button>
        <button type="button" aria-label="Refresh usage" title="Refresh" disabled={checking} onClick={() => void refresh(true)} className="inline-flex items-center justify-center rounded-md" style={{ width: 22, height: 22, color: T.text3, cursor: checking ? 'default' : 'pointer' }}>
          <RefreshCw size={11} className={checking ? 'va-spin' : undefined} />
        </button>
      </div>
      {!usage && <div className="text-xs" style={{ color: T.text3 }}>Reading…</div>}
      {plan?.fiveHour && <Window label="5-hour limit" w={plan.fiveHour} />}
      {plan?.week && <Window label="Weekly limit" w={plan.week} />}
      {open && plan?.weekOpus && <Window label="Weekly, Opus" w={plan.weekOpus} />}
      {open && plan?.weekSonnet && <Window label="Weekly, Sonnet" w={plan.weekSonnet} />}
      {d && (
        <div className="text-xs leading-relaxed" style={{ color: T.text3 }} title="Every Claude Code session on this computer today, from the terminal, IDE and this app">
          <span style={{ color: T.text2 }}>{d.replies.toLocaleString()}</span> replies · <span style={{ color: T.text2 }}>{d.sessions}</span> session{d.sessions === 1 ? '' : 's'}
          <br />
          <span style={{ color: T.text2, fontFamily: T.mono }}>{tokens(d.output)}</span> written · <span style={{ color: T.text2, fontFamily: T.mono }}>{tokens(d.input)}</span> read
          {d.input > 0 && <span> ({Math.round((d.cacheRead / d.input) * 100)}% cached)</span>}
        </div>
      )}
      {open && d && (
        <div className="flex flex-col gap-3 pt-1" style={{ borderTop: `1px solid ${T.border}` }}>
          <div className="pt-2"><Hours hours={d.hours} /></div>
          <Breakdown title="Models" rows={d.byModel.map((m) => ({ name: modelLabel(m.model), replies: m.replies, output: m.output }))} />
          <Breakdown title="Projects" rows={d.byProject.map((p) => ({ name: p.project, replies: p.replies, output: p.output }))} />
          {!plan && usage?.error && <div className="text-xs" style={{ color: T.text3 }}>Plan limits unavailable: {usage.error}</div>}
        </div>
      )}
    </div>
  )
}
