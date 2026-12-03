/**
 * The left icon rail. Hovering it (or tabbing into it) slides out labels and a one-line description for each
 * view, over whatever is next to it, so nothing in the page moves. A short delay keeps a mouse passing across it
 * from flashing it open.
 *
 * Stable by construction: every row always holds its label and description, in a text column as wide as the open
 * rail. Closing the rail only narrows the clip around it, so each row is exactly as tall open as closed and no icon
 * moves when it opens (before 2026-12-03 rows grew 8 px each on open, so the tenth icon jumped 80 px away from the
 * pointer). Row heights come from the content, not from numbers here.
 *
 * Short windows: when the two-line rows don't fit the height available, the rail measures that and drops the
 * descriptions in both states alike (they move to the tooltip), and scrolls if even one-line rows don't fit.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { T, alpha } from '../theme'

export interface NavItem {
  id: string
  icon: LucideIcon
  label: string
  blurb: string
}

/** Closed width: the icon column. */
export const RAIL = 48
/** Open width. */
export const OPEN = 256
const OPEN_DELAY = 280
const PAD = 6 // rail padding each side; with the row's own 10 px padding it centres a 16 px icon in 48 px
const GAP = 2
/** Text column width: what is left of the open rail after the icon column. */
const TEXT_W = OPEN - PAD * 2 - 10 - 16 - 12 - 10
const EASE_OPEN = 'cubic-bezier(.22,.9,.3,1)'
const EASE_CLOSE = 'cubic-bezier(.4,0,.6,1)'

/**
 * Whether rows must drop their descriptions: true when the full rows (measured, in px, gaps included) would not
 * fit the height available. Pure, so the rule is testable away from the DOM.
 */
export function needsDense(fullContentPx: number, availablePx: number): boolean {
  return fullContentPx > 0 && availablePx > 0 && fullContentPx > availablePx + 0.5
}

