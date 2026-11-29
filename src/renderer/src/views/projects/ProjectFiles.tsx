/** A project's folder like a file explorer: a tree on the left, the selected file read-only on the right. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronRight, Code2, File, Folder, FolderOpen, RefreshCw, Search } from 'lucide-react'
import type { CcFile, CcFileContent } from '@shared/claude'
import type { Project } from '@shared/types'
import { T, alpha } from '../../theme'
import { useStore } from '../../state/store'
import { Btn } from '../../components/primitives'
import { buildTree, fmtBytes, type TreeNode } from '../claude/feed'

function Row({ node, depth, open, toggle, selected, select }: { node: TreeNode; depth: number; open: Set<string>; toggle: (p: string) => void; selected: string | null; select: (p: string) => void }) {
  const isOpen = open.has(node.path)
  const Icon = node.dir ? (isOpen ? FolderOpen : Folder) : File
  const active = selected === node.path
  return (
    <div>
      <button
        type="button"
        onClick={() => (node.dir ? toggle(node.path) : select(node.path))}
        className="va-tree-row w-full flex items-center gap-1.5 text-left rounded-md"
        title={node.path}
        style={{ paddingLeft: 6, paddingRight: 8, height: 26, cursor: 'pointer', fontSize: 12.5, background: active ? alpha(T.cyan, 12) : 'transparent', boxShadow: active ? `inset 2px 0 0 ${T.cyan}` : undefined }}
      >
        <ChevronRight size={12} style={{ color: T.text3, flexShrink: 0, opacity: node.dir ? 1 : 0, transform: isOpen ? 'rotate(90deg)' : undefined, transition: 'transform .15s ease' }} />
        <Icon size={14} style={{ color: node.dir ? T.steel : T.text3, flexShrink: 0 }} />
        <span className="truncate flex-1" style={{ color: node.skipped ? T.text3 : active ? T.text : T.text2, fontStyle: node.skipped ? 'italic' : undefined }}>{node.name}</span>
        {!node.dir && <span style={{ color: T.text3, fontSize: 10.5, fontFamily: T.mono }}>{fmtBytes(node.size)}</span>}
      </button>
      {node.dir && isOpen && (
        <div style={{ marginLeft: 12, paddingLeft: 6, borderLeft: `1px solid ${T.treeGuide}` }}>
          {node.children.map((c) => <Row key={c.path} node={c} depth={depth + 1} open={open} toggle={toggle} selected={selected} select={select} />)}
          {node.skipped && <div className="text-xs py-1 pl-6" style={{ color: T.text3 }}>not listed (dependencies)</div>}
          {!node.skipped && node.children.length === 0 && <div className="text-xs py-1 pl-6" style={{ color: T.text3 }}>empty</div>}
        </div>
      )}
    </div>
  )
}

export function ProjectFiles({ project }: { project: Project }) {
  const version = useStore((s) => s.projectsVersion)
  const [files, setFiles] = useState<CcFile[] | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [content, setContent] = useState<CcFileContent | { error: string } | null>(null)
  const [filter, setFilter] = useState('')
  const pushToast = useStore((s) => s.pushToast)

  const refresh = useCallback(async () => {
    try {
      setFiles(await window.api.projects.files(project.id))
    } catch {
      setFiles([])
    }
  }, [project.id, project.path])
  useEffect(() => {
    setFiles(null)
    setSelected(null)
    setContent(null)
    setOpen(new Set())
    setFilter('')
  }, [project.id])
  useEffect(() => void refresh(), [refresh, version])
  // a small tree opens its top folders so it reads at a glance
  useEffect(() => {
    if (files && files.length <= 200) setOpen((o) => (o.size ? o : new Set(files.filter((f) => f.dir && !f.skipped && f.path.split('/').length <= 1).map((f) => f.path))))
  }, [files])
  useEffect(() => {
    if (!selected) return setContent(null)
    let live = true
    setContent(null)
    void window.api.projects.read(project.id, selected).then((c) => live && setContent(c))
    return () => { live = false }
  }, [project.id, selected])

  const shown = useMemo(() => {
    const list = files ?? []
    const q = filter.trim().toLowerCase()
    if (!q) return list
    const keep = new Set<string>()
    for (const f of list) if (!f.dir && f.path.toLowerCase().includes(q)) {
      keep.add(f.path)
      for (let p = f.path; p.includes('/'); ) { p = p.slice(0, p.lastIndexOf('/')); keep.add(p) }
    }
    return list.filter((f) => keep.has(f.path))
  }, [files, filter])
  const tree = useMemo(() => buildTree(shown), [shown])
  const openSet = filter.trim() ? new Set(shown.filter((f) => f.dir).map((f) => f.path)) : open
  const toggle = (p: string) => setOpen((o) => { const n = new Set(o); if (n.has(p)) n.delete(p); else n.add(p); return n })

  const openInCode = async () => {
    const r = await window.api.projects.openInCode(project.id)
    if (!r.ok) pushToast('warn', r.error)
  }

  if (!project.path) return <div className="text-sm p-6" style={{ color: T.text3 }}>This project has no folder. Edit it and add one to browse its files here.</div>
  const fileCount = (files ?? []).filter((f) => !f.dir).length
  const text = content && 'kind' in content && content.kind === 'text' ? content : null
  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
    <div className="flex items-center gap-2">
      <span className="text-xs truncate flex-1" title={project.path} style={{ color: T.text3, fontFamily: T.mono }}>{project.path}</span>
      <Btn small icon={Code2} onClick={() => void openInCode()}>Open in VS Code</Btn>
    </div>
    <div className="flex flex-1 min-h-0" style={{ minHeight: 360, border: `1px solid ${T.border}`, borderRadius: 12, overflow: 'hidden' }}>
      <div className="flex flex-col" style={{ width: 280, borderRight: `1px solid ${T.border}`, background: T.rail, flexShrink: 0 }}>
        <div className="px-2.5 py-2 flex items-center gap-1.5" style={{ borderBottom: `1px solid ${T.border}` }}>
          <Search size={12} style={{ color: T.text3 }} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files" aria-label="Filter files" className="flex-1 text-xs" style={{ background: 'transparent', color: T.text, border: 'none' }} />
          <span className="text-xs" style={{ color: T.text3, fontSize: 10.5 }}>{files ? fileCount : ''}</span>
          <button type="button" onClick={() => void refresh()} aria-label="Refresh files" title="Refresh" className="rounded-md p-1" style={{ color: T.text3, cursor: 'pointer', background: 'transparent' }}>
            <RefreshCw size={12} />
          </button>
        </div>
        <div className="va-scroll flex-1 overflow-y-auto p-1.5">
          {files === null && <div className="text-xs p-3" style={{ color: T.text3 }}>Reading…</div>}
          {files?.length === 0 && <div className="text-xs p-3" style={{ color: T.text3 }}>Nothing here, or the folder is not reachable.</div>}
          {filter.trim() && files && files.length > 0 && shown.length === 0 && <div className="text-xs p-3" style={{ color: T.text3 }}>No file matches “{filter}”.</div>}
          {tree.map((n) => <Row key={n.path} node={n} depth={0} open={openSet} toggle={toggle} selected={selected} select={setSelected} />)}
        </div>
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        {!selected && <div className="flex-1 flex items-center justify-center text-sm" style={{ color: T.text3 }}>Pick a file to look inside.</div>}
        {selected && (
          <>
            <div className="px-3 py-2 text-xs truncate" style={{ color: T.text2, fontFamily: T.mono, borderBottom: `1px solid ${T.border}` }}>{selected}</div>
            <div className="va-scroll flex-1 overflow-auto">
              {content === null && <div className="text-xs p-3" style={{ color: T.text3 }}>Reading…</div>}
              {content && 'error' in content && <div className="text-xs p-3" style={{ color: T.red }}>{content.error}</div>}
              {content && 'kind' in content && content.kind === 'binary' && <div className="text-xs p-3" style={{ color: T.text3 }}>Binary file, {fmtBytes(content.size)}. Not shown here.</div>}
              {text && (
                <>
                  <pre className="text-xs p-3" style={{ margin: 0, color: T.text, fontFamily: T.mono, whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 }}>{text.text}</pre>
                  {text.truncated && <div className="text-xs px-3 pb-3" style={{ color: T.amber }}>Showing the first part of a {fmtBytes(text.size)} file.</div>}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
    </div>
  )
}
