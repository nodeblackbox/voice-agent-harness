/** A project's notes: paragraphs, bullet points and todos with checkboxes, all editable by hand. Ava reads and writes the same entries by voice. */
import { useCallback, useEffect, useState } from 'react'
import { Check, ListTodo, List, Pencil, Plus, StickyNote, Trash2, X, type LucideIcon } from 'lucide-react'
import { PROJECT_NOTE_KINDS, type Project, type ProjectNote, type ProjectNoteKind } from '@shared/types'
import { notesSummary } from '@shared/projects'
import { T } from '../../theme'
import { useStore } from '../../state/store'
import { Btn, IconBtn } from '../../components/primitives'

const KIND: Record<ProjectNoteKind, { label: string; icon: LucideIcon; hint: string }> = {
  note: { label: 'Note', icon: StickyNote, hint: 'Write a note (Ctrl+Enter to add)' },
  bullet: { label: 'Bullet', icon: List, hint: 'Add a bullet point (Enter to add)' },
  todo: { label: 'Todo', icon: ListTodo, hint: 'Add a todo (Enter to add)' }
}

const when = (t: number): string => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function KindPicker({ value, onChange }: { value: ProjectNoteKind; onChange: (k: ProjectNoteKind) => void }) {
  return (
    <div className="inline-flex rounded-lg overflow-hidden" role="group" aria-label="Entry type" style={{ border: `1px solid ${T.border}` }}>
      {PROJECT_NOTE_KINDS.map((k) => {
        const Icon = KIND[k].icon
        return (
          <button
            key={k}
            type="button"
            onClick={() => onChange(k)}
            aria-pressed={value === k}
            className="inline-flex items-center gap-1 text-xs px-2 py-1"
            style={{ cursor: 'pointer', background: value === k ? T.raised : 'transparent', color: value === k ? T.text : T.text3 }}
          >
            <Icon size={12} />
            {KIND[k].label}
          </button>
        )
      })}
    </div>
  )
}

function Box({ value, onChange, placeholder, kind, onSubmit, onCancel, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; kind: ProjectNoteKind; onSubmit: () => void; onCancel?: () => void; autoFocus?: boolean }) {
  return (
    <textarea
      value={value}
      autoFocus={autoFocus}
      rows={kind === 'note' ? 3 : 1}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && onCancel) onCancel()
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (kind !== 'note' && !e.shiftKey))) {
          e.preventDefault()
          onSubmit()
        }
      }}
      className="rounded-lg px-2.5 py-1.5 text-sm w-full"
      style={{ color: T.text, background: T.bg, border: `1px solid ${T.border}`, resize: 'vertical', lineHeight: 1.5 }}
    />
  )
}

function Entry({ n, onToggle, onEdit, onDelete }: { n: ProjectNote; onToggle: () => void; onEdit: () => void; onDelete: () => void }) {
  const text = (
    <span className="text-sm" style={{ color: n.kind === 'todo' && n.done ? T.text3 : T.text, textDecoration: n.kind === 'todo' && n.done ? 'line-through' : undefined, whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 }}>
      {n.text}
    </span>
  )
  return (
    <div className="group flex items-start gap-3 rounded-lg px-3 py-2" style={{ background: T.bg, border: `1px solid ${T.border}` }} data-kind={n.kind}>
      {n.kind === 'todo' && <input type="checkbox" checked={n.done} onChange={onToggle} aria-label={`Mark done: ${n.text}`} style={{ marginTop: 4, cursor: 'pointer', accentColor: T.cyan }} />}
      {n.kind === 'bullet' && <span aria-hidden style={{ color: T.text3, lineHeight: 1.5, marginTop: 1 }}>•</span>}
      <div className="flex-1 min-w-0 flex flex-col gap-0.5" onDoubleClick={onEdit}>
        {text}
        <span className="text-xs" style={{ color: T.text3, fontSize: 10.5 }}>
          {n.source === 'agent' ? 'Ava' : 'you'} · {when(n.updatedAt)}
        </span>
      </div>
      <div className="flex gap-0.5">
        <IconBtn icon={Pencil} label="Edit entry" size={13} w={26} onClick={onEdit} />
        <IconBtn icon={Trash2} label="Delete entry" size={13} w={26} onClick={onDelete} />
      </div>
    </div>
  )
}

