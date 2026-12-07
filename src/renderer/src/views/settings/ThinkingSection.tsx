/**
 * Settings: Thinking. When the assistant thinks harder (off / auto / every turn), with which model and effort,
 * and the sound it plays while it does (each one can be heard here).
 */
import { useEffect, useMemo, useState } from 'react'
import { Brain, Play, Square } from 'lucide-react'
import { DEFAULT_THINKING, type ThinkingMode, type ThinkingSettings, type ThinkingSound } from '@shared/types'
import { T, alpha } from '../../theme'
import { keyedProviders, useStore } from '../../state/store'
import { Card, Row, Select } from '../../components/primitives'
import { thinkingSound } from '../../audio/thinkingSound'

const MODES: Array<{ id: ThinkingMode; label: string; blurb: string }> = [
  { id: 'off', label: 'Off', blurb: 'Always answers straight away' },
  { id: 'auto', label: 'Auto', blurb: 'When you ask it to think, or the message needs it: planning, design, comparing, working something out, long requests' },
  { id: 'on', label: 'Always', blurb: 'Every reply thinks first: slower to start' }
]
const SOUNDS: Array<{ id: ThinkingSound; label: string }> = [
  { id: 'echo', label: 'Echo' },
  { id: 'heartbeat', label: 'Heartbeat' },
  { id: 'hum', label: 'Hum' },
  { id: 'rise', label: 'Rise' },
  { id: 'off', label: 'Silent' }
]

export function ThinkingSection() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const models = useStore((s) => s.models)
  const keys = useStore((s) => s.keys)
  const keyed = useMemo(() => keyedProviders(keys), [keys])
  const [hearing, setHearing] = useState<ThinkingSound | null>(null)
  useEffect(() => () => thinkingSound.stop(), [])
  if (!settings) return null
  const t: ThinkingSettings = { ...DEFAULT_THINKING, ...(settings.thinking ?? {}) }
  const set = (patch: Partial<ThinkingSettings>) => void updateSettings({ thinking: { ...t, ...patch } })
  const hear = (s: ThinkingSound) => {
    if (hearing === s) { thinkingSound.stop(); setHearing(null); return }
    setHearing(s)
    void thinkingSound.start(s)
  }
  const mode = MODES.find((m) => m.id === t.mode)!
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 mb-1">
        <Brain size={14} style={{ color: T.text2 }} />
        <span className="text-sm font-medium">Thinking</span>
      </div>
      <Card pad={0}>
        <div className="px-4">
          <Row label="Think before answering" sub={mode.blurb}>
            <div role="radiogroup" aria-label="Thinking mode" className="flex rounded-lg overflow-hidden" style={{ border: `1px solid ${T.border}` }}>
              {MODES.map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={t.mode === m.id} onClick={() => set({ mode: m.id })} className="px-3 py-1 text-xs" style={{ cursor: 'pointer', background: t.mode === m.id ? alpha(T.violet, 18) : 'transparent', color: t.mode === m.id ? T.text : T.text3 }}>
                  {m.label}
                </button>
              ))}
            </div>
          </Row>
          {t.mode !== 'off' && (
            <>
              <Row label="Thinking model" sub="A stronger model for thinking turns; the usual one when its provider has no key">
                <Select
                  value={t.model}
                  onChange={(v) => set({ model: v })}
                  options={[
                    { id: '', label: 'Same as the voice model' },
                    ...models.map((m) => {
                      const locked = keyed !== null && !keyed.has(m.provider)
                      return { id: m.id, label: `${m.label} · ${m.providerLabel}${locked ? ' · no key' : ''}`, disabled: locked }
                    })
                  ]}
                  width={260}
                />
              </Row>
              <Row label="Thinking effort" sub="How hard models that reason think on these turns">
                <Select value={t.effort} onChange={(v) => set({ effort: v as ThinkingSettings['effort'] })} options={[{ id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }]} width={140} />
              </Row>
              <Row label="Sound while thinking" sub="Loops from the start of a thinking turn until its first words">
                <div className="flex items-center gap-1.5">
                  {SOUNDS.map((s) => {
                    const on = t.sound === s.id
                    return (
                      <div key={s.id} className="flex items-center rounded-lg overflow-hidden" style={{ border: `1px solid ${on ? alpha(T.violet, 50) : T.border}`, background: on ? alpha(T.violet, 12) : 'transparent' }}>
                        <button type="button" onClick={() => set({ sound: s.id })} aria-pressed={on} className="pl-2.5 pr-2 py-1 text-xs" style={{ cursor: 'pointer', color: on ? T.text : T.text2 }}>
                          {s.label}
                        </button>
                        {s.id !== 'off' && (
                          <button type="button" aria-label={hearing === s.id ? `Stop ${s.label}` : `Play ${s.label}`} title={hearing === s.id ? 'Stop' : 'Listen'} onClick={() => hear(s.id)} className="pr-2 py-1" style={{ cursor: 'pointer', color: hearing === s.id ? T.violet : T.text3 }}>
                            {hearing === s.id ? <Square size={11} /> : <Play size={11} />}
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </Row>
            </>
          )}
        </div>
      </Card>
    </div>
  )
}
