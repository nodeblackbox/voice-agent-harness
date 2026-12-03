/** Which Claude Code model a session runs on and how hard it thinks: header menu, pickers for a new session and Settings. */
import { useEffect, useRef, useState } from 'react'
import { Brain, Check, ChevronDown } from 'lucide-react'
import { CC_EFFORTS, CC_MODELS, DEFAULT_CC_EFFORT, modelLabel, type CcEffort, type CcSession } from '@shared/claude'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'

export const EFFORT_BLURB: Record<CcEffort, string> = {
  low: 'Quick answers, little thinking.',
  medium: 'Balanced: the everyday default.',
  high: 'Thinks things through before acting.',
  xhigh: 'Thinks hard. Slower, uses more of your plan.',
  max: 'Everything it has. Slowest; for the hardest problems.'
}
export const EFFORT_LABEL: Record<CcEffort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max' }
const EFFORT_SHORT: Record<CcEffort, string> = { low: 'Low', medium: 'Med', high: 'High', xhigh: 'X-High', max: 'Max' }

/** The Settings values the pickers fall back to. */
export function useCcDefaults(): { model: string; effort: CcEffort; planModel: string; planEffort?: CcEffort } {
  const c = useStore((s) => s.settings?.claude)
  return { model: c?.model ?? '', effort: c?.effort ?? DEFAULT_CC_EFFORT, planModel: c?.planModel ?? '', planEffort: c?.planEffort }
}

/** Model buttons. `inherit` adds a first choice that means "use the setting above it" (value ''). */
export function ModelChooser({ value, onChange, inherit, inheritNote = 'Follows the setting.', label = 'Model' }: { value: string; onChange: (m: string) => void; inherit?: string; inheritNote?: string; label?: string }) {
  const known = CC_MODELS.some((m) => m.id === value.toLowerCase())
  const opts = [...(inherit ? [{ id: '', label: inherit, blurb: inheritNote }] : []), ...CC_MODELS]
  const cur = opts.find((o) => o.id === value.toLowerCase())
  return (
    <div className="flex flex-col gap-1.5">
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-lg p-1" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
        {opts.map((o) => {
          const on = o.id === value.toLowerCase() || (!o.id && !value)
          return (
            <button key={o.id || 'inherit'} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.id)} title={o.blurb}
              className="rounded-md py-1.5 text-xs px-2 whitespace-nowrap flex-1"
              style={{ cursor: 'pointer', color: on ? T.violet : T.text3, background: on ? alpha(T.violet, 9) : 'transparent', border: `1px solid ${on ? alpha(T.violet, 31) : 'transparent'}` }}>
              {o.label}
            </button>
          )
        })}
      </div>
      <div className="text-xs" style={{ color: T.text3, lineHeight: 1.45 }}>
        {cur ? cur.blurb : !known && value ? `Custom model: ${value}` : ''}
      </div>
    </div>
  )
}

export function EffortChooser({ value, onChange, inherit, inheritNote = 'Follows the setting.', label = 'Thinking effort' }: { value: CcEffort | ''; onChange: (e: CcEffort | '') => void; inherit?: string; inheritNote?: string; label?: string }) {
  const opts: Array<CcEffort | ''> = [...(inherit ? [''] as const : []), ...CC_EFFORTS]
  return (
    <div className="flex flex-col gap-1.5">
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-lg p-1" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
        {opts.map((e) => {
          const on = e === value
          return (
            <button key={e || 'inherit'} type="button" role="radio" aria-checked={on} onClick={() => onChange(e)} title={e ? EFFORT_BLURB[e] : inheritNote}
              className="rounded-md py-1.5 text-xs px-2 whitespace-nowrap flex-1"
              style={{ cursor: 'pointer', color: on ? T.amber : T.text3, background: on ? alpha(T.amber, 9) : 'transparent', border: `1px solid ${on ? alpha(T.amber, 31) : 'transparent'}` }}>
              {e ? EFFORT_SHORT[e] : inherit}
            </button>
          )
        })}
      </div>
      <div className="text-xs" style={{ color: T.text3, lineHeight: 1.45 }}>{value ? EFFORT_BLURB[value] : inheritNote}</div>
    </div>
  )
}

/** Header pill ("Opus · high") with a menu to switch this session's model and effort. Applies from its next turn. */
export function ModelMenu({ session }: { session: CcSession }) {
  const pushToast = useStore((s) => s.pushToast)
  const d = useCcDefaults()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const run = session.running ?? { model: session.model || d.model, effort: session.effort || d.effort }
  const planOverride = session.mode === 'plan' && (!!d.planModel || !!d.planEffort)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', h)
    document.addEventListener('keydown', k)
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k) }
  }, [open])
  const set = async (o: { model?: string | null; effort?: CcEffort | null }) => {
    if (typeof window.api.claude.configure !== 'function') return
    const r = await window.api.claude.configure(session.id, o)
    if (!r.ok) pushToast('error', r.error)
  }
  const mNote = `Uses the default from Settings: ${d.model ? modelLabel(d.model) : "Claude Code's own"}.`
  const eNote = `Uses the default from Settings: ${EFFORT_LABEL[d.effort].toLowerCase()}.`
  return (
    <div ref={ref} className="relative" style={{ flexShrink: 0 }}>
      <button type="button" aria-label={`Model: ${modelLabel(run.model)}, ${run.effort} effort. Change`} aria-expanded={open} onClick={() => setOpen(!open)}
        title="Model and thinking effort (applies from its next turn)"
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
        style={{ height: 26, color: T.violet, background: alpha(T.violet, 7), border: `1px solid ${alpha(T.violet, 27)}`, cursor: 'pointer' }}>
        <Brain size={13} />
        {modelLabel(run.model)}
        <span style={{ color: T.text3, fontWeight: 400 }}>· {EFFORT_LABEL[run.effort]}</span>
        <ChevronDown size={12} style={{ opacity: 0.7, transform: open ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
      </button>
      {open && (
        <div role="menu" className="absolute rounded-xl shadow-2xl va-fade p-3 flex flex-col gap-3" style={{ top: 'calc(100% + 6px)', right: 0, width: 340, background: T.raised, border: `1px solid ${T.border}`, zIndex: 40 }}>
          <div className="flex flex-col gap-1.5">
            <div className="text-xs" style={{ color: T.text3 }}>Model · applies from its next turn</div>
            <ModelChooser value={session.model ?? ''} onChange={(m) => void set({ model: m || null })} inherit="Default" inheritNote={mNote} label="Model for this session" />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="text-xs" style={{ color: T.text3 }}>Thinking effort</div>
            <EffortChooser value={session.effort ?? ''} onChange={(e) => void set({ effort: e || null })} inherit="Default" inheritNote={eNote} label="Effort for this session" />
          </div>
          {planOverride && (
            <div className="text-xs rounded-lg px-2 py-1.5" style={{ background: alpha(T.cyan, 8), color: T.cyan, lineHeight: 1.45 }}>
              In Plan mode it uses the Plan-mode model and effort from Settings. Yours apply again once it builds.
            </div>
          )}
          {session.model && !CC_MODELS.some((m) => m.id === session.model) && (
            <button type="button" className="text-xs text-left" style={{ color: T.text3, cursor: 'pointer', background: 'transparent' }} onClick={() => void set({ model: null })}>
              <Check size={11} className="inline mr-1" />Custom model {session.model}: click to go back to the default
            </button>
          )}
        </div>
      )}
    </div>
  )
}
