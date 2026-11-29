// Small pieces of the Linear board: the priority glyph, state ring, label chip and avatar.
import { T, alpha } from '../../theme'

/** Linear-style priority glyph: urgent is a filled square with "!", the rest are 1-3 rising bars. */
export function PriorityIcon({ p, size = 14 }: { p: number; size?: number }) {
  if (p === 1) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-label="Urgent" role="img">
        <rect x="1" y="1" width="14" height="14" rx="3" fill={T.amber} />
        <rect x="7.1" y="4" width="1.8" height="5.2" rx="0.9" fill={T.bg} />
        <rect x="7.1" y="10.6" width="1.8" height="1.8" rx="0.9" fill={T.bg} />
      </svg>
    )
  }
  if (p === 0) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-label="No priority" role="img">
        {[2.5, 6.75, 11].map((x) => (
          <rect key={x} x={x} y="7.2" width="2.5" height="1.6" rx="0.8" fill={T.text3} />
        ))}
      </svg>
    )
  }
  const filled = p === 2 ? 3 : p === 3 ? 2 : 1
  const label = p === 2 ? 'High' : p === 3 ? 'Medium' : 'Low'
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-label={label} role="img">
      {[0, 1, 2].map((i) => (
        <rect key={i} x={2 + i * 4.5} y={10 - i * 3.5} width="3" height={4 + i * 3.5} rx="1" fill={i < filled ? T.text2 : alpha(T.text3, 35)} />
      ))}
    </svg>
  )
}

/** The state's ring, filled in proportion to how far along the type is (like Linear's own icons). */
export function StateIcon({ type, color, size = 14 }: { type: string; color: string; size?: number }) {
  const r = 5.5
  const c = 2 * Math.PI * r
  if (type === 'completed') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="7" fill={color} />
        <path d="M5 8.2l2 2 4-4.2" stroke={T.bg} strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (type === 'canceled' || type === 'duplicate') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="7" fill={color} />
        <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" stroke={T.bg} strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  const frac = type === 'started' ? 0.5 : 0
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke={color} strokeWidth="1.5" strokeDasharray={type === 'backlog' || type === 'triage' ? '2 2' : undefined} />
      {frac > 0 && <circle cx="8" cy="8" r={r / 2} fill="none" stroke={color} strokeWidth={r} strokeDasharray={`${(c / 2) * frac} ${c}`} transform="rotate(-90 8 8)" />}
    </svg>
  )
}

export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full text-[10.5px] whitespace-nowrap"
      style={{ padding: '1px 7px 1px 6px', border: `1px solid ${T.border}`, color: T.text2, maxWidth: 140 }}
    >
      <span style={{ width: 6, height: 6, borderRadius: '50%', background: color, flexShrink: 0 }} />
      <span className="truncate">{name}</span>
    </span>
  )
}

export function Avatar({ name, url, size = 18 }: { name: string; url?: string | null; size?: number }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase()
  return url ? (
    <img src={url} alt={name} title={name} width={size} height={size} style={{ borderRadius: '50%', flexShrink: 0 }} />
  ) : (
    <span
      title={name}
      className="inline-flex items-center justify-center font-semibold"
      style={{ width: size, height: size, borderRadius: '50%', background: T.violetTint, color: T.violet, fontSize: size * 0.42, flexShrink: 0 }}
    >
      {initials}
    </span>
  )
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 10) return 'just now'
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m ago`
  return `${Math.round(m / 60)}h ago`
}
