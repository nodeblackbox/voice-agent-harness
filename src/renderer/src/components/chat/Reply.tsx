import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react'
import { MessageCircleQuestion, Scissors } from 'lucide-react'
import type { ChatMessage } from '@shared/types'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'
import { plainInline, replyBlocks, segsIn, spanOffsets, splitBySentences, splitInterrupted, type ReplyBlock, type ReplySeg } from '../../lib/spoken'

/** How a stretch of reply text looks in each state. */
const SEG_STYLE: Record<ReplySeg['state'], CSSProperties | undefined> = {
  plain: undefined,
  spoken: undefined,
  current: { color: T.text, background: T.cyanTint, boxShadow: `inset 3px 0 0 ${T.cyan}`, paddingLeft: 4, marginLeft: -4, borderRadius: 3 },
  upcoming: { color: T.text3 },
  unspoken: { color: T.text3 }
}

/**
 * Where each part of the reply stands: spoken, being spoken, still to come; or, after the user cut in, heard and
 * never played. `cutAt` is where the cut fell. Null when the text can't be laid out by offset (the heard part was
 * only found after normalising spaces): the caller draws it plainly.
 */
function useSegs(m: ChatMessage): { segs: ReplySeg[]; cutAt?: number } | null {
  const live = useStore((s) => (s.speaking && s.speaking.turnId === m.turnId ? s.speaking.seq : null))
  const chunks = useStore((s) => s.chunkTexts[m.turnId])
  return useMemo(() => {
    const whole: ReplySeg[] = [{ start: 0, end: m.text.length, state: 'plain' }]
    if (m.interrupted) {
      const split = splitInterrupted(m.text, m.spokenText, m.unspokenText)
      if (!split) return { segs: whole }
      if (!m.text.startsWith(split.heard) || split.heard.length + split.rest.length !== m.text.length) return null
      const k = split.heard.length
      return { segs: [{ start: 0, end: k, state: 'plain' }, { start: k, end: m.text.length, state: 'unspoken' }], cutAt: k }
    }
    return { segs: spanOffsets(splitBySentences(m.text, chunks ?? [], live)) }
  }, [m.text, m.interrupted, m.spokenText, m.unspokenText, chunks, live])
}

const CutMark = () => (
  <span title="you cut in here" style={{ color: T.amber, margin: '0 4px', verticalAlign: 'middle', display: 'inline-flex' }}>
    <Scissors size={11} />
  </span>
)

/**
 * A reply laid out to be read: paragraphs, lists with their own indent, and the closing question set apart as the
 * thing to answer. The sentence being spoken is highlighted across all of it.
 */
export function ReplyBody({ m }: { m: ChatMessage }) {
  const laid = useSegs(m)
  const blocks = useMemo(() => replyBlocks(m.text, !m.streaming), [m.text, m.streaming])
  if (!m.text) return m.streaming ? <span style={{ color: T.text3 }}>…</span> : null

  if (!laid) {
    // the cut could not be placed by offset: heard, the mark, then the rest, as one paragraph
    const split = splitInterrupted(m.text, m.spokenText, m.unspokenText)
    return (
      <div style={{ whiteSpace: 'pre-wrap' }}>
        {split?.heard ?? m.text}
        {split && <CutMark />}
        {split && <span style={{ color: T.text3 }} title="generated but never spoken">{split.rest}</span>}
      </div>
    )
  }

  let cutShown = false
  const inside = (b: ReplyBlock, lastBlock: boolean): ReactNode => {
    const nodes: ReactNode[] = []
    for (const s of segsIn(laid.segs, b)) {
      if (s.state === 'unspoken' && !cutShown) {
        cutShown = true
        nodes.push(<CutMark key="cut" />)
      }
      nodes.push(
        <span key={s.start} style={SEG_STYLE[s.state]} title={s.state === 'unspoken' ? 'generated but never spoken' : undefined}>
          {plainInline(m.text.slice(s.start, s.end))}
        </span>
      )
    }
    if (lastBlock && m.streaming) nodes.push(<span key="caret" className="va-pulse" style={{ color: T.text3 }}>{' ▍'}</span>)
    return nodes
  }

  const out: ReactNode[] = []
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!
    const top = i === 0 ? 0 : 10
    if (b.kind === 'li') {
      // a run of items is one list
      const items: ReplyBlock[] = []
      while (i < blocks.length && blocks[i]!.kind === 'li') items.push(blocks[i++]!)
      i--
      out.push(
        <div key={b.start} role="list" className="flex flex-col" style={{ marginTop: top ? 6 : 0, gap: 5 }}>
          {items.map((it) => (
            <div key={it.start} role="listitem" className="flex" style={{ gap: 10 }}>
              <span aria-hidden style={{ width: 5, height: 5, borderRadius: 5, background: alpha(T.cyan, 70), flexShrink: 0, marginTop: 9 }} />
              <span style={{ minWidth: 0, whiteSpace: 'pre-wrap' }}>{inside(it, it === blocks.at(-1))}</span>
            </div>
          ))}
        </div>
      )
    } else if (b.kind === 'ask') {
      out.push(
        <div key={b.start} className="flex" style={{ marginTop: 12, paddingTop: 11, borderTop: `1px solid ${T.border}`, gap: 9, color: T.text }}>
          <MessageCircleQuestion size={14} aria-label="Question for you" style={{ color: T.cyan, flexShrink: 0, marginTop: 4 }} />
          <span style={{ minWidth: 0, whiteSpace: 'pre-wrap' }}>{inside(b, true)}</span>
        </div>
      )
    } else {
      out.push(
        <div key={b.start} style={{ marginTop: top, whiteSpace: 'pre-wrap' }}>
          {inside(b, i === blocks.length - 1)}
        </div>
      )
    }
  }
  return <Fragment>{out}</Fragment>
}
