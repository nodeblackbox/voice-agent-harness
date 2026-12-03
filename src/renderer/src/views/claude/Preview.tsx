/**
 * Live preview of what a session builds, from either source:
 *  - Files: an HTML page in its workspace, served over `ccws://` (so its own CSS, scripts and images load).
 *    Reloads by itself when Claude changes a file.
 *  - Address: an app running on this machine (a dev server on a port, e.g. http://localhost:5173). Addresses the
 *    session printed are offered; the dev server's own hot reload keeps it current.
 * Both run in a sandboxed frame: scripts run, but the page cannot reach the app, open windows, or navigate it.
 * The choice is remembered per session.
 */
import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, FileCode, Globe, Monitor, RefreshCw, Smartphone, Tablet, Zap } from 'lucide-react'
import type { CcFile } from '@shared/claude'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'
import { Btn } from '../../components/primitives'
import { ClaudeMark } from './ClaudeMark'
import { isHtml, localUrl, wsUrl } from './feed'

const DEVICES = [
  { id: 'desktop', icon: Monitor, width: 0, label: 'Desktop' },
  { id: 'tablet', icon: Tablet, width: 768, label: 'Tablet' },
  { id: 'phone', icon: Smartphone, width: 390, label: 'Phone' }
] as const

type Source = { kind: 'files' } | { kind: 'url'; url: string }
const KEY = (id: string) => `va.preview.${id}`

function loadSource(id: string): Source | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY(id)) ?? 'null') as Source | null
    return v && (v.kind === 'files' || (v.kind === 'url' && typeof v.url === 'string')) ? v : null
  } catch { return null }
}
function saveSource(id: string, s: Source): void {
  try { localStorage.setItem(KEY(id), JSON.stringify(s)) } catch { /* not kept */ }
}

/** The app itself, in development, is served from localhost too: never frame it inside itself. */
function isAppItself(url: string): boolean {
  try {
    const u = new URL(url)
    return location.protocol.startsWith('http') && u.port === location.port && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
  } catch { return false }
}

