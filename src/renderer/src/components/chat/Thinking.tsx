import { memo, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react'
import { T, alpha } from '../../theme'

const secs = (ms: number): string => `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`

/** The last full line of the thinking so far, for the one-line preview under a closed header. */
export function thinkingPreview(text: string, max = 110): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const line = lines.at(-1) ?? ''
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/**
 * The model's thinking, in its own section above the steps and the reply. Open while it thinks (so it can be
 * followed live), folded to one line once the words start; a click opens or folds it for good.
 */
export const Thinking = memo(function Thinking({ text, ms, live, reason }: { text: string; ms?: number; live: boolean; reason?: string | null }) {
  const [pinned, setPinned] = useState<boolean | null>(null)
  const open = pinned ?? live
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = body.current
    if (el && live && open) el.scrollTop = el.scrollHeight
  }, [text, live, open])

  return (
    <section aria-label="Thinking" className="self-start flex flex-col va-fade" style={{ maxWidth: '78%', minWidth: 0 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setPinned(!open)}
        title={open ? 'Fold the thinking away' : 'Show the thinking'}
        className="self-start inline-flex items-center gap-1.5 rounded-md text-xs"
        style={{ color: live ? T.violet : T.text2, background: 'transparent', border: 'none', cursor: 'pointer', padding: '2px 4px 2px 0' }}
      >
        <Sparkles size={12} className={live ? 'va-pulse' : undefined} style={{ color: T.violet, flexShrink: 0 }} />
        <span className={live ? 'va-shimmer' : undefined} style={{ fontWeight: 500 }}>
          {live ? 'Thinking' : ms !== undefined ? `Thought for ${secs(ms)}` : 'Thinking'}
        </span>
        {live && reason && reason !== 'thinking' && <span style={{ color: T.text3 }}>· {reason}</span>}
        {open ? <ChevronDown size={12} style={{ opacity: 0.7 }} /> : <ChevronRight size={12} style={{ opacity: 0.7 }} />}
      </button>
      {open ? (
        <div
          ref={body}
          className="va-scroll text-xs"
          style={{
            marginTop: 4,
            marginLeft: 5,
            paddingLeft: 12,
            borderLeft: `2px solid ${alpha(T.violet, 35)}`,
            color: T.text2,
            lineHeight: 1.65,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 260,
            overflowY: 'auto'
          }}
        >
          {text}
        </div>
      ) : (
        <div className="text-xs truncate" style={{ marginLeft: 5, paddingLeft: 12, borderLeft: `2px solid ${alpha(T.violet, 18)}`, color: T.text3, lineHeight: 1.6 }}>
          {thinkingPreview(text)}
        </div>
      )}
    </section>
  )
})
