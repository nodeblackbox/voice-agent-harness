// Board tidy: the open issues are checked against what has actually been done (commits, session reports), and the
// moves that follow are listed here with their reasons. Nothing moves until the user presses the button.
import { useEffect, useState } from 'react'
import { ArrowRight, Check, RefreshCw, Sparkles, X } from 'lucide-react'
import type { TidyMove, TidyResult } from '@shared/linear'
import { T, alpha } from '../../theme'
import { Btn, IconBtn } from '../../components/primitives'

const cleanError = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function TidyPanel({ teamId, onClose, onMoved, onOpen }: { teamId?: string; onClose: () => void; onMoved: () => void; onOpen: (identifier: string) => void }) {
  const [result, setResult] = useState<TidyResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [done, setDone] = useState<string[]>([])

  const show = (r: TidyResult | null): void => {
    setResult(r)
    setPicked(new Set((r?.moves ?? []).filter((m) => m.sure).map((m) => m.issue)))
  }
  const check = async (): Promise<void> => {
    setChecking(true)
    setError('')
    setDone([])
    try {
      show(await window.api.linear.tidy(teamId))
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setChecking(false)
    }
  }
  // a proposal made a moment ago (by voice, or before the panel was closed) is shown as it is; otherwise check now
  useEffect(() => {
    // the main process is older than this screen until the app restarts
    if (!window.api.linear.tidy) return setError('Restart the app to use the board tidy: it arrived in an update.')
    void window.api.linear.tidyLast().then((last) => (last && last.moves.length && Date.now() - last.at < 10 * 60_000 ? show(last) : check()))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apply = async (): Promise<void> => {
    setApplying(true)
    setError('')
    try {
      const r = await window.api.linear.tidyApply([...picked])
      setDone((d) => [...d, ...r.applied.map((a) => `${a.issue} to ${a.to}`)])
      if (r.failed.length) setError(r.failed.map((f) => `${f.issue}: ${f.error}`).join('; '))
      show(await window.api.linear.tidyLast())
      onMoved()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setApplying(false)
    }
  }
  const toggle = (id: string): void => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }

  const moves = result?.moves ?? []
  return (
    <aside aria-label="Board tidy" className="flex flex-col" style={{ width: 440, flexShrink: 0, borderLeft: `1px solid ${T.border}`, background: T.surface, minHeight: 0 }}>
      <div className="flex items-center gap-2 px-4" style={{ height: 48, borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}>
        <Sparkles size={14} style={{ color: T.violet }} />
        <span className="text-sm font-medium" style={{ color: T.text }}>Tidy the board</span>
        <div className="flex-1" />
        <span className={checking ? 'va-spin' : undefined} style={{ display: 'inline-flex' }}>
          <IconBtn icon={RefreshCw} label="Check again" w={28} size={13} disabled={checking || applying} onClick={() => void check()} />
        </span>
        <IconBtn icon={X} label="Close" w={28} size={15} onClick={onClose} />
      </div>

      <div className="va-scroll flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3" style={{ minHeight: 0 }}>
        {checking && (
          <div className="text-sm flex flex-col gap-1" style={{ color: T.text2, lineHeight: 1.55 }}>
            <span className="va-shimmer" style={{ color: T.violet, fontWeight: 500 }}>Checking the board…</span>
            <span style={{ color: T.text3 }}>Every open issue is compared with your recent commits and the reports from finished sessions. This takes up to a minute, and moves nothing.</span>
          </div>
        )}
        {error && <div className="text-sm rounded-lg px-3 py-2" style={{ background: T.redTint, color: T.red }}>{error}</div>}
        {done.length > 0 && (
          <div className="text-sm rounded-lg px-3 py-2 flex items-start gap-2" style={{ background: T.greenTint, color: T.green, lineHeight: 1.5 }}>
            <Check size={14} style={{ flexShrink: 0, marginTop: 3 }} />
            <span>Moved {done.join(', ')}. Each card has a comment saying why.</span>
          </div>
        )}
        {!checking && result && (
          <>
            <div className="text-xs" style={{ color: T.text3 }}>
              {result.looked} open issue{result.looked === 1 ? '' : 's'} checked · {moves.length ? `${moves.length} move${moves.length === 1 ? '' : 's'} proposed` : done.length ? 'nothing else to move' : 'everything is where it belongs'}
            </div>
            {moves.map((m) => (
              <MoveRow key={m.issue} m={m} on={picked.has(m.issue)} onToggle={() => toggle(m.issue)} onOpen={() => onOpen(m.issue)} />
            ))}
            {result.notes && (
              <div className="text-sm rounded-lg px-3 py-2" style={{ background: T.bg, border: `1px solid ${T.border}`, color: T.text2, lineHeight: 1.55 }}>
                <div className="text-xs" style={{ color: T.text3, marginBottom: 2 }}>Also noticed</div>
                {result.notes}
              </div>
            )}
          </>
        )}
      </div>

      {moves.length > 0 && !checking && (
        <div className="flex items-center gap-2 px-4" style={{ height: 52, borderTop: `1px solid ${T.border}`, flexShrink: 0 }}>
          <button type="button" className="text-xs" style={{ color: T.text3, background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }} onClick={() => setPicked(picked.size === moves.length ? new Set() : new Set(moves.map((m) => m.issue)))}>
            {picked.size === moves.length ? 'Select none' : 'Select all'}
          </button>
          <div className="flex-1" />
          <Btn small primary icon={Check} disabled={!picked.size || applying} onClick={() => void apply()}>
            {applying ? 'Moving…' : `Move ${picked.size} card${picked.size === 1 ? '' : 's'}`}
          </Btn>
        </div>
      )}
    </aside>
  )
}

function MoveRow({ m, on, onToggle, onOpen }: { m: TidyMove; on: boolean; onToggle: () => void; onOpen: () => void }) {
  return (
    <div className="rounded-lg flex gap-2.5" style={{ padding: '10px 12px', background: on ? alpha(T.violet, 7) : T.bg, border: `1px solid ${on ? T.violetBorder : T.border}` }}>
      <input type="checkbox" checked={on} onChange={onToggle} aria-label={`Move ${m.issue} to ${m.to}`} style={{ marginTop: 3, alignSelf: 'flex-start', accentColor: T.violet, cursor: 'pointer', flexShrink: 0 }} />
      <div className="flex flex-col gap-1" style={{ minWidth: 0, flex: 1 }}>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onOpen} className="text-[11px]" style={{ fontFamily: T.mono, color: T.text3, background: 'transparent', border: 'none', cursor: 'pointer', padding: 0 }} title="Open this issue">
            {m.issue}
          </button>
          <span className="text-xs inline-flex items-center gap-1" style={{ color: T.text2 }}>
            {m.from} <ArrowRight size={11} style={{ color: T.violet }} /> <span style={{ color: T.text, fontWeight: 600 }}>{m.duplicateOf ? `Duplicate of ${m.duplicateOf}` : m.to}</span>
          </span>
          <div className="flex-1" />
          <span className="text-[10.5px] rounded px-1.5" style={{ color: m.sure ? T.green : T.amber, background: m.sure ? T.greenTint : T.amberTint, whiteSpace: 'nowrap' }}>{m.sure ? 'sure' : 'worth a look'}</span>
        </div>
        <div className="text-[13px]" style={{ color: T.text, lineHeight: 1.4 }}>{m.title}</div>
        <div className="text-xs" style={{ color: T.text2, lineHeight: 1.5 }}>{m.reason}</div>
        {m.evidence && <div className="text-[11px] truncate" style={{ color: T.text3, fontFamily: T.mono }} title={m.evidence}>{m.evidence}</div>}
      </div>
    </div>
  )
}