export function NavRail({ items, footer, active, onPick, badge }: {
  items: NavItem[]
  /** Pinned to the bottom (Settings). */
  footer: NavItem
  active: string
  onPick: (id: string) => void
  badge?: (id: string) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [dense, setDense] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const nav = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  /** Height the rows need with descriptions, from the last time they were shown. */
  const fullPx = useRef(0)
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => clear, [])
  const enter = () => { clear(); timer.current = setTimeout(() => setOpen(true), OPEN_DELAY) }
  const leave = () => { clear(); setOpen(false) }
  const pick = (id: string) => { clear(); setOpen(false); onPick(id) }

  // measure: the rows' own heights against the height the rail has (re-run on any resize of the rail or a row)
  const measure = useCallback(() => {
    const el = list.current
    if (!el) return
    const rows = [...el.querySelectorAll<HTMLElement>('[data-rail-row]')]
    const sep = el.querySelector<HTMLElement>('[data-rail-sep]')
    // rows, the gaps between every child (rows, spacer, divider) and the spacer's own minimum
    const content = rows.reduce((n, r) => n + r.offsetHeight, 0) + GAP * (rows.length + 1) + (sep?.offsetHeight ?? 0) + 8
    if (!dense) fullPx.current = content
    setDense(needsDense(fullPx.current, el.clientHeight))
  }, [dense])
  useLayoutEffect(() => {
    measure()
    const el = list.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, items.length])

  const row = (n: NavItem, i: number) => {
    const on = active === n.id
    // open: the text eases in a beat after the panel, one row after another; closing: it leaves at once
    const delay = open ? 60 + i * 14 : 0
    return (
      <div key={n.id} data-rail-row className="relative" style={{ width: '100%', flexShrink: 0 }}>
        <button
          type="button"
          aria-label={n.label}
          aria-current={on ? 'page' : undefined}
          title={open ? (dense ? n.blurb : undefined) : n.label}
          onClick={() => pick(n.id)}
          className="va-rail-row relative flex items-center rounded-lg text-left"
          style={{
            width: '100%', minHeight: 36, gap: 12, padding: `${dense ? 0 : 7}px 10px`, cursor: 'pointer', overflow: 'hidden',
            background: 'transparent', color: on ? T.text : T.text3, transition: 'color .14s'
          }}
        >
          {/* the highlight: a square on the icon when closed, the whole row when open; drawn apart from the layout */}
          <span
            aria-hidden
            className="va-rail-bg absolute rounded-lg"
            data-on={on || undefined}
            style={{
              left: 0, right: 0, top: open ? 0 : 'calc(50% - 18px)', bottom: open ? 0 : 'calc(50% - 18px)',
              background: on ? T.raised : 'transparent', boxShadow: on ? `inset 0 0 0 1px ${T.border}` : 'none',
              transition: `top .26s ${EASE_OPEN}, bottom .26s ${EASE_OPEN}, background .14s`
            }}
          />
          {on && <span aria-hidden className="absolute" style={{ left: 0, top: '50%', width: 3, height: 16, marginTop: -8, borderRadius: '0 3px 3px 0', background: T.violet }} />}
          <n.icon size={16} style={{ flexShrink: 0, color: on ? T.text : undefined, position: 'relative' }} />
          <span
            className="relative flex flex-col"
            style={{
              width: TEXT_W, flexShrink: 0, whiteSpace: 'nowrap',
              opacity: open ? 1 : 0, transform: open ? 'none' : 'translateX(-6px)',
              transition: open ? `opacity .2s ${EASE_OPEN} ${delay}ms, transform .26s ${EASE_OPEN} ${delay}ms` : `opacity .08s ${EASE_CLOSE}, transform .12s ${EASE_CLOSE}`
            }}
          >
            <span className="text-sm truncate" style={{ color: on ? T.text : T.text2, lineHeight: '18px', fontWeight: on ? 500 : 400 }}>{n.label}</span>
            {!dense && <span className="text-xs truncate" style={{ color: T.text3, lineHeight: '16px' }}>{n.blurb}</span>}
          </span>
        </button>
        {/* the badge sits on the icon: a fixed icon-sized box centred on the row, whatever the row's height */}
        {badge && <span className="absolute" style={{ left: 0, top: '50%', width: RAIL - PAD * 2, height: 36, marginTop: -18, pointerEvents: 'none' }}>{badge(n.id)}</span>}
      </div>
    )
  }

  return (
    <div className="relative" style={{ width: RAIL, flexShrink: 0, zIndex: 50 }}>
      {/* dims the page under the open panel so the labels read as a layer above it */}
      <div
        aria-hidden
        className="fixed inset-0"
        style={{
          left: RAIL, pointerEvents: 'none', background: alpha('#000000', 22), backdropFilter: open ? 'blur(1.5px)' : 'none',
          opacity: open ? 1 : 0, transition: `opacity ${open ? '.24s' : '.16s'} ${open ? EASE_OPEN : EASE_CLOSE}`
        }}
      />
      <nav
        ref={nav}
        aria-label="Views"
        data-open={open || undefined}
        data-dense={dense || undefined}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={(e) => { if ((e.target as HTMLElement).matches?.(':focus-visible')) { clear(); setOpen(true) } }}
        onBlur={(e) => { if (!nav.current?.contains(e.relatedTarget as Node)) setOpen(false) }}
        onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); (document.activeElement as HTMLElement | null)?.blur() } }}
        className="absolute inset-y-0 left-0 flex flex-col overflow-hidden"
        style={{
          width: open ? OPEN : RAIL, padding: `12px ${PAD}px`, background: T.rail,
          borderRight: `1px solid ${open ? alpha(T.text3, 30) : T.border}`,
          boxShadow: open ? `12px 0 40px -8px ${alpha('#000000', 45)}, 1px 0 0 ${alpha('#ffffff', 3)}` : 'none',
          borderRadius: open ? '0 14px 14px 0' : 0,
          transition: open
            ? `width .26s ${EASE_OPEN}, box-shadow .26s ${EASE_OPEN}, border-radius .26s ${EASE_OPEN}, border-color .26s`
            : `width .18s ${EASE_CLOSE}, box-shadow .18s ${EASE_CLOSE}, border-radius .18s ${EASE_CLOSE}, border-color .18s`
        }}
      >
        <div ref={list} className="flex flex-col flex-1 min-h-0 va-rail-list" style={{ gap: GAP, overflowY: 'auto', overflowX: 'hidden' }}>
          {items.map(row)}
          <div className="flex-1" style={{ minHeight: 8 }} />
          <div data-rail-sep aria-hidden style={{ height: 9, flexShrink: 0, display: 'flex', alignItems: 'flex-start' }}>
            <div style={{ height: 1, width: '100%', background: `linear-gradient(90deg, ${T.border}, transparent)` }} />
          </div>
          {row(footer, items.length)}
        </div>
      </nav>
    </div>
  )
}
