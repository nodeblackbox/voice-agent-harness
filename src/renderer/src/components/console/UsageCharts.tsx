/**
 * Two small bar charts for the usage strip: what each reply of this run sent to the model (cached input, new
 * input, output), and what past sessions cost per day, read from the session traces through main. Plain divs,
 * no chart library; hovering a bar puts its numbers in the line under the chart.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { fmtTokens, fmtUsd } from '@shared/pricing'
import { usageByDay, type DayUsage, type PromptPart, type ReplyUsage } from '@shared/usage'
import { T, alpha } from '../../theme'

const H = 64
const MAX_REPLIES = 60
const MAX_DAYS = 14

const C = {
  cached: alpha(T.violet, 38),
  fresh: T.violet,
  output: T.cyan,
  avg: T.amber
}

const time = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function Title({ children }: { children: ReactNode }) {
  return <div style={{ color: T.text3, fontSize: 10.5, letterSpacing: 0.4, textTransform: 'uppercase' }}>{children}</div>
}

function Key({ color, label, line }: { color: string; label: ReactNode; line?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1" style={{ color: T.text3, fontSize: 11 }}>
      {line ? <span style={{ width: 12, borderTop: `1px dashed ${color}`, display: 'inline-block' }} /> : <span style={{ width: 8, height: 8, borderRadius: 2, background: color, display: 'inline-block' }} />}
      {label}
    </span>
  )
}

const AvgKey = ({ value }: { value: string }) => <Key line color={C.avg} label={<>average <span style={{ fontFamily: T.mono, color: T.text2 }}>{value}</span></>} />

/** Bars bottom-aligned in a fixed-height box, with an optional dashed average line. */
function Bars({ count, avg, max, children }: { count: number; avg?: number; max: number; children: ReactNode }) {
  const avgY = avg && max ? (avg / max) * H : 0
  return (
    <div style={{ position: 'relative', height: H, borderBottom: `1px solid ${T.borderStrong}`, marginTop: 6 }}>
      <div className="flex items-end h-full" style={{ gap: count > 40 ? 1 : 2 }}>
        {children}
      </div>
      {avgY > 0 && <div style={{ position: 'absolute', left: 0, right: 0, bottom: avgY, borderTop: `1px dashed ${C.avg}`, pointerEvents: 'none' }} />}
    </div>
  )
}

/** One hoverable bar column; `parts` stack bottom-up. */
function Column({ parts, active, dim, onHover, maxWidth }: { parts: Array<{ h: number; color: string; min?: number }>; active: boolean; dim?: boolean; onHover: () => void; maxWidth: number }) {
  return (
    <div
      onMouseEnter={onHover}
      className="flex flex-col-reverse h-full"
      style={{ flex: '1 1 0', maxWidth, minWidth: 2, cursor: 'default', background: active ? alpha(T.text, 7) : undefined, borderRadius: 2, opacity: dim ? 0.55 : 1 }}
    >
      {parts.map((p, i) => (
        <div key={i} style={{ height: Math.max(p.h, p.h > 0 ? (p.min ?? 0) : 0), background: p.color, borderRadius: i === parts.length - 1 ? '2px 2px 0 0' : undefined, flexShrink: 0 }} />
      ))}
    </div>
  )
}

function Readout({ children }: { children: ReactNode }) {
  // two lines reserved so hovering a bar with a longer readout doesn't push the tables down
  return <div style={{ color: T.text2, fontSize: 11.5, marginTop: 5, minHeight: 34, lineHeight: '17px' }}>{children}</div>
}

const Num = ({ children }: { children: ReactNode }) => <span style={{ fontFamily: T.mono, color: T.text }}>{children}</span>

