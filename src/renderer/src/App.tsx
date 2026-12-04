import { useEffect } from 'react'
import { Activity, AlignLeft, Bot, Brain, FolderKanban, Inbox, MessageSquare, Settings, SquareKanban, SquareTerminal, Workflow, Zap } from 'lucide-react'
import { T } from './theme'
import { useStore, type View } from './state/store'
import { NavRail, type NavItem } from './components/NavRail'
import { Toasts } from './components/Toasts'
import { ChatView } from './views/ChatView'
import { ClaudeView } from './views/ClaudeView'
import { PromptsView } from './views/PromptsView'
import { SkillsView } from './views/SkillsView'
import { PlaybooksView } from './views/PlaybooksView'
import { MemoryView } from './views/MemoryView'
import { ProjectsView } from './views/ProjectsView'
import { SettingsView } from './views/SettingsView'
import { DiagnosticsView } from './views/DiagnosticsView'
import { ConsoleView } from './views/ConsoleView'
import { LinearView } from './views/LinearView'
import { InboxView } from './views/InboxView'
import { unreadCount, waitingReports } from '@shared/followup'
import { toggleListening } from './audio/voice'

const NAV: Array<NavItem & { id: View }> = [
  { id: 'chat', icon: MessageSquare, label: 'Chat', blurb: 'Talk or type to the agent' },
  { id: 'inbox', icon: Inbox, label: 'Inbox', blurb: 'What finished, and what needs you' },
  { id: 'claude', icon: Bot, label: 'Claude Code', blurb: 'Coding sessions working for you' },
  { id: 'prompts', icon: AlignLeft, label: 'Prompts', blurb: 'Styles: how the agent speaks' },
  { id: 'skills', icon: Zap, label: 'Skills', blurb: 'How it handles a kind of task' },
  { id: 'playbooks', icon: Workflow, label: 'Playbooks', blurb: 'Triggers and step-by-step routines' },
  { id: 'memory', icon: Brain, label: 'Memory', blurb: 'What it remembers, per project' },
  { id: 'projects', icon: FolderKanban, label: 'Projects', blurb: 'Your folders, files and notes' },
  { id: 'linear', icon: SquareKanban, label: 'Linear board', blurb: 'Issues and tasks on the board' },
  { id: 'console', icon: SquareTerminal, label: 'Console', blurb: 'Live log of what it is doing' },
  { id: 'diagnostics', icon: Activity, label: 'Diagnostics', blurb: 'Turn-by-turn timings and costs' }
]
const SETTINGS_ITEM: NavItem = { id: 'settings', icon: Settings, label: 'Settings', blurb: 'Voice, models, keys and more' }

export default function App() {
  const ready = useStore((s) => s.ready)
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const init = useStore((s) => s.init)
  const claudeWaiting = useStore((s) => s.claudeSessions.filter((x) => x.pending).length)
  const inboxWaiting = useStore((s) => waitingReports(s.reports).length)
  const inboxUnread = useStore((s) => unreadCount(s.reports))

  useEffect(() => {
    void init()
  }, [init])

  // the agent's drawings are run through Mermaid's parser here before they are shown
  useEffect(() => window.api.diagrams?.onCheck((code) => import('./lib/mermaid').then((m) => m.checkDiagram(code))), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'Space') {
        e.preventDefault()
        void toggleListening()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-screen w-full overflow-hidden" style={{ background: T.bg, color: T.text }}>
      <NavRail
        items={NAV}
        footer={SETTINGS_ITEM}
        active={view}
        onPick={(id) => setView(id as View)}
        badge={(id) => {
          // amber: something waits on the user. cyan: reports not looked at yet.
          const n = id === 'claude' ? claudeWaiting : id === 'inbox' ? inboxWaiting || inboxUnread : 0
          if (!n) return null
          const waiting = id === 'claude' || inboxWaiting > 0
          const label = id === 'claude' ? `${n} Claude Code session${n > 1 ? 's' : ''} waiting on you` : waiting ? `${n} finished job${n > 1 ? 's' : ''} waiting on you` : `${n} unread report${n > 1 ? 's' : ''}`
          return (
            <span
              aria-label={label}
              className="absolute flex items-center justify-center rounded-full text-[10px] font-semibold"
              style={{ top: 2, left: 22, minWidth: 15, height: 15, padding: '0 3px', background: waiting ? T.amber : T.cyan, color: T.bg, pointerEvents: 'none' }}
            >
              {n}
            </span>
          )
        }}
      />

      {!ready ? (
        <div className="flex-1 flex items-center justify-center text-sm" style={{ color: T.text3 }}>
          Starting…
        </div>
      ) : (
        <>
          {view === 'chat' && <ChatView />}
          {view === 'inbox' && <InboxView />}
          {view === 'claude' && <ClaudeView />}
          {view === 'prompts' && <PromptsView />}
          {view === 'skills' && <SkillsView />}
          {view === 'playbooks' && <PlaybooksView />}
          {view === 'memory' && <MemoryView />}
          {view === 'projects' && <ProjectsView />}
          {view === 'linear' && <LinearView />}
          {view === 'console' && <ConsoleView />}
          {view === 'diagnostics' && <DiagnosticsView />}
          {view === 'settings' && <SettingsView />}
        </>
      )}
      <Toasts />
    </div>
  )
}
