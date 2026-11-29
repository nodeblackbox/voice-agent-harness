/** Notes kept with a project. Ava reads and writes the same notes by voice (project_notes). */
import { useCallback, useEffect, useState } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import type { Project, ProjectNote } from '@shared/types'
import { T } from '../../theme'
import { useStore } from '../../state/store'
import { Btn, IconBtn } from '../../components/primitives'

const when = (t: number): string => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function Box({ value, onChange, placeholder, onSubmit }: { value: string; onChange: (v: string) => void; placeholder: string; onSubmit: () => void }) {
  return (
    <textarea
      value={value}
      autoFocus
      rows={3}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSubmit() }}
      className="rounded-lg px-2.5 py-1.5 text-sm w-full"
      style={{ color: T.text, background: T.bg, border: `1px solid ${T.border}`, resize: 'vertical', lineHeight: 1.5 }}
    />
  )
}

export function ProjectNotes({ project, onCount }: { project: Project; onCount?: (n: number) => void }) {
  const version = useStore((s) => s.projectsVersion)
  const [notes, setNotes] = useState<ProjectNote[] | null>(null)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null)

  const load = useCallback(async () => {
    const list = await window.api.projects.notes(project.id)
    setNotes(list)
    onCount?.(list.length)
  }, [project.id])
  useEffect(() => {
    setAdding(false)
    setEditing(null)
    setDraft('')
  }, [project.id])
  useEffect(() => void load(), [load, version])

  const add = async () => {
    if (!draft.trim()) return
    await window.api.projects.addNote(project.id, draft)
    setDraft('')
    setAdding(false)
    await load()
  }
  const saveEdit = async () => {
    if (!editing?.text.trim()) return
    await window.api.projects.updateNote(editing.id, editing.text)
    setEditing(null)
    await load()
  }
  const remove = async (id: number) => {
    await window.api.projects.deleteNote(id)
    await load()
  }

  return (
    <div className="flex flex-col gap-2">
      {notes?.length === 0 && !adding && (
        <div className="text-sm py-4" style={{ color: T.text3 }}>No notes yet. Add one here, or tell Ava to note something on this project.</div>
      )}
      {notes?.map((n) =>
        editing?.id === n.id ? (
          <div key={n.id} className="flex flex-col gap-2">
            <Box value={editing.text} onChange={(v) => setEditing({ id: n.id, text: v })} placeholder="Edit note" onSubmit={() => void saveEdit()} />
            <div className="flex gap-2 justify-end">
              <Btn small icon={X} onClick={() => setEditing(null)}>Cancel</Btn>
              <Btn small primary icon={Check} disabled={!editing.text.trim()} onClick={() => void saveEdit()}>Save</Btn>
            </div>
          </div>
        ) : (
          <div key={n.id} className="flex items-start gap-3 rounded-lg px-3 py-2.5" style={{ background: T.bg, border: `1px solid ${T.border}` }}>
            <div className="flex-1 min-w-0 flex flex-col gap-1">
              <div className="text-sm" style={{ color: T.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 }}>{n.text}</div>
              <div className="text-xs" style={{ color: T.text3 }}>{n.source === 'agent' ? 'Ava' : 'you'} · {when(n.updatedAt)}</div>
            </div>
            <div className="flex gap-0.5">
              <IconBtn icon={Pencil} label="Edit note" size={13} w={26} onClick={() => setEditing({ id: n.id, text: n.text })} />
              <IconBtn icon={Trash2} label="Delete note" size={13} w={26} onClick={() => void remove(n.id)} />
            </div>
          </div>
        )
      )}
      {adding ? (
        <div className="flex flex-col gap-2">
          <Box value={draft} onChange={setDraft} placeholder="Write a note (Ctrl+Enter to save)" onSubmit={() => void add()} />
          <div className="flex gap-2 justify-end">
            <Btn small icon={X} onClick={() => { setAdding(false); setDraft('') }}>Cancel</Btn>
            <Btn small primary icon={Check} disabled={!draft.trim()} onClick={() => void add()}>Add note</Btn>
          </div>
        </div>
      ) : (
        <div><Btn small icon={Plus} onClick={() => setAdding(true)}>Add note</Btn></div>
      )}
    </div>
  )
}
