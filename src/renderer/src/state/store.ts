import type { SessionReport } from '@shared/followup'
import { useDiagrams } from './diagrams'
import { create } from 'zustand'
import type {
  EdgeRouteState,
  SlowVoiceNotice,
  AgentEvent,
  AgentState,
  ChatMessage,
  ContextSnapshot,
  KeyStatus,
  Provider,
  ModelInfo,
  PendingMemorySave,
  Project,
  PromptStyle,
  ServiceName,
  ServiceStatus,
  Session,
  Settings,
  Skill,
  Toast,
  TurnMetrics
} from '@shared/types'
import type { CcEvent, CcSession } from '@shared/claude'
import { playback, type Speaking } from '../audio/playback'
import { applyClaudeEvent } from './claude'
import { cue } from '../audio/cue'
import { thinkingSound } from '../audio/thinkingSound'
import type { ChunkText } from '../lib/spoken'
import { listDevices, pickDefaults } from '../audio/devices'
import { rlog } from '../lib/rlog'
import { applyTheme } from '../lib/theme-mode'
import { single } from '../lib/single'
import { startConsole } from './console'

export type View = 'chat' | 'inbox' | 'claude' | 'prompts' | 'skills' | 'playbooks' | 'memory' | 'projects' | 'linear' | 'console' | 'diagnostics' | 'settings'
/** What the chat's right-hand panel shows. */
export type RightTab = 'glance' | 'console'

const MUTED_KEY = 'va.muted'
const LEFT_KEY = 'va.leftOpen'
const RIGHT_KEY = 'va.rightOpen'
const RIGHT_TAB_KEY = 'va.rightTab'
const readRightTab = (): RightTab => {
  try {
    return localStorage.getItem(RIGHT_TAB_KEY) === 'console' ? 'console' : 'glance'
  } catch {
    return 'glance'
  }
}

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}

function writeBool(key: string, v: boolean): void {
  try {
    localStorage.setItem(key, v ? '1' : '0')
  } catch {
    // storage unavailable
  }
}

interface Store {
  ready: boolean
  view: View
  leftOpen: boolean
  rightOpen: boolean
  rightTab: RightTab
  settings: Settings | null
  models: ModelInfo[]
  styles: PromptStyle[]
  skills: Skill[]
  projects: Project[]
  sessions: Session[]
  activeSessionId: string | null
  messages: ChatMessage[]
  agentState: AgentState
  /** Why the current turn is thinking harder; null when it is not. */
  thinkingReason: string | null
  services: Partial<Record<ServiceName, ServiceStatus>>
  /** The automatic Edge route (pushed by main whenever it re-checks). */
  edgeRoute: EdgeRouteState | null
  /** The chosen Edge voice has been slow; shown above the chat until switched or dismissed. */
  slowVoice: SlowVoiceNotice | null
  partial: string
  level: number
  cueOn: boolean
  duckGain: number
  pendingSave: PendingMemorySave | null
  toasts: Toast[]
  context: ContextSnapshot | null
  keys: KeyStatus[]
  lastMetrics: TurnMetrics | null
  listening: boolean
  /** Speaker mute (the voice is silenced). */
  muted: boolean
  /** Microphone mute: voice mode stays on but the ears receive silence. */
  micMuted: boolean
  memoryVersion: number
  /** Bumped when a project or its notes changed outside the Projects view (by voice), so open panels reload. */
  projectsVersion: number
  /** The project the Projects view shows in detail (files, notes, sessions). */
  projectFocus: string | null
  mcpVersion: number
  /** Bumped when the playbooks folder changes; the Playbooks view re-reads on it. */
  playbooksVersion: number
  /** Bumped whenever a runbook run moves on; the Playbooks view re-reads the runs on it. */
  runbooksVersion: number
  /** The playbook to show when the Playbooks view opens (a chip under a message was clicked). */
  playbookFocus: string | null
  /** Claude Code sessions managed by voice, with their recent output. */
  claudeSessions: CcSession[]
  /** The Inbox: reports on finished Claude Code sessions, newest first. */
  reports: SessionReport[]
  claudeOutput: Record<string, CcEvent[]>
  claudeSelected: string | null
  /** The sentence being played right now, for the live highlight in the transcript. */
  speaking: Speaking | null
  /** Sentence chunks per turn (last few turns), for mapping reply text to audio. */
  chunkTexts: Record<string, ChunkText[]>