export function ProjectNotes({ project, onCount }: { project: Project; onCount?: (n: number) => void }) {
  const version = useStore((s) => s.projectsVersion)
  const [notes, setNotes] = useState<ProjectNote[] | null>(null)
  const [draft, setDraft] = useState('')
  const [kind, setKind] = useState<ProjectNoteKind>('note')
  const [editing, setEditing] = useState<{ id: number; text: string; kind: ProjectNoteKind } | null>(null)

  const load = useCallback(async () => {
    const list = await window.api.projects.notes(project.id)
    setNotes(list)
    onCount?.(list.length)
  }, [project.id])
  useEffect(() => {
    setNotes(null)
    setEditing(null)
    setDraft('')
  }, [project.id])
  useEffect(() => void load(), [load, version])

  const add = async () => {
    if (!draft.trim()) return
    await window.api.projects.addNote(project.id, draft, kind)
    setDraft('')
    await load()
  }
  const saveEdit = async () => {
    if (!editing?.text.trim()) return
    await window.api.projects.updateNote(editing.id, { text: editing.text, kind: editing.kind })
    setEditing(null)
    await load()
  }
  const toggle = async (n: ProjectNote) => {
    await window.api.projects.updateNote(n.id, { done: !n.done })
    await load()
  }
  const remove = async (id: number) => {
    await window.api.projects.deleteNote(id)
    await load()
  }

  return (
    <div className="flex flex-col gap-2">
      {notes && notes.length > 0 && (
        <div className="text-xs px-1" style={{ color: T.text3 }}>
          {notesSummary(notes)}
        </div>
      )}
      {notes?.length === 0 && <div className="text-sm py-3" style={{ color: T.text3 }}>No notes yet. Add a note, a bullet or a todo below, or tell Ava to note something on this project.</div>}
      {notes?.map((n) =>
        editing?.id === n.id ? (
          <div key={n.id} className="flex flex-col gap-2 rounded-lg p-2" style={{ border: `1px solid ${T.border}` }}>
            <KindPicker value={editing.kind} onChange={(k) => setEditing({ ...editing, kind: k })} />
            <Box autoFocus value={editing.text} kind={editing.kind} onChange={(v) => setEditing({ ...editing, text: v })} placeholder="Edit entry" onSubmit={() => void saveEdit()} onCancel={() => setEditing(null)} />
            <div className="flex gap-2 justify-end">
              <Btn small icon={X} onClick={() => setEditing(null)}>
                Cancel
              </Btn>
              <Btn small primary icon={Check} disabled={!editing.text.trim()} onClick={() => void saveEdit()}>
                Save
              </Btn>
            </div>
          </div>
        ) : (
          <Entry key={n.id} n={n} onToggle={() => void toggle(n)} onEdit={() => setEditing({ id: n.id, text: n.text, kind: n.kind })} onDelete={() => void remove(n.id)} />
        )
      )}
      <div className="flex flex-col gap-2 pt-2" style={{ borderTop: notes?.length ? `1px solid ${T.border}` : undefined }}>
        <KindPicker value={kind} onChange={setKind} />
        <Box value={draft} kind={kind} onChange={setDraft} placeholder={KIND[kind].hint} onSubmit={() => void add()} />
        <div>
          <Btn small primary icon={Plus} disabled={!draft.trim()} onClick={() => void add()}>
            Add {KIND[kind].label.toLowerCase()}
          </Btn>
        </div>
      </div>
    </div>
  )
}
