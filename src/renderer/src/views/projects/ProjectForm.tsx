/** Add or edit a project: name, short description, folder, default style. */
import { useState } from 'react'
import { Check, FolderOpen, X } from 'lucide-react'
import { PROJECT_DESCRIPTION_MAX } from '@shared/types'
import { T } from '../../theme'
import { useStore } from '../../state/store'
import { Btn, Card, Select, TextInput } from '../../components/primitives'

export interface ProjectFormValue {
  id?: string
  name: string
  description: string
  path: string
  defaultStyleId: string
}

export function ProjectForm({ initial, onSave, onCancel }: { initial: ProjectFormValue; onSave: (f: ProjectFormValue) => void; onCancel: () => void }) {
  const styles = useStore((s) => s.styles)
  const [f, setF] = useState(initial)
  const options = [{ id: '', label: 'Inherit global style' }, ...styles.map((s) => ({ id: s.id, label: s.label }))]
  const browse = async () => {
    const picked = await window.api.claude.pickFolder()
    if (picked) setF((x) => ({ ...x, path: picked, name: x.name.trim() ? x.name : picked.split(/[\\/]/).filter(Boolean).pop() ?? '' }))
  }
  return (
    <Card>
      <div className="flex flex-col gap-2">
        <TextInput value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder="Project name" autoFocus />
        <TextInput value={f.description} onChange={(v) => setF({ ...f, description: v.slice(0, PROJECT_DESCRIPTION_MAX) })} placeholder="Short description (shown on the card)" />
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0">
            <TextInput value={f.path} onChange={(v) => setF({ ...f, path: v })} placeholder="Folder path (optional)" mono />
          </div>
          <Btn small icon={FolderOpen} onClick={() => void browse()}>
            Browse
          </Btn>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs" style={{ color: T.text3 }}>
            Default style
          </span>
          <Select value={f.defaultStyleId} onChange={(v) => setF({ ...f, defaultStyleId: v })} options={options} width={200} />
          <div className="flex-1" />
          <Btn small onClick={onCancel} icon={X}>
            Cancel
          </Btn>
          <Btn small primary disabled={!f.name.trim()} onClick={() => onSave(f)} icon={Check}>
            Save
          </Btn>
        </div>
      </div>
    </Card>
  )
}
