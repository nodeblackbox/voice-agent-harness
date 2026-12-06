import { useEffect, useRef } from 'react'
import type { AgentState } from '@shared/types'
import { capture } from '../../audio/capture'
import { playback } from '../../audio/playback'
import { T, alpha } from '../../theme'

/** you: the user is talking. voice: the assistant is. thinking: it is working. idle: voice mode on, nobody talking. */
export type AuroraMode = 'off' | 'idle' | 'you' | 'thinking' | 'voice'

/** Which glow the moment calls for. Typed chat stays plain: the glow belongs to voice. */
export function auroraMode(state: AgentState, listening: boolean): AuroraMode {
  if (state === 'user_speaking') return 'you'
  if (state === 'speaking') return 'voice'
  if (!listening) return 'off'
  return state === 'thinking' || state === 'tool' ? 'thinking' : 'idle'
}

/** How bright each mode rests, before the voice adds to it (0 to 1). */
const BASE: Record<AuroraMode, number> = { off: 0.13, idle: 0.28, you: 0.5, thinking: 0.44, voice: 0.52 }
/** How much a loud moment adds on top. */
const SWING = 0.5

/** The three colours of a mode's ribbons, left to right. */
function colours(mode: AuroraMode): [string, string, string] {
  if (mode === 'you') return [T.cyan, T.green, T.cyan]
  if (mode === 'voice') return [T.violet, T.cyan, T.violet]
  if (mode === 'thinking') return [T.violet, T.violet, T.cyan]
  return [T.cyan, T.violet, T.cyan]
}

/** Loudness of the voice range right now, 0 to 1, from an analyser (0 when there is none). */
function loudness(an: AnalyserNode | null, buf: { data: Uint8Array<ArrayBuffer> | null }): number {
  if (!an) return 0
  if (!buf.data || buf.data.length !== an.frequencyBinCount) buf.data = new Uint8Array(an.frequencyBinCount)
  an.getByteFrequencyData(buf.data)
  const hz = an.context.sampleRate / an.fftSize
  const from = Math.max(0, Math.floor(120 / hz))
  const to = Math.min(buf.data.length - 1, Math.ceil(3500 / hz))
  let sum = 0
  for (let i = from; i <= to; i++) sum += buf.data[i]!
  return Math.min(1, Math.pow(sum / Math.max(1, to - from + 1) / 255, 1.3) * 2.2)
}

/**
 * A soft glow low behind the input, faint at rest (typed chat too) and brighter while someone is talking, with a
 * quarter of a thin ring rising from behind the input's left edge: it leans cyan for the user, violet for the
 * assistant, and swells with the actual voice. Kept cheap on purpose (this app has frozen a PC before): three
 * gradient layers, no blur filter, only transform and opacity animate, and the voice sets one CSS variable a few
 * times a second without touching React.
 */
export function Aurora({ state, listening }: { state: AgentState; listening: boolean }) {
  const mode = auroraMode(state, listening)
  const el = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = el.current
    if (!node) return
    node.style.setProperty('--va-aurora-level', '0')
    if (mode !== 'you' && mode !== 'voice') return
    let raf = 0
    let last = 0
    let level = 0
    const buf: { data: Uint8Array<ArrayBuffer> | null } = { data: null }
    const tick = (t: number): void => {
      raf = requestAnimationFrame(tick)
      if (t - last < 60) return // about 16 a second is plenty for a glow
      last = t
      const now = mode === 'you' ? (capture.muted ? 0 : loudness(capture.analyser, buf)) : loudness(playback.currentAnalyser(), buf)
      // rises fast, falls slowly: it follows speech without flickering on every syllable
      level = now > level ? level + (now - level) * 0.5 : level + (now - level) * 0.12
      node.style.setProperty('--va-aurora-level', level.toFixed(3))
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [mode])

  const [a, b, c] = colours(mode)
  const ribbon = (color: string, left: string, width: string, strength: number, cls: string) => (
    <div
      className={cls}
      style={{ position: 'absolute', bottom: -24, left, width, height: 190, background: `radial-gradient(ellipse 50% 100% at 50% 100%, ${alpha(color, strength)} 0%, ${alpha(color, strength * 0.5)} 38%, ${alpha(color, 0)} 78%)`, willChange: 'transform' }}
    />
  )
  // a quarter of a faint ring rising from behind the input's left edge (the input column is 720 px wide, centred)
  const ring = (r: number, strength: number) => (
    <div
      style={{
        position: 'absolute',
        right: -r,
        bottom: -r + 18,
        width: r * 2,
        height: r * 2,
        borderRadius: '50%',
        border: `1px solid ${alpha(a, strength)}`,
        boxShadow: `0 0 18px ${alpha(a, strength * 0.35)}, inset 0 0 18px ${alpha(a, strength * 0.25)}`,
        transition: 'border-color .8s ease, box-shadow .8s ease'
      }}
    />
  )
  return (
    <div
      ref={el}
      aria-hidden
      data-aurora={mode}
      className="va-aurora"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        opacity: `calc(${BASE[mode]} + var(--va-aurora-level, 0) * ${SWING})`,
        transition: 'opacity .5s ease',
        // fades out upwards so it never tints the transcript
        maskImage: 'linear-gradient(to top, black 0%, black 45%, transparent 96%)',
        WebkitMaskImage: 'linear-gradient(to top, black 0%, black 45%, transparent 96%)'
      }}
    >
      {ribbon(a, '-8%', '58%', 80, 'va-aurora-a')}
      {ribbon(b, '24%', '52%', 64, 'va-aurora-b')}
      {ribbon(c, '50%', '58%', 76, 'va-aurora-c')}
      {/* clipped at the input's left edge, so only the quarter outside the input shows */}
      <div style={{ position: 'absolute', left: 0, bottom: 0, top: 0, width: 'max(24px, 50% - 360px)', overflow: 'hidden' }}>
        {ring(150, 70)}
        {ring(210, 34)}
      </div>
    </div>
  )
}
