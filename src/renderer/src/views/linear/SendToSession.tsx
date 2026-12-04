// Hand an issue to a Claude Code session from its panel: pick a session (or start one in a project folder), add
// anything the card does not say, send. The card then moves by itself: In Progress now, In Review when checked.
import { useMemo, useState } from 'react'
import { Bot, Send } from 'lucide-react'
import type { LinearIssueDetail, LinearJob } from '@shared/linear'
import { useStore } from '../../state/store'
import { T, alpha } from '../../theme'
import { Btn, SectionTitle, Select } from '../../components/primitives'

const NEW = '__new__'
const SANDBOX = '__sandbox__'

export function SendToSession({ issue, job, onSent }: { issue: LinearIssueDetail; job?: LinearJob; onSent: () => void }) {
  const sessions = useStore((s) => s.claudeSessions)
  const projects = useStore((s) => s.projects)
  const pushToast = useStore((s) => s.pushToast)
  const folders = useMemo(() => projects.filter((p) => p.path), [projects])
  const [target, setTarget] = useState<string>(sessions[0]?.id ?? NEW)
  const [name, setName] = useState(issue.identifier)
  const [folder, setFolder] = useState<string>(folders[0]?.path ?? SANDBOX)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const send = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const r = await window.api.linear.send({
        issue: issue.identifier,
        note,
        ...(target === NEW ? { start: { name: name.trim() || issue.identifier, folder: folder === SANDBOX ? undefined : folder } } : { sessionId: target })
      })
      if (!r.ok) setError(r.error)
      else {
        pushToast('info', `${issue.identifier} ${r.queued ? 'queued for' : 'sent to'} ${r.session.name}`)
        setNote('')
        onSent()
      }
    } catch (e) {
      setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  const input = { background: T.bg, color: T.text, border: `1px solid ${T.border}`, fontFamily: 'inherit' } as const
  return (
    <div className="flex flex-col gap-2 rounded-lg" style={{ padding: 12, background: alpha(T.claude, 6), border: `1px solid ${alpha(T.claude, 28)}` }}>
      <div className="flex items-center gap-2">
        <Bot size={14} style={{ color: T.claude }} />
        <SectionTitle>Send to a Claude Code session</SectionTitle>
      </div>
      {job && (
        <div className="text-xs inline-flex items-center gap-1.5" style={{ color: T.claudeText }}>
          <span className="va-pulse" style={{ width: 6, height: 6, borderRadius: '50%', background: T.claude }} />
          {job.session} is working on this now.
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <Select
          value={target}
          width={target === NEW ? 150 : 250}
          options={[...sessions.map((s) => ({ id: s.id, label: `${s.name}${s.status === 'running' ? ' (busy: it queues)' : ''}` })), { id: NEW, label: 'A new session…' }]}
          onChange={setTarget}
        />
        {target === NEW && (
          <>
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label="New session name" placeholder="Session name" className="text-xs rounded-lg px-2 py-1.5 outline-none" style={{ ...input, width: 110 }} />
            <Select value={folder} width={150} options={[...folders.map((p) => ({ id: p.path!, label: p.name })), { id: SANDBOX, label: 'An empty sandbox' }]} onChange={setFolder} />
          </>
        )}
      </div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        aria-label="Anything to add"
        placeholder="Anything to add: how you want it done, what to leave alone (optional)"
        rows={2}
        className="text-sm rounded-lg px-3 py-2 outline-none resize-y"
        style={input}
      />
      <div className="flex items-center gap-2">
        <span className="text-xs flex-1" style={{ color: T.text3, lineHeight: 1.45 }}>
          It gets the whole card. The card moves to In Progress, and to In Review once the result is checked.
        </span>
        <Btn small primary icon={Send} disabled={busy} onClick={() => void send()}>
          {busy ? 'Sending…' : 'Send'}
        </Btn>
      </div>
      {error && <div className="text-xs" style={{ color: T.red }}>{error}</div>}
    </div>
  )
}
