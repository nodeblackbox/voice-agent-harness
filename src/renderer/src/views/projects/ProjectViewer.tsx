/**
 * One file of a project, read-only: Markdown as a formatted document (with a switch to the raw text), code with syntax
 * colours, plain text as monospaced text, pictures and videos inline. Binary files and very large ones are reported, not loaded.
 */
import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { Eye, FileCode2, FileQuestion } from 'lucide-react'
import type { CcFileContent } from '@shared/claude'
import { projectFileUrl } from '@shared/projects'
import { T, TERM } from '../../theme'
import { ext, fmtBytes, isAudio, isMedia, isPdf } from '../claude/feed'
import { AudioPreview } from './AudioPreview'
import { languageLabel } from '../claude/languages'
import { MediaView } from '../claude/Media'
import type { EditorStatus } from '../claude/CodeEditor'
import { MarkdownDoc } from './MarkdownDoc'

const CodeEditor = lazy(() => import('../claude/CodeEditor'))

const PROSE = new Set(['md', 'markdown', 'mdx', 'txt', 'log', 'rst'])

export function ProjectViewer({ projectId, rel, size, mtime, onOpenFile }: { projectId: string; rel: string; size: number; mtime: number; onOpenFile: (rel: string) => void }) {
  const [content, setContent] = useState<CcFileContent | { error: string } | null>(null)
  const [raw, setRaw] = useState(false)
  const [status, setStatus] = useState<EditorStatus | null>(null)
  const media = isMedia(rel) || isPdf(rel)
  const md = ['md', 'markdown', 'mdx'].includes(ext(rel))

  useEffect(() => {
    let live = true
    setContent(null)
    setStatus(null)
    setRaw(false)
    // pictures and videos are streamed by the main process; their bytes are never read into the window
    if (media) return
    void window.api.projects.read(projectId, rel).then(
      (c) => live && setContent(c),
      () => live && setContent({ error: 'Could not read this file.' })
    )
    return () => { live = false }
  }, [projectId, rel, mtime, media])

  const imageUrl = useCallback((r: string) => projectFileUrl(projectId, r), [projectId])
  const text = content && 'kind' in content && content.kind === 'text' ? content : null
  const rendered = md && !raw

  return (
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: `1px solid ${T.border}` }}>
        <span className="text-xs truncate flex-1" style={{ fontFamily: T.mono }} title={rel}>
          {rel.split('/').map((p, i, a) => (
            <span key={i}>
              {i > 0 && <span style={{ color: T.text3 }}> / </span>}
              <span style={{ color: i === a.length - 1 ? T.text : T.text2 }}>{p}</span>
            </span>
          ))}
        </span>
        <span className="text-xs" style={{ color: T.text3 }}>{fmtBytes(size)}</span>
        {md && text && (
          <span className="inline-flex rounded-md overflow-hidden" role="group" aria-label="Markdown view" style={{ border: `1px solid ${T.border}` }}>
            {([['Rendered', Eye, false], ['Raw', FileCode2, true]] as const).map(([label, Icon, isRaw]) => (
              <button
                key={label}
                type="button"
                aria-pressed={raw === isRaw}
                onClick={() => setRaw(isRaw)}
                className="inline-flex items-center gap-1 text-xs px-2 py-1"
                style={{ cursor: 'pointer', color: raw === isRaw ? T.text : T.text3, background: raw === isRaw ? T.raised : 'transparent' }}
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </span>
        )}
      </div>

      {media ? (
        <div className="flex-1 min-h-0 flex flex-col p-4">
          {isAudio(rel) ? (
            <AudioPreview src={`${projectFileUrl(projectId, rel)}?v=${mtime}`} name={rel.split('/').pop() ?? rel} size={size} />
          ) : (
            <MediaView id={projectId} rel={rel} mtime={mtime} size={size} url={projectFileUrl(projectId, rel)} />
          )}
        </div>
      ) : !content ? (
        <div className="flex-1 p-4 text-xs" style={{ color: T.text3 }}>Reading…</div>
      ) : 'error' in content ? (
        <div className="flex-1 p-4 text-xs" style={{ color: T.red }}>{content.error}</div>
      ) : content.kind === 'binary' ? (
        <div className="flex-1 flex flex-col gap-2 items-center justify-center" style={{ color: T.text3 }}>
          <FileQuestion size={30} style={{ opacity: 0.5 }} />
          <div className="text-sm">Binary file, {fmtBytes(content.size)}. Not shown here.</div>
        </div>
      ) : rendered ? (
        <div className="va-scroll flex-1 overflow-auto px-6 py-5">
          <div style={{ maxWidth: 820 }}>
            <MarkdownDoc source={content.text} file={rel} imageUrl={imageUrl} openFile={onOpenFile} />
            {content.truncated && <TruncatedNote size={content.size} />}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 min-h-0" style={{ background: TERM.bg }}>
            <Suspense fallback={<div className="p-4 text-xs" style={{ color: TERM.dim }}>Loading…</div>}>
              <CodeEditor key={`${rel}:${md}`} path={rel} value={content.text} readOnly wrap={PROSE.has(ext(rel))} onStatus={setStatus} />
            </Suspense>
          </div>
          <div className="flex items-center gap-3 px-4 text-xs" style={{ height: 26, flexShrink: 0, borderTop: `1px solid ${TERM.border}`, background: TERM.chrome, color: TERM.dim, fontFamily: T.mono, fontSize: 11 }}>
            {status && <span>{status.lines} lines</span>}
            <span>{languageLabel(rel)}</span>
            <span className="ml-auto" style={{ color: content.truncated ? T.amber : TERM.dim }}>
              {content.truncated ? `Showing the first part of a ${fmtBytes(content.size)} file · read only` : 'Read only'}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

function TruncatedNote({ size }: { size: number }) {
  return <div className="text-xs mt-4" style={{ color: T.amber }}>Showing the first part of a {fmtBytes(size)} file.</div>
}