  init(): Promise<void>
  setView(v: View): void
  setLeftOpen(v: boolean): void
  setRightOpen(v: boolean): void
  setRightTab(t: RightTab): void
  updateSettings(patch: Partial<Settings>): Promise<void>
  reloadStyles(): Promise<void>
  reloadSkills(): Promise<void>
  openPlaybook(id: string | null): void
  setProjectFocus(id: string | null): void
  /** Go to the Projects view with this project in detail. */
  openProject(id: string): void
  reloadProjects(): Promise<void>
  reloadSessions(): Promise<void>
  reloadKeys(): Promise<void>
  reloadServices(): Promise<void>
  reloadClaude(): Promise<void>
  selectClaude(id: string | null): void
  reloadContext(): Promise<void>
  selectSession(id: string): Promise<void>
  newSession(): Promise<void>
  deleteSession(id: string): Promise<void>
  dismissToast(id: string): void
  pushToast(kind: Toast['kind'], text: string): void
  setListening(v: boolean): void
  setMuted(v: boolean): void
  setMicMuted(v: boolean): void
}

let initialised = false

export const useStore = create<Store>((set, get) => ({
  ready: false,
  view: 'chat',
  leftOpen: readBool(LEFT_KEY, true),
  rightOpen: readBool(RIGHT_KEY, false),
  rightTab: readRightTab(),
  settings: null,
  models: [],
  styles: [],
  skills: [],
  projects: [],
  sessions: [],
  activeSessionId: null,
  messages: [],
  agentState: 'idle',
  thinkingReason: null,
  services: {},
  edgeRoute: null,
  slowVoice: null,
  partial: '',
  level: 0,
  cueOn: false,
  duckGain: 1,
  pendingSave: null,
  toasts: [],
  context: null,
  keys: [],
  lastMetrics: null,
  listening: false,
  muted: readBool(MUTED_KEY, false),
  micMuted: false,
  memoryVersion: 0,
  projectsVersion: 0,
  projectFocus: null,
  mcpVersion: 0,
  playbooksVersion: 0,
  runbooksVersion: 0,
  playbookFocus: null,
  claudeSessions: [],
  reports: [],
  claudeOutput: {},
  claudeSelected: null,
  speaking: null,
  chunkTexts: {},

  async init() {
    if (initialised) return
    initialised = true
    playback.subscribe()
    startConsole()
    playback.setMuted(get().muted)
    playback.onSpeaking((s) => set({ speaking: s }))
    playback.onChunk((turnId, chunk) => {
      const all = { ...get().chunkTexts }
      const list = [...(all[turnId] ?? []).filter((c) => c.seq !== chunk.seq), chunk].sort((a, b) => a.seq - b.seq)
      all[turnId] = list
      const keys = Object.keys(all)
      for (const k of keys.slice(0, Math.max(0, keys.length - 8))) delete all[k]
      set({ chunkTexts: all })
    })

    single('agent-events', () => window.api.onEvent((e: AgentEvent) => {
      switch (e.type) {
        case 'state':
          set({ agentState: e.state, partial: e.state === 'user_speaking' ? get().partial : '' })
          // the thinking loop lasts until the first words (or anything else that ends the wait)
          if (e.state !== 'thinking' && e.state !== 'tool') { thinkingSound.stop(); set({ thinkingReason: null }) }
          break
        case 'thinking':
          set({ thinkingReason: e.on ? (e.reason ?? 'thinking') : null })
          if (e.on) void thinkingSound.start(get().settings?.thinking?.sound ?? 'heartbeat')
          else thinkingSound.stop()
          break
        case 'service':
          set({ services: { ...get().services, [e.status.name]: e.status } })
          break
        case 'edge-route':
          set({ edgeRoute: e.state })
          break
        case 'voice-slow':
          set({ slowVoice: e.notice })
          break
        case 'message': {
          const msgs = get().messages
          const idx = msgs.findIndex((m) => m.id === e.message.id)
          if (idx >= 0) {
            const next = msgs.slice()
            next[idx] = e.message
            set({ messages: next })
          } else if (!get().activeSessionId || e.message.sessionId === get().activeSessionId) {
            const next = [...msgs, e.message].sort((a, b) => a.createdAt - b.createdAt)
            set({ messages: next, activeSessionId: get().activeSessionId ?? e.message.sessionId })
          }
          break
        }
        case 'message-removed':
          set({ messages: get().messages.filter((m) => m.id !== e.id) })
          break
        case 'partial':
          set({ partial: e.text })
          break
        case 'level':
          set({ level: e.p })
          break
        case 'metrics': {
          set({ lastMetrics: e.metrics })
          const msgs = get().messages
          const idx = msgs.findIndex((m) => m.turnId === e.turnId && m.role === 'assistant')
          if (idx >= 0) {
            const next = msgs.slice()
            const m = next[idx]
            if (m) next[idx] = { ...m, metrics: e.metrics }
            set({ messages: next })
          }
          break
        }
        case 'duck':
          set({ duckGain: e.gain })
          playback.setDuck(e.gain)
          break
        case 'cue':
          set({ cueOn: e.on })
          // the thinking loop already says "working on it"
          if (e.on && get().settings?.behaviour.loadingSound !== false && !thinkingSound.on) cue.start()
          else cue.stop()
          break
        case 'memory-confirm':
          set({ pendingSave: e.pending })
          break
        case 'memory-changed':
          set({ memoryVersion: get().memoryVersion + 1 })
          void get().reloadContext()
          break
        case 'projects-changed':
          set({ projectsVersion: get().projectsVersion + 1 })
          void get().reloadProjects()
          break
        case 'open-project':
          set({ projectsVersion: get().projectsVersion + 1 })
          // the project may be new: have the list before the view looks for it
          void get().reloadProjects().then(() => get().openProject(e.id))
          break
        case 'sessions-changed':
          void get().reloadSessions()
          break
        case 'settings-changed':
          set({ settings: e.settings })
          applyTheme(e.settings.behaviour?.theme ?? 'dark')
          playback.configure(e.settings.playback)
          void playback.setOutput(e.settings.audio.outputDeviceId)
          break
        case 'toast':
          get().pushToast(e.toast.kind, e.toast.text)
          break
        case 'context':
          set({ context: e.snapshot })
          break
        case 'playbooks-changed':
          set({ playbooksVersion: get().playbooksVersion + 1 })
          break
        case 'runbooks-changed':
          set({ runbooksVersion: get().runbooksVersion + 1 })
          break
        case 'skills-changed':
          void get().reloadSkills()
          void get().reloadContext()
          break
        case 'diagram':
          useDiagrams.getState().apply(e.id, e.doc)
          break
        case 'claude': {
          const next = applyClaudeEvent({ sessions: get().claudeSessions, output: get().claudeOutput }, e.event)
          set({ claudeSessions: next.sessions, claudeOutput: next.output })
          if (e.event.type === 'session' && !get().claudeSelected) set({ claudeSelected: e.event.session.id })
          if (e.event.type === 'removed' && get().claudeSelected === e.event.id) set({ claudeSelected: next.sessions[0]?.id ?? null })
          if (e.event.type === 'needs-input') get().pushToast('warn', `${e.event.name} needs you`)
          break
        }
        case 'reports':
          set({ reports: e.reports })
          break
        case 'mcp-changed':
          set({ mcpVersion: get().mcpVersion + 1 })
          void get().reloadServices()
          void get().reloadContext()
          break
      }
    }))

    // the Inbox is loaded apart from the rest: an older main process (before a restart) does not have it yet
    void window.api.reports?.list().then((reports) => set({ reports })).catch(() => undefined)

    const [settings, models, styles, projects, sessions, services, keys, history, context, skills] = await Promise.all([
      window.api.settings.get(),
      window.api.models.list(),
      window.api.styles.list(),
      window.api.projects.list(),
      window.api.sessions.list(),
      window.api.services.status(),
      window.api.keys.status(),
      window.api.chat.history(),
      window.api.context.snapshot().catch(() => null),
      window.api.skills.list().catch(() => [] as Skill[])
    ])
    const svc: Partial<Record<ServiceName, ServiceStatus>> = {}
    for (const s of services) svc[s.name] = s
    const sorted = sessions.slice().sort((a, b) => b.createdAt - a.createdAt)
    const activeSessionId = history[0]?.sessionId ?? sorted[0]?.id ?? null
    set({
      settings,
      models,
      styles,
      skills,
      projects,
      sessions: sorted,
      services: svc,
      keys,
      messages: history,
      activeSessionId,
      context,
      ready: true
    })
    applyTheme(settings.behaviour?.theme ?? 'dark')
    playback.configure(settings.playback)
    void playback.setOutput(settings.audio.outputDeviceId)
    void get().reloadClaude()

    try {
      const devices = await listDevices()
      const patch = pickDefaults(settings.audio, devices)
      if (patch) await get().updateSettings({ audio: { ...settings.audio, ...patch } })
    } catch (e) {
      rlog('info', 'devices', `no device access yet (${e instanceof Error ? e.message : String(e)}); the settings page retries`)
    }
  },

  setView: (view) => set({ view }),
  setLeftOpen: (v) => {
    writeBool(LEFT_KEY, v)
    set({ leftOpen: v })
  },
  setRightTab: (t) => {
    try {
      localStorage.setItem(RIGHT_TAB_KEY, t)
    } catch {
      // a preference; fine to lose
    }
    set({ rightTab: t })
  },
  setRightOpen: (v) => {
    writeBool(RIGHT_KEY, v)
    set({ rightOpen: v })
  },

  async updateSettings(patch) {
    const settings = await window.api.settings.set(patch)
    set({ settings })
    if (patch.behaviour) applyTheme(settings.behaviour?.theme ?? 'dark')
    if (patch.playback) playback.configure(settings.playback)
    if (patch.audio) void playback.setOutput(settings.audio.outputDeviceId)
  },

  async reloadStyles() {
    set({ styles: await window.api.styles.list() })
  },
  openPlaybook(id) {
    set({ playbookFocus: id, view: 'playbooks' })
  },
  setProjectFocus(id) {
    set({ projectFocus: id })
  },
  openProject(id) {
    set({ projectFocus: id, view: 'projects' })
  },
  async reloadSkills() {
    try {
      set({ skills: await window.api.skills.list() })
    } catch {
      // skills unavailable
    }
  },
  async reloadProjects() {
    set({ projects: await window.api.projects.list() })
  },
  async reloadSessions() {
    const sessions = await window.api.sessions.list()
    set({ sessions: sessions.slice().sort((a, b) => b.createdAt - a.createdAt) })
  },
  async reloadKeys() {
    set({ keys: await window.api.keys.status() })
  },
  async reloadClaude() {
    try {
      const sessions = await window.api.claude.list()
      const output = { ...get().claudeOutput }
      await Promise.all(sessions.map(async (s) => { if (!output[s.id]?.length) output[s.id] = await window.api.claude.events(s.id, 200) }))
      const selected = get().claudeSelected
      set({ claudeSessions: sessions, claudeOutput: output, claudeSelected: selected && sessions.some((s) => s.id === selected) ? selected : (sessions[0]?.id ?? null) })
    } catch {
      // Claude control not available (older main process, or tests without the API)
    }
  },
  selectClaude: (id) => set({ claudeSelected: id }),
  async reloadServices() {
    const services = await window.api.services.status()
    const svc: Partial<Record<ServiceName, ServiceStatus>> = {}
    for (const s of services) svc[s.name] = s
    set({ services: svc })
  },
  async reloadContext() {
    try {
      set({ context: await window.api.context.snapshot() })
    } catch {
      // context not available yet
    }
  },

  async selectSession(id) {
    const messages = await window.api.sessions.select(id)
    set({ activeSessionId: id, messages, partial: '' })
  },
  async newSession() {
    const s = await window.api.sessions.new()
    await get().reloadSessions()
    set({ activeSessionId: s.id, messages: [], partial: '' })
  },
  async deleteSession(id) {
    const sessions = await window.api.sessions.delete(id)
    const sorted = sessions.slice().sort((a, b) => b.createdAt - a.createdAt)
    set({ sessions: sorted })
    if (get().activeSessionId === id) {
      const next = sorted[0]
      if (next) await get().selectSession(next.id)
      else await get().newSession()
    }
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  pushToast: (kind, text) => {
    const toast: Toast = { id: crypto.randomUUID(), kind, text }
    rlog(kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'info', 'toast', text)
    set({ toasts: [...get().toasts, toast] })
    setTimeout(() => get().dismissToast(toast.id), kind === 'error' ? 9000 : 6000)
  },

  setListening: (v) => set({ listening: v }),
  setMicMuted: (v) => set({ micMuted: v }),
  setMuted: (v) => {
    writeBool(MUTED_KEY, v)
    playback.setMuted(v)
    set({ muted: v })
  }
}))

export const selectActiveProject = (s: Store): Project | undefined =>
  s.projects.find((p) => p.id === s.settings?.projectId)

export const selectActiveStyle = (s: Store): PromptStyle | undefined =>
  s.styles.find((p) => p.id === s.settings?.styleId)

/** Providers with an API key; null until the key status has loaded (it always lists every provider). Derive it with useMemo: a Set is a fresh object each call. */
export const keyedProviders = (keys: KeyStatus[]): Set<KeyStatus['provider']> | null =>
  keys.length ? new Set(keys.filter((k) => k.set).map((k) => k.provider)) : null
/** false = loaded and no LLM provider has a key (the chat shows how to add one); null = not loaded yet. Voice keys don't count. */
const CHAT_PROVIDERS = new Set<KeyStatus['provider']>(['anthropic', 'openai', 'groq', 'google', 'xai'])
/** Voice keys and service keys (TypeSafe for playbooks) don't count: only a chat model can answer. */
export const selectHasAnyKey = (s: Store): boolean | null => (s.keys.length ? s.keys.some((k) => k.set && CHAT_PROVIDERS.has(k.provider)) : null)
export const selectActiveModel = (s: Store): ModelInfo | undefined =>
  s.models.find((m) => m.id === s.settings?.modelId)

export const selectActiveSession = (s: Store): Session | undefined =>
  s.sessions.find((x) => x.id === s.activeSessionId)