export function RepliesChart({ replies }: { replies: ReplyUsage[] }) {
  const shown = replies.slice(-MAX_REPLIES)
  const offset = replies.length - shown.length
  const [hover, setHover] = useState<number | null>(null)
  if (!shown.length) return null
  const max = Math.max(...shown.map((r) => r.inputTokens + r.outputTokens), 1)
  const avg = replies.reduce((a, r) => a + r.inputTokens, 0) / replies.length
  const i = hover !== null && hover < shown.length ? hover : shown.length - 1
  const r = shown[i]!
  const fresh = Math.max(0, r.inputTokens - r.cacheReadTokens)
  return (
    <div style={{ flex: '1 1 340px', maxWidth: 620, minWidth: 0 }} onMouseLeave={() => setHover(null)}>
      <div className="flex items-center gap-3 flex-wrap">
        <Title>Each reply{offset ? ` (last ${shown.length})` : ''}</Title>
        <Key color={C.cached} label="cached input" />
        <Key color={C.fresh} label="new input" />
        <Key color={C.output} label="output" />
        <AvgKey value={`${fmtTokens(avg)} in`} />
      </div>
      <Bars count={shown.length} avg={avg} max={max}>
        {shown.map((x, k) => {
          const scale = H / max
          return (
            <Column
              key={k}
              active={k === i && hover !== null}
              dim={x.cancelled}
              maxWidth={16}
              onHover={() => setHover(k)}
              parts={[
                { h: x.cacheReadTokens * scale, color: C.cached },
                { h: Math.max(0, x.inputTokens - x.cacheReadTokens) * scale, color: C.fresh },
                { h: x.outputTokens * scale, color: C.output, min: 2 }
              ]}
            />
          )
        })}
      </Bars>
      <div className="flex justify-between" style={{ color: T.text3, fontSize: 10, fontFamily: T.mono, marginTop: 2 }}>
        <span>{time(shown[0]!.t)}</span>
        {shown.length > 1 && <span>{time(shown.at(-1)!.t)}</span>}
      </div>
      <Readout>
        Reply {offset + i + 1} at {time(r.t)} · {r.model} · <Num>{fmtTokens(r.inputTokens)}</Num> in (<Num>{fmtTokens(r.cacheReadTokens)}</Num> cached, <Num>{fmtTokens(fresh)}</Num> new
        {r.cacheWriteTokens ? <>, <Num>{fmtTokens(r.cacheWriteTokens)}</Num> written to cache</> : null}) · <Num>{fmtTokens(r.outputTokens)}</Num> out · <Num>{r.costUsd === undefined ? 'no price' : fmtUsd(r.costUsd)}</Num>
        {r.cancelled ? ' · cut off' : ''}
      </Readout>
      {shown.some((x) => x.parts?.length) && <PromptParts reply={r} />}
    </div>
  )
}