export function Preview({ id, files, page, onPage, pulse, detected = [] }: {
  id: string
  files: CcFile[] | null
  page: string | null
  onPage: (rel: string) => void
  pulse: number
  /** Local addresses the session printed, newest first. */
  detected?: string[]
}) {
  const pushToast = useStore((s) => s.pushToast)
  const pages = (files ?? []).filter((f) => !f.dir && isHtml(f.path)).map((f) => f.path)
  const current = page && pages.includes(page) ? page : (pages.find((p) => /(^|\/)index\.html?$/i.test(p)) ?? pages[0] ?? null)
  const [chosen, setChosen] = useState<Source | null>(() => loadSource(id))
  useEffect(() => setChosen(loadSource(id)), [id])
  // asking for a page from the file menu means "show me the files"
  useEffect(() => { if (page) setChosen({ kind: 'files' }) }, [page])
  // what to show when nothing was chosen: its HTML page, else the address it printed
  const source: Source | null = useMemo(() => {
    if (chosen) return chosen
    if (current) return { kind: 'files' }
    if (detected[0]) return { kind: 'url', url: detected[0] }
    return null
  }, [chosen, current, detected])
  const pick = (s: Source) => { setChosen(s); saveSource(id, s) }

  const [device, setDevice] = useState<(typeof DEVICES)[number]['id']>('desktop')
  const [live, setLive] = useState(true)
  const [nonce, setNonce] = useState(0)
  const [address, setAddress] = useState('')
  useEffect(() => setAddress(source?.kind === 'url' ? source.url : ''), [source])
  // a change in the workspace (pulse) reloads a workspace page while live (a dev server reloads itself)
  useEffect(() => {
    if (!live || source?.kind !== 'files') return
    const t = setTimeout(() => setNonce((n) => n + 1), 900)
    return () => clearTimeout(t)
  }, [pulse, live, source?.kind])

  const go = (raw: string) => {
    const u = localUrl(raw)
    if (!u) return pushToast('error', 'The preview opens apps on this computer only: a port (3000) or a localhost address.')
    if (isAppItself(u)) return pushToast('error', 'That is this app itself.')
    pick({ kind: 'url', url: u })
    setNonce((n) => n + 1)
  }
  const chips = detected.filter((d) => !(source?.kind === 'url' && source.url === d))
  const urlForm = (autoFocus = false) => (
    <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); go(address) }}>
      <input
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        placeholder="localhost:3000"
        aria-label="Address to preview"
        autoFocus={autoFocus}
        className="text-xs rounded-lg px-2.5 py-1.5"
        style={{ width: 220, background: T.bg, color: T.text, border: `1px solid ${T.border}`, fontFamily: T.mono }}
      />
      <Btn small type="submit" icon={Globe}>Open</Btn>
    </form>
  )
  const chipRow = chips.length > 0 && (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span className="text-xs" style={{ color: T.text3 }}>Seen in its output:</span>
      {chips.map((u) => (
        <button key={u} type="button" onClick={() => go(u)} className="text-xs rounded-full px-2 py-0.5" style={{ cursor: 'pointer', fontFamily: T.mono, color: T.cyan, background: alpha(T.cyan, 8), border: `1px solid ${alpha(T.cyan, 25)}` }}>
          {u.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </button>
      ))}
    </div>
  )

  if (!source || (source.kind === 'files' && !current)) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center" style={{ color: T.text3 }}>
        <ClaudeMark size={36} />
        <div className="text-sm">Nothing to preview yet.</div>
        <div className="text-xs" style={{ maxWidth: 440, lineHeight: 1.5 }}>
          Web pages it builds in its folder (e.g. “make a landing page in index.html”) show up here live. For an app that runs on a port, open its address:
        </div>
        {urlForm()}
        {chipRow}
      </div>
    )
  }

  const width = DEVICES.find((d) => d.id === device)!.width
  const src = source.kind === 'files' ? `${wsUrl(id, current!)}?v=${nonce}` : source.url
  const openOutside = async () => {
    if (source.kind === 'url') return void window.api.shell.open(source.url)
    const r = await window.api.claude.open(id, current!, 'default')
    if (!r.ok) pushToast('error', r.error)
  }
  const seg = (on: boolean) => ({ background: on ? T.raised : 'transparent', color: on ? T.text : T.text3, cursor: 'pointer' })
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex items-center gap-2 px-4 py-2 flex-wrap" style={{ borderBottom: `1px solid ${T.border}` }}>
        <div role="radiogroup" aria-label="Preview source" className="flex rounded-lg overflow-hidden" style={{ border: `1px solid ${T.border}` }}>
          <button type="button" role="radio" aria-checked={source.kind === 'files'} disabled={!current} title={current ? 'A web page in its folder' : 'No HTML page in its folder'} onClick={() => pick({ kind: 'files' })} className="px-2 py-1 text-xs inline-flex items-center gap-1" style={{ ...seg(source.kind === 'files'), opacity: current ? 1 : 0.45 }}>
            <FileCode size={12} /> Files
          </button>
          <button type="button" role="radio" aria-checked={source.kind === 'url'} title="An app running on a port" onClick={() => source.kind !== 'url' && pick({ kind: 'url', url: detected[0] ?? 'http://localhost:3000/' })} className="px-2 py-1 text-xs inline-flex items-center gap-1" style={seg(source.kind === 'url')}>
            <Globe size={12} /> Address
          </button>
        </div>
        {source.kind === 'files' ? (
          <div className="flex items-center flex-1 min-w-0 gap-2 rounded-lg px-2.5 py-1" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
            <span style={{ width: 7, height: 7, borderRadius: 7, background: live ? T.green : T.text3 }} className={live ? 'va-pulse' : undefined} />
            {pages.length > 1 ? (
              <select value={current!} onChange={(e) => onPage(e.target.value)} className="flex-1 text-xs" style={{ background: 'transparent', color: T.text2, border: 'none', fontFamily: T.mono }}>
                {pages.map((p) => <option key={p} value={p} style={{ background: T.surface }}>{p}</option>)}
              </select>
            ) : (
              <span className="text-xs truncate flex-1" style={{ color: T.text2, fontFamily: T.mono }}>{current}</span>
            )}
          </div>
        ) : (
          <form className="flex items-center flex-1 min-w-0 gap-2 rounded-lg px-2.5 py-1" style={{ background: T.bg, border: `1px solid ${T.border}` }} onSubmit={(e) => { e.preventDefault(); go(address) }}>
            <Globe size={12} style={{ color: T.cyan, flexShrink: 0 }} />
            <input value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Address to preview" placeholder="localhost:3000" className="flex-1 min-w-0 text-xs" style={{ background: 'transparent', color: T.text, border: 'none', fontFamily: T.mono, outline: 'none' }} />
          </form>
        )}
        <div className="flex rounded-lg overflow-hidden" style={{ border: `1px solid ${T.border}` }}>
          {DEVICES.map((d) => (
            <button key={d.id} type="button" title={d.label} aria-label={d.label} onClick={() => setDevice(d.id)} className="px-2 py-1" style={seg(device === d.id)}>
              <d.icon size={13} />
            </button>
          ))}
        </div>
        {source.kind === 'files' && <Btn small icon={Zap} onClick={() => setLive(!live)}>{live ? 'Live' : 'Paused'}</Btn>}
        <Btn small icon={RefreshCw} onClick={() => setNonce((n) => n + 1)}>Reload</Btn>
        <Btn small icon={ExternalLink} onClick={() => void openOutside()}>Browser</Btn>
      </div>
      {source.kind === 'url' && chipRow && <div className="px-4 py-1.5" style={{ borderBottom: `1px solid ${T.border}` }}>{chipRow}</div>}
      <div className="flex-1 min-h-0 flex justify-center p-3" style={{ background: `radial-gradient(ellipse at top, ${T.raised}, ${T.bg} 70%)` }}>
        <iframe
          key={`${src}-${nonce}`}
          title="Preview"
          src={src}
          // a local app is its own origin (another port), so it may keep its storage and cookies; a workspace file may not
          sandbox={source.kind === 'url' ? 'allow-scripts allow-forms allow-pointer-lock allow-same-origin' : 'allow-scripts allow-forms allow-pointer-lock'}
          className="va-fade"
          style={{ width: width || '100%', maxWidth: '100%', height: '100%', border: `1px solid ${T.border}`, borderRadius: width ? 18 : 10, background: '#fff', boxShadow: `0 20px 60px ${T.shadow}` }}
        />
      </div>
    </div>
  )
}
