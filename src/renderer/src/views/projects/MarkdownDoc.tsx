/** A Markdown file shown as a formatted document: headings, lists, tables, quotes, images and syntax-coloured code. Read-only. */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { T, TERM, alpha } from '../../theme'
import { InlineDiagram } from '../../components/diagram/DiagramCard'
import { fenceFile, highlightRuns, type Run } from '../claude/highlightStatic'
import { parseBlocks, parseInline, resolveRelative, type Block, type Inline } from './markdownBlocks'

interface Ctx {
  /** The Markdown file's project-relative path, for resolving the links and pictures in it. */
  file: string
  imageUrl: (rel: string) => string
  openFile: (rel: string) => void
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const file = fenceFile(lang)
  const [runs, setRuns] = useState<Run[] | null>(null)
  useEffect(() => {
    let live = true
    setRuns(null)
    if (file) void highlightRuns(text, file).then((r) => live && setRuns(r), () => undefined)
    return () => { live = false }
  }, [file, text])
  return (
    <div className="rounded-lg overflow-hidden" style={{ border: `1px solid ${T.border}`, background: TERM.bg }}>
      {lang && <div className="px-3 py-1" style={{ color: TERM.dim, fontSize: 10.5, fontFamily: T.mono, borderBottom: `1px solid ${TERM.border}`, background: TERM.chrome }}>{lang}</div>}
      <pre className="va-scroll overflow-x-auto" style={{ margin: 0, padding: '10px 14px', fontSize: 12.5, lineHeight: 1.6, color: TERM.text, fontFamily: T.mono }}>
        <code>
          {runs
            ? runs.map((r, i) => (r.color || r.italic ? <span key={i} style={{ color: r.color, fontStyle: r.italic ? 'italic' : undefined }}>{r.text}</span> : <Fragment key={i}>{r.text}</Fragment>))
            : text}
        </code>
      </pre>
    </div>
  )
}

function Inlines({ nodes, ctx }: { nodes: Inline[]; ctx: Ctx }): ReactNode {
  return nodes.map((n, i) => {
    switch (n.t) {
      case 'text': return <Fragment key={i}>{n.v}</Fragment>
      case 'br': return <br key={i} />
      case 'code': return <code key={i} style={{ fontFamily: T.mono, fontSize: '0.9em', background: T.raised, color: T.claudeText, borderRadius: 4, padding: '1px 5px' }}>{n.v}</code>
      case 'b': return <b key={i} style={{ color: T.text, fontWeight: 600 }}><Inlines nodes={n.c} ctx={ctx} /></b>
      case 'i': return <i key={i}><Inlines nodes={n.c} ctx={ctx} /></i>
      case 'del': return <s key={i} style={{ color: T.text3 }}><Inlines nodes={n.c} ctx={ctx} /></s>
      case 'img': {
        const rel = resolveRelative(ctx.file, n.src)
        const src = rel ? ctx.imageUrl(rel) : /^https?:/i.test(n.src) ? n.src : null
        return src ? <img key={i} src={src} alt={n.alt} loading="lazy" style={{ maxWidth: '100%', borderRadius: 8, verticalAlign: 'middle' }} /> : <span key={i} style={{ color: T.text3 }}>[{n.alt || 'image'}]</span>
      }
      case 'a': {
        const rel = resolveRelative(ctx.file, n.href)
        return (
          <a
            key={i}
            href={n.href}
            title={n.href}
            onClick={(e) => {
              e.preventDefault()
              if (/^https?:/i.test(n.href)) void window.api.shell.open(n.href)
              else if (rel) ctx.openFile(rel)
            }}
            style={{ color: T.cyan, textDecoration: 'none', borderBottom: `1px solid ${alpha(T.cyan, 35)}`, cursor: 'pointer' }}
          >
            <Inlines nodes={n.c} ctx={ctx} />
          </a>
        )
      }
    }
  })
}

const text = (s: string, ctx: Ctx): ReactNode => <Inlines nodes={parseInline(s)} ctx={ctx} />