const KIND: Record<PromptPart['kind'], { color: string; label: string }> = {
  tools: { color: T.violet, label: 'tool definitions' },
  rules: { color: T.cyan, label: 'rules' },
  live: { color: T.amber, label: 'this turn' },
  history: { color: T.green, label: 'history' }
}
const MAX_CHIPS = 10
const pct = (part: number, total: number): string => {
  const p = (part / total) * 100
  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`
}

/** What one copy of a reply's prompt was made of: a 100% bar by part, then the parts largest first. */
function PromptParts({ reply }: { reply: ReplyUsage }) {
  const parts = reply.parts ?? []
  // fixed height whichever bar is hovered, so the tables below don't jump
  const box = { marginTop: 8, minHeight: 74 } as const
  if (!parts.length) return <div style={{ ...box, color: T.text3, fontSize: 11.5 }}>No breakdown for this reply (it was traced before the app measured prompt parts).</div>
  const total = parts.reduce((a, p) => a + p.tokens, 0)
  const byKind = (Object.keys(KIND) as Array<PromptPart['kind']>).map((k) => ({ k, tokens: parts.filter((p) => p.kind === k).reduce((a, p) => a + p.tokens, 0) })).filter((x) => x.tokens > 0)
  const shown = parts.slice(0, MAX_CHIPS)
  const rest = parts.slice(MAX_CHIPS).reduce((a, p) => a + p.tokens, 0)
  const seen = new Map<string, number>()
  return (
    <div style={box}>
      <div className="flex items-center gap-3 flex-wrap">
        <Title>What was sent</Title>
        <span style={{ color: T.text3, fontSize: 11 }}>
          one copy of the prompt, about <span style={{ fontFamily: T.mono, color: T.text2 }}>{fmtTokens(total)}</span>
          {reply.calls > 1 ? ` · sent ${reply.calls} times, because it used a tool` : ''}
        </span>
      </div>
      <div className="flex" style={{ height: 8, borderRadius: 3, overflow: 'hidden', marginTop: 6, background: alpha(T.text3, 15) }}>
        {parts.map((p, k) => {
          const nth = seen.get(p.kind) ?? 0
          seen.set(p.kind, nth + 1)
          return <div key={k} title={`${p.label}: ~${fmtTokens(p.tokens)}`} style={{ width: `${(p.tokens / total) * 100}%`, background: alpha(KIND[p.kind].color, nth % 2 ? 55 : 100), flexShrink: 0 }} />
        })}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5" style={{ marginTop: 5, fontSize: 11 }}>
        {byKind.map(({ k, tokens }) => (
          <Key key={k} color={KIND[k].color} label={<>{KIND[k].label} <span style={{ fontFamily: T.mono, color: T.text2 }}>{pct(tokens, total)}</span></>} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5" style={{ marginTop: 3, fontSize: 11.5, color: T.text2 }}>
        {shown.map((p, k) => (
          <span key={k} className="whitespace-nowrap">
            {p.label}
            {p.tools ? <span style={{ color: T.text3 }}> ({p.tools})</span> : null} <Num>{fmtTokens(p.tokens)}</Num>
          </span>
        ))}
        {rest > 0 && <span style={{ color: T.text3 }}>+{parts.length - MAX_CHIPS} smaller, <span style={{ fontFamily: T.mono }}>{fmtTokens(rest)}</span></span>}
      </div>
    </div>
  )
}

const dayDate = (day: string): Date => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y!, (m ?? 1) - 1, d)
}
const dayLabel = (day: string): string => dayDate(day).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
const shortDay = (day: string): string => dayDate(day).toLocaleDateString([], { day: 'numeric', month: 'short' })

export function DaysChart() {
  const [days, setDays] = useState<DayUsage[] | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    window.api.diag
      .usageHistory()
      .then((s) => live && setDays(usageByDay(s).slice(-MAX_DAYS)))
      .catch(() => live && setDays([]))
    return () => {
      live = false
    }
  }, [])
  if (!days || days.length === 0) return null
  const byCost = days.some((d) => d.costUsd > 0)
  const value = (d: DayUsage): number => (byCost ? d.costUsd : d.inputTokens)
  const max = Math.max(...days.map(value), byCost ? 0.0001 : 1)
  const avg = days.reduce((a, d) => a + value(d), 0) / days.length
  const i = hover !== null && hover < days.length ? hover : days.length - 1
  const d = days[i]!
  const cached = d.inputTokens ? Math.round((d.cacheReadTokens / d.inputTokens) * 100) : 0
  return (
    <div style={{ flex: '1 1 260px', maxWidth: 420, minWidth: 0 }} onMouseLeave={() => setHover(null)}>
      <div className="flex items-center gap-3 flex-wrap">
        <Title>{byCost ? 'Cost' : 'Input tokens'} per day</Title>
        <span style={{ color: T.text3, fontSize: 11 }}>days with replies, from the session logs</span>
        {days.length > 1 && <AvgKey value={byCost ? fmtUsd(avg) : fmtTokens(avg)} />}
      </div>
      <Bars count={days.length} avg={days.length > 1 ? avg : undefined} max={max}>
        {days.map((x, k) => (
          <Column
            key={x.day}
            active={k === i && hover !== null}
            maxWidth={26}
            onHover={() => setHover(k)}
            // a day with replies but no known price still gets a stub, so it doesn't look like a day off
            parts={[value(x) > 0 ? { h: (value(x) / max) * H, color: byCost ? T.green : C.fresh, min: 2 } : { h: 2, color: alpha(T.text3, 60) }]}
          />
        ))}
      </Bars>
      <div className="flex justify-between" style={{ color: T.text3, fontSize: 10, fontFamily: T.mono, marginTop: 2 }}>
        <span>{shortDay(days[0]!.day)}</span>
        {days.length > 1 && <span>{shortDay(days.at(-1)!.day)}</span>}
      </div>
      <Readout>
        {dayLabel(d.day)} · <Num>{fmtUsd(d.costUsd)}</Num>{d.unpricedTurns ? ' +' : ''} · {d.turns} {d.turns === 1 ? 'reply' : 'replies'} in {d.sessions} {d.sessions === 1 ? 'session' : 'sessions'} · ~<Num>{fmtTokens(d.inputTokens / Math.max(1, d.turns))}</Num> per reply ({cached}% cached)
        {d.topModel ? ` · mostly ${d.topModel}` : ''}
      </Readout>
    </div>
  )
}
