/**
 * The left icon rail. Hovering it (or tabbing into it) slides out labels and a one-line description for each
 * view, over whatever is next to it, so nothing in the page moves. A short delay keeps a mouse passing across it
 * from flashing it open.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { T, alpha } from '../theme'

export interface NavItem {
  id: string
  icon: LucideIcon
  label: string
  blurb: string
}

const RAIL = 48
const OPEN = 248
const OPEN_DELAY = 280

export function NavRail({ items, footer, active, onPick, badge }: {
  items: NavItem[]
  /** Pinned to the bottom (Settings). */
  footer: NavItem
  active: string
  onPick: (id: string) => void
  badge?: (id: string) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const nav = useRef<HTMLElement>(null)
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => clear, [])
  const enter = () => { clear(); timer.current = setTimeout(() => setOpen(true), OPEN_DELAY) }
  const leave = () => { clear(); setOpen(false) }
  const pick = (id: string) => { clear(); setOpen(false); onPick(id) }

  const row = (n: NavItem) => {
    const on = active === n.id
    return (
      <div key={n.id} className="relative" style={{ width: '100%' }}>
        <button
          type="button"
          aria-label={n.label}
          aria-current={on ? 'page' : undefined}
          title={open ? undefined : n.label}
          onClick={() => pick(n.id)}
          className="va-rail-row flex items-center rounded-lg text-left"
          style={{
            width: '100%', height: open ? 44 : 36, gap: 12, padding: '0 10px', cursor: 'pointer', overflow: 'hidden',
            background: on ? T.raised : 'transparent', color: on ? T.text : T.text3,
            border: `1px solid ${on ? T.border : 'transparent'}`, transition: 'height .16s ease, background .12s'
          }}
        >
          <n.icon size={16} style={{ flexShrink: 0, color: on ? T.text : undefined }} />
          <span className="flex flex-col min-w-0" style={{ opacity: open ? 1 : 0, transition: 'opacity .12s', whiteSpace: 'nowrap' }}>
            <span className="text-sm truncate" style={{ color: on ? T.text : T.text2, lineHeight: 1.25 }}>{n.label}</span>
            <span className="text-xs truncate" style={{ color: T.text3, lineHeight: 1.3 }}>{n.blurb}</span>
          </span>
        </button>
        {badge?.(n.id)}
      </div>
    )
  }

  return (
    <div className="relative" style={{ width: RAIL, flexShrink: 0, zIndex: 50 }}>
      <nav
        ref={nav}
        aria-label="Views"
        data-open={open || undefined}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={(e) => { if ((e.target as HTMLElement).matches?.(':focus-visible')) { clear(); setOpen(true) } }}
        onBlur={(e) => { if (!nav.current?.contains(e.relatedTarget as Node)) setOpen(false) }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); (document.activeElement as HTMLElement | null)?.blur() } }}
        className="absolute inset-y-0 left-0 flex flex-col py-3 gap-1"
        style={{
          width: open ? OPEN : RAIL, padding: '12px 6px', background: T.rail,
          borderRight: `1px solid ${T.border}`,
          boxShadow: open ? `8px 0 28px ${alpha('#000000', 35)}` : 'none',
          transition: 'width .18s ease, box-shadow .18s ease'
        }}
      >
        {items.map(row)}
        <div className="flex-1" />
        {row(footer)}
      </nav>
    </div>
  )
}
