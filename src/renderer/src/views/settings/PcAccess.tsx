import { useState } from 'react'
import { Folder, FolderOpen, FolderSearch, Lock, Plus, X } from 'lucide-react'
import type { ExploreRootNote, ExploreSettings } from '@shared/types'
import { T } from '../../theme'
import { useStore } from '../../state/store'
import { Btn, Card, IconBtn, Row, Tag, TextInput, Toggle } from '../../components/primitives'

const same = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()

/** One line on what a folder is; saved when the field is left or Enter is pressed. */
function About({ path, value, onSave }: { path: string; value: string; onSave: (about: string) => void }) {
  const [text, setText] = useState(value)
  const [shown, setShown] = useState(value)
  // a description saved elsewhere (by voice) replaces what is shown
  if (value !== shown) {
    setShown(value)
    setText(value)
  }
  const save = (): void => {
    const next = text.replace(/\s+/g, ' ').trim().slice(0, 140)
    if (next !== value) onSave(next)
    else if (next !== text) setText(next)
  }
  return (
    <input
      value={text}
      aria-label={`What ${path} is`}
      placeholder="What is this folder? (optional)"
      maxLength={140}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className="text-xs w-full bg-transparent outline-none pb-1.5"
      style={{ color: T.text2, paddingLeft: 21 }}
    />
  )
}

/**
 * Which folders the assistant's read-only pc_* tools may look in. The list is the fence: nothing outside it can
 * be listed, searched or read, and nothing anywhere can be changed.
 */
export function PcAccess() {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')
  if (!settings) return null
  const x: ExploreSettings = settings.explore ?? { enabled: false, roots: [], agent: true, edit: false, terminal: false }
  const name = settings.agentName || 'The assistant'
  const set = (patch: Partial<ExploreSettings>) => void updateSettings({ explore: { ...x, ...patch } })

  const notes = x.notes ?? []
  const noteOf = (p: string): ExploreRootNote | undefined => notes.find((n) => same(n.path, p))
  const describe = (p: string, about: string): void => {
    const old = noteOf(p)
    const next: ExploreRootNote = { path: p, ...(about ? { about } : {}), ...(old?.readOnly ? { readOnly: true } : {}) }
    const rest = notes.filter((n) => !same(n.path, p))
    set({ notes: next.about || next.readOnly ? [...rest, next] : rest })
  }

  const add = async (raw: string): Promise<void> => {
    const r = await window.api.explore.check(raw)
    if (!r.ok) return setError(r.error)
    if (x.roots.some((p) => same(p, r.path))) return setError(`${r.path} is already on the list.`)
    setError('')
    setTyped('')
    set({ roots: [...x.roots, r.path] })
  }
  const browse = async (): Promise<void> => {
    const picked = await window.api.explore.pickFolder()
    if (picked) await add(picked)
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 mb-1">
        <FolderSearch size={14} style={{ color: T.text2 }} />
        <span className="text-sm font-medium">PC access</span>
      </div>
      <Card pad={0}>
        <div className="px-4">
          <Row
            label={`Let ${name} look at your files`}
            sub="List a folder, find files and folders by name, read text files and search inside them. Only the folders below can be seen, and nothing can ever be deleted, moved or run. Every action is written to pc-actions.jsonl in the logs folder."
          >
            <Toggle on={x.enabled} onChange={(v) => set({ enabled: v })} />
          </Row>
          <Row
            label="Explorer"
            sub="Give it a goal (“find my lemon AI project on the D drive”) and it works by itself until it is done, trying other names, folders and searches inside files, within 12 steps and 45 seconds, then answers in a sentence or two. Off: the assistant makes each call itself and can only read."
          >
            <Toggle on={x.agent} onChange={(v) => set({ agent: v })} />
          </Row>
          <div style={{ opacity: x.enabled && x.agent ? 1 : 0.55 }}>
            <Row
              label="Explorer may edit files"
              sub="Only when you ask for a change: it replaces a piece of text inside an existing text file in an approved folder. It cannot create, delete, rename, move or empty a file, and a copy of the file as it was is kept first."
            >
              <Toggle on={!!x.edit} onChange={(v) => set({ edit: v })} />
            </Row>
            <Row
              label="Explorer may run read-only commands"
              sub="A fixed list: ls, dir, cat, type, head, tail, grep, findstr, find, wc, pwd, and git status, log, diff and branch. Everything else is refused, including anything that deletes, moves, installs or goes online, and any chaining (;, &&), redirection (>) or variables."
            >
              <Toggle on={!!x.terminal} onChange={(v) => set({ terminal: v })} />
            </Row>
          </div>
          <div className="py-3 flex flex-col gap-2" style={{ opacity: x.enabled ? 1 : 0.55 }}>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm">Approved folders</span>
              <span className="text-xs" style={{ color: T.text3, lineHeight: 1.4 }}>
                Everything inside an approved folder can be read, sub-folders included. Add a whole drive (D:\) or just your project folders, and say what each one is so {name} can tell them apart. You can also ask out loud (“get access to my job scraper folder”): {name} asks first, and a folder added that way is read-only.
              </span>
            </div>
            {x.roots.length === 0 ? (
              <div className="text-xs rounded-lg px-3 py-2" style={{ color: T.amber, background: T.amberTint }}>
                No folders approved, so {name} cannot see any files yet.
              </div>
            ) : (
              <ul className="flex flex-col gap-1" aria-label="Approved folders">
                {x.roots.map((p) => (
                  <li key={p} className="flex flex-col rounded-lg pl-3 pr-1" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
                    <div className="flex items-center gap-2">
                      <Folder size={13} style={{ color: T.text3, flexShrink: 0 }} />
                      <span className="text-xs truncate flex-1 py-1.5" style={{ fontFamily: T.mono, color: T.text2 }} title={p}>
                        {p}
                      </span>
                      {noteOf(p)?.readOnly && (
                        <span title="Approved by voice: it can be read but never edited, whatever the edit switch says. Remove it and add it here again to lift that.">
                          <Tag>
                            <Lock size={10} />
                            Read-only
                          </Tag>
                        </span>
                      )}
                      <IconBtn icon={X} label={`Remove ${p}`} size={13} w={26} onClick={() => set({ roots: x.roots.filter((r) => r !== p), notes: notes.filter((n) => !same(n.path, p)) })} />
                    </div>
                    <About path={p} value={noteOf(p)?.about ?? ''} onSave={(about) => describe(p, about)} />
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <TextInput
                value={typed}
                onChange={(v) => {
                  setTyped(v)
                  if (error) setError('')
                }}
                mono
                placeholder="D:\ or a full folder path"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && typed.trim()) void add(typed)
                }}
              />
              <Btn small primary icon={Plus} disabled={!typed.trim()} onClick={() => void add(typed)}>
                Add
              </Btn>
              <Btn small icon={FolderOpen} onClick={() => void browse()}>
                Browse…
              </Btn>
            </div>
            {error && (
              <span className="text-xs" role="alert" style={{ color: T.amber }}>
                {error}
              </span>
            )}
            <span className="text-xs" style={{ color: T.text3, lineHeight: 1.4 }}>
              Files that usually hold passwords or keys (.env, private keys, credential stores) are never opened, even inside an approved folder, and anything that looks like a key is masked before the assistant sees it.
            </span>
          </div>
        </div>
      </Card>
    </div>
  )
}