const HEAD: Record<number, { size: number; rule: boolean; color: string }> = {
  1: { size: 26, rule: true, color: T.text },
  2: { size: 20, rule: true, color: T.text },
  3: { size: 16.5, rule: false, color: T.text },
  4: { size: 14.5, rule: false, color: T.text },
  5: { size: 13.5, rule: false, color: T.text2 },
  6: { size: 13, rule: false, color: T.text3 }
}

function Blocks({ blocks, ctx, first }: { blocks: Block[]; ctx: Ctx; first?: boolean }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case 'heading': {
            const h = HEAD[b.level]!
            return (
              <div key={i} role="heading" aria-level={b.level} style={{ color: h.color, fontSize: h.size, fontWeight: 600, lineHeight: 1.3, marginTop: first && i === 0 ? 0 : b.level <= 2 ? 22 : 14, paddingBottom: h.rule ? 6 : 0, borderBottom: h.rule ? `1px solid ${T.border}` : undefined }}>
                {text(b.text, ctx)}
              </div>
            )
          }
          case 'para': return <p key={i} style={{ margin: 0 }}>{text(b.text, ctx)}</p>
          case 'hr': return <hr key={i} style={{ border: 'none', borderTop: `1px solid ${T.border}`, margin: '6px 0' }} />
          case 'code':
            return b.lang.toLowerCase() === 'mermaid' && b.text.trim() ? <InlineDiagram key={i} code={b.text} /> : <CodeBlock key={i} lang={b.lang} text={b.text} />
          case 'quote':
            return (
              <div key={i} className="flex flex-col gap-2" style={{ borderLeft: `3px solid ${alpha(T.cyan, 45)}`, paddingLeft: 14, color: T.text3 }}>
                <Blocks blocks={b.blocks} ctx={ctx} />
              </div>
            )
          case 'list':
            return (
              <div key={i} className="flex flex-col gap-1" role="list">
                {b.items.map((it, j) => (
                  <div key={j} role="listitem" className="flex gap-2" style={{ paddingLeft: it.depth * 20 }} data-task={it.task === null ? undefined : String(it.task)}>
                    {it.task !== null ? (
                      <span aria-hidden className="inline-flex items-center justify-center rounded" style={{ width: 15, height: 15, marginTop: 4, flexShrink: 0, border: `1px solid ${it.task ? T.green : T.text3}`, background: it.task ? T.green : 'transparent' }}>
                        {it.task && <Check size={11} style={{ color: T.bg }} />}
                      </span>
                    ) : (
                      <span style={{ color: T.text3, minWidth: it.marker ? 22 : 10, textAlign: it.marker ? 'right' : 'center', fontFamily: it.marker ? T.mono : undefined, fontSize: it.marker ? 12 : undefined }}>{it.marker ?? '•'}</span>
                    )}
                    <span className="min-w-0" style={{ textDecoration: it.task ? 'line-through' : undefined, color: it.task ? T.text3 : undefined }}>{text(it.text, ctx)}</span>
                  </div>
                ))}
              </div>
            )
          case 'table':
            return (
              <div key={i} className="va-scroll overflow-x-auto rounded-lg" style={{ border: `1px solid ${T.border}` }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12.5 }}>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j} style={{ textAlign: b.align[j] ?? 'left', padding: '7px 12px', background: T.raised, color: T.text, fontWeight: 600, borderBottom: `1px solid ${T.border}`, whiteSpace: 'nowrap' }}>{text(c, ctx)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, k) => (
                      <tr key={k} style={{ background: k % 2 ? alpha(T.raised, 40) : 'transparent' }}>
                        {r.map((c, j) => (
                          <td key={j} style={{ textAlign: b.align[j] ?? 'left', padding: '6px 12px', borderTop: k ? `1px solid ${T.border}` : undefined, verticalAlign: 'top' }}>{text(c, ctx)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
    </>
  )
}

export function MarkdownDoc({ source, file, imageUrl, openFile }: { source: string } & Ctx) {
  const blocks = useMemo(() => parseBlocks(source), [source])
  const ctx = useMemo<Ctx>(() => ({ file, imageUrl, openFile }), [file, imageUrl, openFile])
  return (
    <div className="flex flex-col gap-3" style={{ color: T.text2, fontSize: 13.5, lineHeight: 1.7, wordBreak: 'break-word' }}>
      <Blocks blocks={blocks} ctx={ctx} first />
    </div>
  )
}
