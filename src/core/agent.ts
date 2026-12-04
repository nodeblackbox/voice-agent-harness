import { generateText, type ToolSet } from 'ai'
import type {
  AgentEvent,
  AudioChunk,
  ChatMessage,
  CloudTtsProvider,
  ContextSnapshot,
  ModelInfo,
  PendingMemorySave,
  Project,
  PromptStyle,
  Session,
  SessionSummary,
  Settings,
  Skill,
  SpeechSettings,
  TtsCatalog,
  TtsEngineId,
  TurnMetrics,
  UserTiming,
  VoiceSettings
} from '@shared/types'
import { GLOBAL_SCOPE, type MemoryStore } from './memory/store'
import { LocationProvider, relativeTime, timeContext } from './context'
import { composeSystemParts } from './prompts/compose'
import { BUILTIN_STYLES, DEFAULT_STYLE_ID } from './prompts/styles'
import { SpeakableFilter } from './prompts/speakable'
import { ModelFactory } from './providers/factory'
import type { KeySource } from './providers/keys'
import { DEFAULT_FALLBACK_MODEL_ID, findModel } from './providers/models'
import { chatModelLabel, resolveModel, spareModels } from './providers/resolve'
import { SentenceChunker } from './speech/chunker'
import { toolLabel } from './speech/fillers'
import { describeInput, describeOutput, mcpServerOf, toolKind } from './tools/describe'
import { claudeContextBlock, claudeTools } from './tools/claude'
import { reportTools } from './tools/reports'
import { tidyTools } from './tools/tidy'
import type { BoardKeeper } from './linear/tidy'
import { waitingBlock, type FollowThrough } from './claude/followup'
import { DEFAULT_FOLLOW } from '@shared/followup'
import { formatNotes } from '@shared/projects'
import type { ClaudeSessionManager } from './claude/manager'
import { writeHandoff } from './claude/handoff'
import type { CcSession } from '@shared/claude'
import { DEFAULT_HANDOFF, DEFAULT_THINKING, type BrainSettings } from '@shared/types'
import { shouldThink } from './turn/thinking'
import { skillsBlock } from './prompts/skills'
import { Speaker } from './speech/speaker'
import { LatencyEstimate, firstChunkWords } from './speech/pace'
import { EdgeHealth } from './speech/edge-health'
import { EdgeTtsEngine, KokoroTtsEngine, SystemTtsEngine, edgeTtsStats, type AgentSource, type KokoroBackend, type TtsEngine } from './speech/tts'
import { voiceSpeed } from './speech/voiceSpeed'
import { TTS_ENGINE_LABELS, expressiveGuide, isCloudTts, requestFields } from '@shared/tts'
import { currentTimeTool } from './tools/time'
import { memoryTools } from './tools/memory'
import { diagramContextBlock, diagramTools, type DiagramDeps } from './tools/diagram'
import { searchTools, type SearchDeps } from './tools/search'
import { linearTools } from './tools/linear'
import { projectTools } from './tools/projects'
import { diagnosticsTools } from './tools/diagnostics'
import type { TraceEvent } from './trace'
import type { LinearClient } from './linear/client'
import { exploreTools } from './tools/explore'
import { EXPLORER_MAX_MS, ExplorerModule, FolderApprovals, type ExploreAction } from './explore'
import { noteFor, samePath } from './explore/roots'
import { mcpTools, type McpBridge } from './tools/mcp-adapter'
import { StateMachine } from './turn/state-machine'
import { TurnRunner } from './turn/runner'
import { buildModelMessages, compactToolResult } from './turn/history'
import { splitSpoken, type CutPoint, type SpokenChunk } from './turn/spoken'
import { mergeTexts, parseFillerWords, unfinishedReason } from './turn/continuation'
import { Coalescer } from './turn/coalesce'
import { PocketTtsEngine, POCKET_DEFAULT_VOICE, type PocketBackend } from './speech/pocket'
import { PlaybookEngine, listensTo, planJev, type JevFacts, type TurnFacts } from './playbooks/engine'
import { JevError, type JevClient, type JevResult, type QuestionMap } from './jev/client'
import { describeAnswers, readAnswers, sameMessage, turnQuestions, turnState } from './jev/turn'
import { playbookTools, type PlaybookAdmin } from './tools/playbooks'
import { draftPlaybook, type DraftResult } from './playbooks/author'
import type { PlaybookTestRow, RunbookRun } from '@shared/types'
import { RunbookRunner } from './runbooks/runner'
import { RUNBOOK_TOOLS, toolsDoneBy } from './runbooks/steps'
import type { Playbook } from './playbooks/schema'
import { classifyAfterCut, resumeText } from './turn/resume'

/** Why an interrupted reply is being replayed: asked for, acknowledged, or cut by a wordless interruption. */
type ResumeKind = 'resume' | 'backchannel' | 'empty'
import { summarize } from './metrics/summary'
import type { Trace } from './trace'

export interface EarsControl {
  agentSpeaking(on: boolean): void
  agentThinking(on: boolean): void
  /** Restart the ears if they are up but not producing transcripts. */
  restartStuck?(): void
}

export interface AgentDeps {
  store: MemoryStore
  settings: () => Settings
  keys: KeySource
  customStyles: () => PromptStyle[]
  skills: () => Skill[]
  /** The loaded playbooks (docs/TRIGGERS.md); none when unset. */
  playbooks?: () => Playbook[]
  /** Jev, for playbooks that read the message's intent or ask their own question; none when unset. */
  jev?: JevClient
  /** Creating, changing and deleting playbooks by voice (the playbook_* tools); none when unset. */
  playbookAdmin?: PlaybookAdmin & { replay?(id: string, text: string): Promise<PlaybookTestRow[] | null> }
  /** Where runbook runs are kept between steps and across restarts; runs are not saved when unset. */
  runbookStore?: { save(run: RunbookRun): void; load(): RunbookRun[] }
  mcp: McpBridge & { enabled(): boolean }
  search: SearchDeps & { configured(): boolean }
  /** Claude Code session manager; the claude_* tools exist only when this is set and Settings.claude.enabled. */
  claude?: ClaudeSessionManager
  /** The diagram library and Mermaid's parser; the diagram_* tools exist only when this is set. */
  diagrams?: DiagramDeps
  /** Linear (task tracker); the linear_* tools exist only when it has a key. */
  linear?: LinearClient
  /** The current session's trace, oldest first; the what_happened tool exists only when this is set. */
  traceEvents?: () => TraceEvent[]
  /** Make a project the active one (settings write and broadcast live in main); the open_project tool uses it. */
  activateProject?(id: string): void
  /** The folder this app's own source code is in, when it runs from source; the active project when none is picked. */
  appDir?: () => string | null
  /** For the explorer module: where a file's copy goes before an edit (no folder, no edits), and the action log. */
  explore?: {
    backupDir?: string
    log?(a: ExploreAction): void
    /** Write the PC access settings back (a folder approved by asking, a description). Without it no folder can be approved by voice. */
    save?(next: Settings['explore']): void
  }
  ears: EarsControl
  /** Local Kokoro voice, the contingency when Edge TTS is unreachable. */
  kokoro?: KokoroBackend
  /** Local Pocket TTS server (Kyutai), started when it is the chosen voice. */
  pocket?: PocketBackend
  /** Hosted voices (ElevenLabs, Fish, Inworld, Qwen), built by the main process with its keys and proxy. */
  cloudTts?: Partial<Record<CloudTtsProvider, CloudTtsEngine>>
  /** Proxy agent for the Edge socket, when the user routes Edge through one. */
  edgeAgent?: AgentSource
  emit(event: AgentEvent): void
  emitAudio(chunk: AudioChunk): void
  cancelAudio(turnId: string | null): void
  log(msg: string): void
  trace: Trace
}

export type CloudTtsEngine = TtsEngine & { catalog(): Promise<TtsCatalog>; reset?(): void }

export interface SpeechEndInfo {
  reason: 'done' | 'timeout'
  silenceMs: number
  turnP: number | null
  speechMs?: number
  capMs?: number | null
  segments?: number
}

interface VoiceMeta {
  asrMs?: number
  queuedMs?: number
  afterCut?: boolean
  /** Continue an existing user bubble (segments, merged fragments) instead of creating one. */
  reuseUserId?: string
  /** Answering a message again after an empty interruption cut its reply (count so far). */
  retries?: number
  parts?: number
  segments?: number
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve()
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

interface ActiveTurn {
  id: string
  controller: AbortController
  assistant: ChatMessage | null
  chunks: Map<number, SpokenChunk>
  startedSeqs: Set<number>
  finishedSeqs: Set<number>
  speaker: Speaker
  llmDone: boolean
  drained: boolean
  startedAt: number
  /** The voice engine this turn's speaker was built with. */
  ttsEngine?: TtsEngineId
  /** Wall-clock moment the ears closed the user's turn (voice turns only). */
  speechEndAt?: number
  ttsDroppedBefore: number
  /** This turn replays an interrupted reply from its cut sentence; no model call. */
  resume?: { kind: ResumeKind; heardBefore: string }
  /** The message this turn answers (model turns only). */
  user?: { id: string; text: string; via: 'voice' | 'text' }
  /** How many times this message was answered again after an empty interruption. */
  retries?: number
}

const words = (s: string): string[] => s.toLowerCase().match(/[a-z0-9']+/g) ?? []

/** Share of `a`'s words that also occur in `b` (0..1); 0 when either side is empty. */
export function wordOverlap(a: string, b: string): number {
  const wa = words(a)
  if (!wa.length) return 0
  const wb = new Set(words(b))
  if (!wb.size) return 0
  return wa.filter((w) => wb.has(w)).length / wa.length
}

/** Size of a tool result as the model will read it (it goes back into the prompt, so it costs input tokens). */
const resultChars = (output: unknown): number => {
  try {
    return typeof output === 'string' ? output.length : (JSON.stringify(output)?.length ?? 0)
  } catch {
    return 0
  }
}
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)

/** A cut with an empty transcript resumes the reply at most this often per message (guards a self-cut loop). */
const MAX_EMPTY_RESUMES = 2
/** How long after a silent cut an empty interruption still re-answers the cut message. */
const SILENT_CUT_RETRY_MS = 30_000
/** Longer than the ears' longest utterance (2 min): past this an unanswered speech start is a lost end, not talking. */
const STILL_TALKING_MAX_MS = 130_000
/** A Jev answer asked at speech end is reused only by the turn that follows it promptly. */
const JEV_EARLY_MAX_AGE_MS = 15_000
/** A transcript normally lands well under 2 s after speech ends; past this the ears are stuck. */
export const FINAL_OVERDUE_MS = 25_000
/** How long turns stay on the fallback voice after Edge failed before Edge is tried again. */

/** The idle times cc.idle reports at, in minutes (then every 30 past an hour). */
const IDLE_MARKS = new Set([5, 10, 15, 20, 30, 45, 60])

export class Agent {
  readonly sm: StateMachine
  private factory: ModelFactory
  /** Read-only access to the folders approved in Settings > PC access; reads the list fresh on every call. */
  private readonly explorer = new ExplorerModule({
    roots: () => this.deps.settings().explore?.roots ?? [],
    note: (root) => this.rootNote(root),
    permissions: () => ({ edit: !!this.deps.settings().explore?.edit, terminal: !!this.deps.settings().explore?.terminal }),
    backupDir: () => this.deps.explore?.backupDir,
    log: (a) => this.deps.explore?.log?.(a)
  })
  private edge: EdgeTtsEngine
  private system = new SystemTtsEngine()
  private kokoro: KokoroTtsEngine | null = null
  private pocket: PocketTtsEngine | null = null
  /** Health per remote voice (Edge and the hosted ones): once one fails the local voice is kept until a background probe succeeds. */
  private ttsHealth = new Map<TtsEngineId, EdgeHealth>()
  /** Measured request -> first audio per engine; sizes the first chunk so a slow engine does not stutter. */
  private ttsLatency = new LatencyEstimate()
  private location = new LocationProvider()
  private sessionId = ''
  private messages: ChatMessage[] = []
  private turn: ActiveTurn | null = null
  /** Its events are held until `turn.start` is traced, so they sit under that turn in the Console. */
  private playbookEvents: Array<[string, Record<string, unknown>]> = []
  private readonly playbookEngine = new PlaybookEngine((ev, data) => this.playbookEvents.push([ev, data]))
  /** playbook_delete's "asked, waiting for a yes", kept across turns (the tools themselves are rebuilt each turn). */
  private readonly playbookDeletes = new Map<string, number>()
  /** Linear archives/deletes asked about and not yet confirmed; tools are rebuilt per turn, the yes comes later. */
  private readonly linearConfirms = new Map<string, number>()
  /** Folders the assistant asked to read and the user has not yet said yes to; like the Linear ones, the yes comes in a later turn. */
  private readonly approvals = new FolderApprovals({
    current: () => this.deps.settings().explore,
    save: (next) => this.deps.explore?.save?.(next),
    // the yes must come with a later message of the user's than the question; a turn replayed after a cut keeps its message
    userMessage: () => this.turn?.user?.id ?? null,
    describe: (root) => this.knownFolder(root),
    approved: (root, about) => {
      this.tr('explore.approved', { folder: root, about })
      this.deps.emit({ type: 'toast', toast: { id: crypto.randomUUID(), kind: 'info', text: `PC access: ${root} approved for reading${about ? ` (${about})` : ''}. Remove it in Settings > PC access.` } })
    }
  })
  /** Runbooks fired by a message run here, in the background. */
  readonly runbooks: RunbookRunner
  /** The last cancelled turn, kept until the renderer reports where the cut landed. */
  private cancelled: { turn: ActiveTurn; assistant: ChatMessage } | null = null
  private readTurn: { id: string; controller: AbortController } | null = null
  private pending: PendingMemorySave | null = null
  private micOn = false
  private lastSpokenText = ''
  private lastSpeechEnd: (SpeechEndInfo & { at: number }) | null = null
  /** The running turn answers a transcript that looked unfinished; a resume inside the window merges. */
  private mergeable: { turnId: string; userMsgId: string; text: string; expiresAt: number; parts: number; reason: string; windowMs?: number } | null = null
  /** A fragment whose reply was cancelled; the next final is appended to it. */
  private mergePending: { userMsgId: string; text: string; parts: number; since: number } | null = null
  /**
   * A reply cut by a barge-in before it made a sound (the model was still thinking). If the "interruption" turns out
   * to be nothing (an empty transcript: a cough, a click, its own echo), the message is answered again instead of
   * being lost. Seen 2026-12-03: a long message cut 2.9 s in by 96 ms of noise, then silence until "hello, hello?".
   */
  private silentCut: { userMsgId: string; text: string; via: 'voice' | 'text'; at: number; retries: number } | null = null
  /** Segments of a long utterance that is still open. */
  private segmentBuffer: { userMsgId: string; texts: string[] } | null = null
  /** When the ears last said the user started talking, while no end has followed; null when they are quiet. */
  private talkingSince: number | null = null
  /** The latest partial transcript of the utterance under way. */
  private lastPartial = ''
  /** Jev asked when the user stopped talking, on the partial transcript, so the reply need not wait for it after the final one. */
  private jevEarly: { text: string; key: string; at: number; ask: Promise<JevResult> } | null = null
  /** speech_end events still waiting for their final transcript, and the timer guarding them. */
  private awaitingFinals = 0
  private finalTimer: ReturnType<typeof setTimeout> | null = null
  selfCutSuspects = 0
  /** Streaming message updates are persisted and pushed to the UI at `brain.uiFlushMs`, not per token. */
  private readonly flusher = new Coalescer<ChatMessage>(
    (m) => {
      this.deps.store.saveMessage(m)
      this.deps.emit({ type: 'message', message: m })
    },
    () => this.deps.settings().brain.uiFlushMs
  )

  constructor(private readonly deps: AgentDeps) {
    this.sm = new StateMachine((state, event) => {
      deps.log(`state -> ${state} (${event})`)
      this.tr('state', { from: this.sm?.log.at(-1)?.from, to: state, event })
      deps.emit({ type: 'state', state })
    })
    this.factory = new ModelFactory(deps.keys)
    this.runbooks = new RunbookRunner({
      generate: (prompt, signal) => this.backgroundGenerate(prompt, signal),
      jev: () => {
        const s = this.deps.settings()
        return this.deps.jev && s.playbooks.useJev ? { client: this.deps.jev, timeoutMs: s.playbooks.jevTimeoutMs } : null
      },
      say: (text) => this.announce(text),
      tool: (name, args, signal) => this.runbookTool(name, args, signal),
      claude: (target, prompt, folder) => this.runbookClaude(target, prompt, folder),
      save: (run) => this.deps.runbookStore?.save(run),
      trace: (ev, data) => this.tr(ev, data),
      changed: () => this.deps.emit({ type: 'runbooks-changed' })
    })
    this.edge = new EdgeTtsEngine(deps.settings().speech.ttsPoolSize, () => deps.settings().speech.ttsTimeoutMs, deps.edgeAgent)
    if (deps.kokoro) this.kokoro = new KokoroTtsEngine(deps.kokoro, () => deps.settings().voice.kokoroVoice, deps.log)
    if (deps.pocket) this.pocket = new PocketTtsEngine(deps.pocket, () => deps.settings().voice.pocketVoice?.trim() || POCKET_DEFAULT_VOICE, deps.log)
    const sessions = deps.store.sessions()
    const latest = sessions[0]
    if (latest && latest.messageCount === 0) this.selectSession(latest.id)
    else this.newSession()
  }

  // ---- sessions ---------------------------------------------------------------------------
  get currentSessionId(): string {
    return this.sessionId
  }

  newSession(): Session {
    this.closeSession()
    const s: Session = { id: crypto.randomUUID(), title: 'New session', projectId: this.deps.settings().projectId, createdAt: Date.now(), messageCount: 0 }
    this.deps.store.createSession(s)
    this.sessionId = s.id
    this.messages = []
    this.playbookEngine.resetSession()
    this.tr('session.start', { projectId: s.projectId })
    this.deps.emit({ type: 'sessions-changed' })
    return s
  }

  selectSession(id: string): ChatMessage[] {
    this.cancelTurn('session-switch')
    if (id !== this.sessionId) {
      this.closeSession()
      this.playbookEngine.resetSession()
    }
    this.sessionId = id
    this.messages = this.deps.store.messages(id)
    this.tr('session.select', { messages: this.messages.length })
    return this.messages
  }

  /** p50/p95 latencies and counts over the turns of the current session. */
  summary(): SessionSummary {
    return summarize(this.messages.filter((m) => m.role === 'assistant' && m.metrics).map((m) => m.metrics!))
  }

  private closeSession(): void {
    if (!this.sessionId || !this.messages.some((m) => m.role === 'assistant')) return
    this.tr('session.summary', { ...this.summary(), selfCutSuspects: this.selfCutSuspects })
  }

  /** Called on quit: cancel what is running and write the session summary. */
  shutdown(): void {
    this.stopClock()
    this.runbooks.dispose()
    this.clearFinalWatch()
    this.cancel()
    this.closeSession()
  }

  private tr(ev: string, data: Record<string, unknown> = {}): void {
    this.deps.trace({ ev, sid: this.sessionId, turn: this.turn?.id, ...data })
  }

  deleteSession(id: string): void {
    this.deps.store.deleteSession(id)
    if (id === this.sessionId) this.newSession()
    this.deps.emit({ type: 'sessions-changed' })
  }

  history(sessionId?: string): ChatMessage[] {
    return sessionId && sessionId !== this.sessionId ? this.deps.store.messages(sessionId) : this.messages
  }

  // ---- mic / ears -------------------------------------------------------------------------
  setMic(on: boolean): void {
    this.micOn = on
    if (!on) this.talkingSince = null
    this.sm.setMic(on)
  }

  onSpeechStart(): void {
    this.talkingSince = Date.now()
    this.lastPartial = ''
    this.jevEarly = null
    if (this.sm.state === 'interrupted') {
      this.sm.resumeUser()
      return
    }
    const continued = this.tryContinuation()
    // A reply is under way, yet the ears opened this as ordinary speech, not a barge-in: they had not been told the
    // agent was busy yet (the user carried on a few hundred ms after a pause). Seen 2026-11-28: the reply then talked
    // over the user for 4 s, until their sentence ended. It is a barge-in all the same.
    if (!continued && this.turn && this.sm.busy) {
      this.tr('turn.late_bargein', { turn: this.turn.id, state: this.sm.state })
      this.onBargeIn('cut')
      this.sm.resumeUser()
      return
    }
    this.sm.speechStart()
  }

  /** The user is in the middle of saying something (bounded, so a lost end-of-speech can't wedge every later turn). */
  private stillTalking(): boolean {
    return this.talkingSince !== null && Date.now() - this.talkingSince < STILL_TALKING_MAX_MS
  }

  /** The user resumed inside the continuation window: drop the fragment's reply, keep its text for merging. */
  private tryContinuation(): boolean {
    const m = this.mergeable
    if (!m) return false
    const now = Date.now()
    if (this.turn?.id !== m.turnId || now > m.expiresAt) {
      this.mergeable = null
      return false
    }
    // A quick resume only counts while the reply is silent: once it has made a sound, speech over it is a barge-in
    // (the cut keeps what was heard and can resume it), not a continuation that would pretend it never spoke.
    if (m.reason === 'quick-resume' && (this.turn?.startedSeqs.size ?? 0) > 0) {
      this.mergeable = null
      return false
    }
    const window = m.windowMs ?? this.deps.settings().brain.continuationWindowMs
    this.tr('turn.continuation', { reason: m.reason, gapMs: Math.max(0, now - (m.expiresAt - window)), parts: m.parts, text: m.text })
    this.mergePending = { userMsgId: m.userMsgId, text: m.text, parts: m.parts, since: now }
    this.mergeable = null
    this.cancelTurn('continuation')
    return true
  }

  /** A long utterance's older part arrived while the user is still talking. */
  onSegment(text: string, index: number): void {
    const clean = text.trim()
    if (!this.segmentBuffer) {
      const id = crypto.randomUUID()
      this.segmentBuffer = { userMsgId: id, texts: [] }
      const base = this.mergePending ? this.mergePending.text : ''
      const user: ChatMessage = { id, turnId: `pending-${id}`, sessionId: this.sessionId, role: 'user', text: base, via: 'voice', streaming: true, createdAt: Date.now() }
      this.upsert(user)
    }
    this.segmentBuffer.texts[index] = clean
    this.lastPartial = ''
    const msg = this.messages.find((x) => x.id === this.segmentBuffer!.userMsgId)
    if (msg) {
      const base = this.mergePending ? this.mergePending.text : ''
      msg.text = this.segmentBuffer.texts.reduce((acc, t) => mergeTexts(acc, t ?? ''), base)
      this.upsert(msg)
    }
    this.tr('turn.segment', { index, chars: clean.length, text: clean })
  }

  onPartial(text: string): void {
    this.lastPartial = text
    this.deps.emit({ type: 'partial', text })
  }

  onSpeechEnd(info?: SpeechEndInfo): void {
    this.talkingSince = null
    this.lastSpeechEnd = info ? { ...info, at: Date.now() } : { reason: 'done', silenceMs: 0, turnP: null, at: Date.now() }
    this.askJevEarly()
    this.sm.speechEnd()
    this.deps.emit({ type: 'partial', text: '' })
    this.awaitingFinals++
    this.armFinalWatch()
  }

  private armFinalWatch(): void {
    if (this.finalTimer) clearTimeout(this.finalTimer)
    this.finalTimer = setTimeout(() => this.finalOverdue(), FINAL_OVERDUE_MS)
    this.finalTimer.unref?.()
  }

  private clearFinalWatch(): void {
    if (this.finalTimer) clearTimeout(this.finalTimer)
    this.finalTimer = null
    this.awaitingFinals = 0
  }

  // The ears said the user stopped talking but no transcript followed (a decode frozen on a busy
  // GPU, a dead sidecar). Without this the agent sits on "thinking" until the app is restarted.
  private finalOverdue(): void {
    const waiting = this.awaitingFinals
    this.clearFinalWatch()
    this.tr('turn.final_overdue', { waitingMs: FINAL_OVERDUE_MS, finals: waiting, state: this.sm.state })
    this.deps.log(`no transcript ${FINAL_OVERDUE_MS / 1000}s after speech ended (${waiting} pending); restarting the ears`)
    const segments = this.segmentBuffer
    this.segmentBuffer = null
    this.mergePending = null
    const partial = segments && this.messages.find((x) => x.id === segments.userMsgId)
    if (partial) this.upsert({ ...partial, streaming: false })
    if (this.sm.state === 'thinking' && !this.turn) this.sm.done()
    this.deps.ears.restartStuck?.()
    this.toast('warn', "Speech recognition stopped responding, so I didn't catch that. Restarting the ears; type, or speak again in a few seconds.")
  }

  onFinal(text: string, asrMs: number, meta: { afterCut?: boolean; durationMs?: number; queuedMs?: number; segments?: number } = {}): void {
    const tail = text.trim()
    this.deps.emit({ type: 'partial', text: '' })
    if (this.awaitingFinals > 0 && --this.awaitingFinals > 0) this.armFinalWatch()
    else this.clearFinalWatch()
    const tooShort = tail.length < this.deps.settings().brain.minUtteranceChars || /^[\s.,!?]*$/.test(tail)
    if (meta.afterCut) {
      // an interruption whose transcript is empty or echoes what the agent was saying is probably
      // the agent hearing itself through the speakers; count it so the echo gate decision has data
      const overlap = tooShort ? 1 : wordOverlap(tail, this.lastSpokenText)
      if (overlap >= 0.6) {
        this.selfCutSuspects++
        this.tr('turn.self_cut_suspect', { text: tail, overlap: Math.round(overlap * 100) / 100, durationMs: meta.durationMs, total: this.selfCutSuspects })
      }
    }
    // assemble: [fragment whose reply was cancelled] + [segments of a long utterance] + tail
    const segments = this.segmentBuffer
    const pending = this.mergePending
    this.segmentBuffer = null
    this.mergePending = null
    let full = segments ? segments.texts.reduce((acc, t) => mergeTexts(acc, t ?? ''), '') : ''
    full = mergeTexts(full, tail)
    if (pending) full = mergeTexts(pending.text, full)
    const parts = (pending?.parts ?? 1) + (pending ? 1 : 0)
    if (!full.trim() || (tooShort && !segments && !pending)) {
      this.tr('turn.dropped', { reason: 'empty-transcript', chars: tail.length, asrMs, afterCut: meta.afterCut === true })
      // the ears cut the agent but heard nothing usable (speaker bleed, a cough): pick the reply back up
      const target = meta.afterCut ? this.resumable() : null
      if (target && (target.resumeCount ?? 0) < MAX_EMPTY_RESUMES) {
        void this.resumeReply(target, 'empty', '', 'voice', { asrMs, afterCut: true })
        return
      }
      // ...or it cut a reply that had not started speaking: answer that message again
      const cut = this.silentCut
      if (meta.afterCut && cut && !this.turn && Date.now() - cut.at <= SILENT_CUT_RETRY_MS && cut.retries < MAX_EMPTY_RESUMES) {
        this.tr('turn.retry', { reason: 'empty-after-silent-cut', retries: cut.retries + 1, chars: cut.text.length })
        void this.handleInput(cut.text, cut.via, { asrMs, afterCut: true, reuseUserId: cut.userMsgId, retries: cut.retries + 1 })
        return
      }
      this.sm.blip()
      if (this.sm.state === 'thinking') this.sm.done()
      return
    }
    if (pending) this.tr('turn.merged', { parts, waitedMs: Date.now() - pending.since, text: full })
    const voiceMeta: VoiceMeta = {
      asrMs,
      queuedMs: meta.queuedMs,
      afterCut: meta.afterCut,
      reuseUserId: segments?.userMsgId ?? pending?.userMsgId,
      parts: pending ? parts : undefined,
      segments: segments ? segments.texts.length : meta.segments
    }
    if (!segments && !pending) {
      const target = this.resumable()
      const kind = target ? this.afterCutKind(full) : null
      if (target && kind) {
        void this.resumeReply(target, kind, full, 'voice', voiceMeta)
        return
      }
    }
    void this.handleInput(full, 'voice', voiceMeta)
  }

  /** The interrupted reply that "go on" would refer to, while the resume window is open. */
  private resumable(): ChatMessage | null {
    if (this.turn) return null
    const windowMs = this.deps.settings().brain.resumeWindowMs
    if (windowMs <= 0) return null
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i]!
      if (m.role !== 'assistant') continue
      if (!m.interrupted || !m.unspokenText?.trim()) return null
      return Date.now() - (m.interruptedAt ?? 0) <= windowMs ? m : null
    }
    return null
  }

  /** 'resume' or 'backchannel' when the utterance asks for the rest of an interrupted reply; null when it is a new turn. */
  private afterCutKind(text: string): Exclude<ResumeKind, 'empty'> | null {
    const b = this.deps.settings().brain
    const kind = classifyAfterCut(text, { resumePhrases: b.resumePhrases, backchannelWords: b.backchannelWords })
    if (kind === 'resume') return kind
    if (kind === 'backchannel' && b.resumeOnBackchannel) return kind
    return null
  }

  /**
   * Replay an interrupted reply from the start of its cut sentence: same assistant message, new turn,
   * no model call. The user's utterance still becomes a bubble so the transcript shows what happened.
   */
  private async resumeReply(target: ChatMessage, kind: ResumeKind, userText: string, via: 'voice' | 'text', voiceMeta: VoiceMeta = {}): Promise<void> {
    const text = resumeText(target.spokenText, target.unspokenText)
    if (!text) {
      if (userText) await this.handleInput(userText, via, voiceMeta)
      return
    }
    if (this.turn) this.cancelTurn('new-input')
    this.stopReading()
    const settings = this.deps.settings()
    const turnId = crypto.randomUUID()
    const speechEnd = via === 'voice' ? this.lastSpeechEnd : null
    this.lastSpeechEnd = null
    if (userText) {
      const timing = this.userTiming(speechEnd, voiceMeta)
      this.upsert({ id: crypto.randomUUID(), turnId, sessionId: this.sessionId, role: 'user', text: userText, via, timing: { ...timing, resumed: kind }, createdAt: Date.now() })
    }
    const controller = new AbortController()
    const speaker = this.newSpeaker(turnId, settings, false, controller)
    const heardBefore = target.spokenText ?? ''
    const turn: ActiveTurn = {
      id: turnId,
      controller,
      assistant: target,
      chunks: new Map(),
      startedSeqs: new Set(),
      finishedSeqs: new Set(),
      speaker,
      llmDone: false,
      drained: false,
      startedAt: Date.now(),
      speechEndAt: speechEnd?.at,
      ttsDroppedBefore: edgeTtsStats.droppedFrames,
      resume: { kind, heardBefore }
    }
    this.turn = turn
    this.mergeable = null
    target.turnId = turnId
    target.interrupted = false
    target.streaming = false
    target.resumeCount = (target.resumeCount ?? 0) + 1
    target.metrics = { ...target.metrics, interrupted: false }
    this.upsert(target)
    this.sm.think()
    this.deps.ears.agentSpeaking(true)
    this.tr('turn.resume', { kind, userText, heardChars: heardBefore.length, remainingChars: text.length, count: target.resumeCount, text })

    const filter = new SpeakableFilter(this.style(settings).format)
    const chunker = new SentenceChunker(settings.speech.maxChars, settings.speech.firstMinWords)
    for (const sentence of chunker.feed(filter.feed(text))) speaker.say(sentence)
    for (const sentence of chunker.flush()) speaker.say(sentence)
    try {
      await speaker.finish()
      if (this.turn !== turn) return
      turn.llmDone = true
      if (turn.drained) this.finishTurn(turn)
      else this.armDrainTimeout(turn)
    } catch (e) {
      if (this.turn !== turn) return
      this.deps.log(`resume failed: ${(e as Error).message}`)
      this.finishTurn(turn)
    }
  }

  onBargeIn(stage: 'duck' | 'cut' | 'release'): void {
    if (stage === 'duck') this.deps.emit({ type: 'duck', gain: this.deps.settings().endpoint.duckGain })
    else if (stage === 'release') this.deps.emit({ type: 'duck', gain: 1 })
    else {
      this.deps.emit({ type: 'duck', gain: 1 })
      if (this.tryContinuation()) {
        this.stopReading()
        return
      }
      if (this.sm.bargeIn()) this.cancelTurn('barge-in', true)
      this.stopReading()
    }
  }

  // ---- playback feedback from the renderer -----------------------------------------------
  onPlaybackStarted(turnId: string, seq: number, emittedAt?: number): void {
    const t = this.turn
    if (!t || t.id !== turnId) return
    if (t.startedSeqs.size === 0) {
      this.sm.firstAudio()
      const m = t.assistant?.metrics ?? {}
      const now = Date.now()
      m.ttfaMs = now - t.startedAt
      if (t.speechEndAt !== undefined) m.speechEndToAudioMs = now - t.speechEndAt
      if (t.speaker.firstSynthMs !== undefined) m.ttsFirstMs = t.speaker.firstSynthMs
      if (t.speaker.firstByteMs !== undefined) m.ttsFirstByteMs = t.speaker.firstByteMs
      if (t.speaker.firstByteMs !== undefined && t.ttsEngine) this.ttsLatency.sample(t.ttsEngine, t.speaker.firstByteMs)
      if (emittedAt !== undefined) m.rendererMs = Math.max(0, now - emittedAt)
      this.tr('turn.first_audio', { seq, ttfaMs: m.ttfaMs, speechEndToAudioMs: m.speechEndToAudioMs, ttsFirstMs: m.ttsFirstMs, ttsFirstByteMs: m.ttsFirstByteMs, rendererMs: m.rendererMs })
      if (t.assistant) {
        t.assistant.metrics = m
        this.upsert(t.assistant)
        this.deps.emit({ type: 'metrics', turnId, metrics: m })
      }
    }
    t.startedSeqs.add(seq)
    this.tr('playback.started', { seq, kind: t.chunks.get(seq)?.kind })
  }

  onPlaybackFinished(turnId?: string, seq?: number): void {
    if (!turnId || seq === undefined) return
    const t = this.turn?.id === turnId ? this.turn : this.cancelled?.turn.id === turnId ? this.cancelled.turn : null
    if (!t) return
    t.finishedSeqs.add(seq)
    if (t === this.turn) this.tr('playback.finished', { seq })
  }

  /** The renderer's report of where a cancelled turn's audio actually stopped. */
  onPlaybackCancelled(turnId: string, seq: number, offsetS: number, durationS: number): void {
    const c = this.cancelled
    if (!c || c.turn.id !== turnId) return
    this.applySpokenSplit(c.turn, c.assistant, { seq, offsetS, durationS })
    this.tr('turn.spoken_split', { seq, offsetS: Math.round(offsetS * 100) / 100, durationS: Math.round(durationS * 100) / 100, spokenChars: c.assistant.spokenText?.length ?? 0, unspokenChars: c.assistant.unspokenText?.length ?? 0 })
  }

  onPlaybackDrained(turnId: string): void {
    if (this.readTurn && this.readTurn.id === turnId) {
      this.readTurn = null
      this.deps.ears.agentSpeaking(false)
      if (!this.turn) this.sm.done()
      return
    }
    const t = this.turn
    if (!t || t.id !== turnId) return
    t.drained = true
    this.tr('playback.drained', { chunks: t.startedSeqs.size })
    if (t.llmDone) this.finishTurn(t)
  }

  // ---- turns ------------------------------------------------------------------------------
  async send(text: string): Promise<void> {
    const clean = text.trim()
    const target = clean ? this.resumable() : null
    const kind = target ? this.afterCutKind(clean) : null
    if (target && kind) await this.resumeReply(target, kind, clean, 'text')
    else await this.handleInput(clean, 'text')
  }

  private userTiming(speechEnd: (SpeechEndInfo & { at: number }) | null, voiceMeta: VoiceMeta): UserTiming | undefined {
    if (!speechEnd) return undefined
    return {
      speechMs: speechEnd.speechMs,
      silenceMs: speechEnd.silenceMs,
      endReason: speechEnd.reason,
      turnP: speechEnd.turnP,
      capMs: speechEnd.capMs,
      merged: voiceMeta.parts !== undefined && voiceMeta.parts > 1 ? true : undefined,
      parts: voiceMeta.parts,
      segments: voiceMeta.segments || undefined,
      cutAgent: voiceMeta.afterCut || undefined,
      speechEndAt: speechEnd.at
    }
  }

  private newSpeaker(turnId: string, settings: Settings, silent: boolean, controller: AbortController): Speaker {
    return new Speaker(
      turnId,
      {
        silent,
        engine: this.engineFor(settings),
        fallback: this.fallbackEngine(),
        voice: settings.voice,
        attempts: settings.speech.ttsAttempts,
        degradeAfter: settings.speech.ttsDegradeAfter,
        raceFirst: settings.speech.ttsRaceFirst,
        emit: (chunk) => {
          if (this.turn?.id !== turnId) return
          this.turn.chunks.set(chunk.seq, { seq: chunk.seq, text: chunk.text, kind: chunk.kind })
          this.deps.emitAudio({ ...chunk, emittedAt: Date.now() })
        },
        onDegraded: (reason) => this.engineDegraded(this.engineFor(settings).name, reason),
        log: this.deps.log,
        trace: (ev, data) => this.tr(ev, data)
      },
      controller.signal
    )
  }

  private async handleInput(text: string, via: 'voice' | 'text', voiceMeta: VoiceMeta = {}): Promise<void> {
    if (!text) return
    if (this.turn) this.cancelTurn('new-input')
    this.silentCut = null
    this.stopReading()
    const settings = this.deps.settings()
    const turnId = crypto.randomUUID()
    const speechEnd = via === 'voice' ? this.lastSpeechEnd : null
    this.lastSpeechEnd = null
    const timing = this.userTiming(speechEnd, voiceMeta)
    const existing = voiceMeta.reuseUserId ? this.messages.find((m) => m.id === voiceMeta.reuseUserId) : undefined
    const user: ChatMessage = existing
      ? { ...existing, turnId, text, timing, streaming: false }
      : { id: crypto.randomUUID(), turnId, sessionId: this.sessionId, role: 'user', text, via, timing, createdAt: Date.now() }
    this.upsert(user)
    // Jev reads the message now, in parallel with the rest of the turn's setup; the playbooks wait for it later, capped
    this.playbookEvents = []
    const recentText = this.recentText()
    // a background run waiting for an answer takes this message as its reply (the reply below still answers it normally)
    const runReply = this.runbooks.deliverReply(text)
    const jevTurn = this.startJev(text, via, settings)
    if (this.messages.filter((m) => m.role === 'user').length === 1) {
      this.deps.store.renameSession(this.sessionId, text.split(/\s+/).slice(0, 7).join(' ').slice(0, 60))
      this.deps.emit({ type: 'sessions-changed' })
    }

    const controller = new AbortController()
    const speakThisTurn = via === 'voice' || settings.behaviour.speakTypedReplies
    const speaker = this.newSpeaker(turnId, settings, !speakThisTurn, controller)
    // Open the Edge socket while the model thinks so the first sentence skips the handshake.
    const engine = this.engineFor(settings)
    this.probeEngine(settings)
    if (speakThisTurn && engine === this.edge) {
      const t0 = Date.now()
      void this.edge.warm(settings.voice.voice, settings.speech.ttsRaceFirst).then((r) => {
        if (r === 'ok') this.tr('tts.warm', { turnId, ms: Date.now() - t0 })
        // Edge can't even open a socket: get the contingency voice loading before the sentences fail. A busy pool
        // (the last reply's sentences still finishing) is not that, and Kokoro holds GPU memory the ears need.
        else if (r === 'failed') void this.deps.kokoro?.start()
      })
    } else if (speakThisTurn && engine === this.kokoro) void this.deps.kokoro?.start()
    else if (speakThisTurn && engine === this.pocket) void this.deps.pocket?.start()
    const turn: ActiveTurn = {
      id: turnId,
      controller,
      assistant: null,
      chunks: new Map(),
      startedSeqs: new Set(),
      finishedSeqs: new Set(),
      speaker,
      llmDone: false,
      drained: false,
      startedAt: Date.now(),
      speechEndAt: speechEnd?.at,
      ttsDroppedBefore: edgeTtsStats.droppedFrames,
      ttsEngine: engine.name,
      user: { id: user.id, text, via },
      retries: voiceMeta.retries ?? 0
    }
    this.turn = turn
    this.sm.think()
    this.deps.ears.agentThinking(true)
    this.deps.ears.agentSpeaking(true)

    // The user started again before this reply began (within a few hundred ms of the pause, before the ears knew the
    // agent was busy): don't answer over them. Fold this text into what they are saying now, as a continuation would.
    if (via === 'voice' && this.stillTalking()) {
      this.mergeable = { turnId, userMsgId: user.id, text, expiresAt: Date.now() + 60_000, parts: voiceMeta.parts ?? 1, reason: 'still-talking' }
      this.tryContinuation()
      this.sm.speechStart()
      return
    }

    // an unfinished-looking transcript: answer, but let a quick resume merge into this turn instead
    this.mergeable = null
    if (via === 'voice' && settings.brain.continuationWindowMs > 0) {
      const reason = unfinishedReason(text, {
        endReason: speechEnd?.reason,
        turnP: speechEnd?.turnP,
        fillerWords: parseFillerWords(settings.endpoint.fillerWords),
        minWords: settings.brain.mergeMinWords,
        lowP: settings.endpoint.turnLowThreshold
      })
      const from = speechEnd?.at ?? Date.now()
      if (reason) {
        this.mergeable = { turnId, userMsgId: user.id, text, expiresAt: from + settings.brain.continuationWindowMs, parts: voiceMeta.parts ?? 1, reason }
        this.tr('turn.mergeable', { reason, windowMs: settings.brain.continuationWindowMs, holdMs: settings.brain.mergeHoldMs })
        if (settings.brain.mergeHoldMs > 0) {
          await sleep(settings.brain.mergeHoldMs, controller.signal)
          if (this.turn !== turn) return
        }
      } else if (settings.brain.quickResumeMs > 0) {
        // It looks finished, but the ears are often sure of an ending that was only a breath (seen 2026-11-29: scores of
        // 0.87-0.99 at 256 ms, then the user carried on 200-700 ms later). Carrying on before the reply has made a sound
        // is one thought: no trace line until it happens, so only real merges show up as turn.continuation.
        const windowMs = settings.brain.quickResumeMs
        this.mergeable = { turnId, userMsgId: user.id, text, expiresAt: from + windowMs, parts: voiceMeta.parts ?? 1, reason: 'quick-resume', windowMs }
      }
    }

    const style = this.style(settings)
    // the configured model when its provider has a key, else a model from a provider that does (the runner reports
    // the no-key case itself in the reply; the toasts below say it once rather than every turn)
    const resolved = resolveModel(settings.modelId, this.deps.keys)
    const usual = resolved?.model ?? findModel(settings.modelId) ?? findModel('anthropic:claude-haiku-4-5')!
    this.noticeModelChoice(resolved)
    // thinking turns: the thinking model when it has a key (else the usual one) with more reasoning effort, and a sound
    const thinking = { ...DEFAULT_THINKING, ...(settings.thinking ?? {}) }
    const thought = shouldThink(text, thinking.mode)
    const thinker = thought.think && thinking.model ? findModel(thinking.model) : undefined
    const model = thinker && this.deps.keys.keysFor(thinker.provider).length ? thinker : usual
    if (thought.think) {
      this.tr('turn.thinking', { reason: thought.reason, model: model.id, effort: thinking.effort })
      this.deps.emit({ type: 'thinking', on: true, reason: thought.reason })
    }
    const chosenFallback = findModel(settings.fallbackModelId) ?? null
    const fallback = chosenFallback && this.deps.keys.keysFor(chosenFallback.provider).length ? chosenFallback : null
    // the chosen backup, then Claude Haiku 5.5 as a last resort when there's an Anthropic key: fast, cheap and roomy,
    // so a slow or rate-limited model never leaves a turn with nothing to say
    const lastResort = this.deps.keys.keysFor('anthropic').length ? findModel(DEFAULT_FALLBACK_MODEL_ID) : undefined
    const named = [fallback, lastResort].filter((m): m is NonNullable<typeof m> => !!m)
    // then one model from every other keyed provider: a stale or rejected key on one provider is not the end of the turn
    const fallbacks = [...(model !== usual ? [usual] : []), ...named, ...spareModels(this.deps.keys, [model.provider, ...named.map((m) => m.provider)])]
    const tools = this.tools(settings, model)
    const memory = this.memoryBlock(text, settings)
    const playbooks = await this.playbooksFor(text, via, settings, jevTurn)
    if (this.turn !== turn) return
    // the reply must not do a background job's work a second time: leave out the tools its steps use
    const jobs = [...playbooks.fired.filter((f) => f.kind === 'runbook').map((f) => f.id), ...(runReply ? [runReply.runbookId] : [])]
    const withheld = new Set(jobs.flatMap((id) => toolsDoneBy(this.deps.playbooks?.().find((p) => p.id === id)?.runbook?.steps ?? [])))
    // seen live: told a job had started, the reply tried to rewrite the runbook itself. Editing playbooks on such a
    // turn only happens when the user actually talked about playbooks.
    if (jobs.length && !/\b(play|run)\s?books?\b/i.test(text)) for (const n of ['playbook_write', 'playbook_switch', 'playbook_delete', 'playbook_undo']) if (n in tools) withheld.add(n)
    // the definitions stay (removing them changes the prompt prefix and throws the prompt cache away: seen 2026-11-28,
    // each such turn wrote 14k tokens of cache, about four times the price, and waited ~1 s longer); only running them is refused
    for (const name of withheld) {
      const t = tools[name]
      if (t) tools[name] = { ...t, execute: async () => ({ status: 'withheld', note: 'A background job is already doing this for this message. Do not do it again; say in a few words that it is in hand.' }) }
    }
    if (withheld.size) this.playbookEvents.push(['runbook.withheld', { tools: [...withheld], jobs }])
    if (runReply) {
      const note = `- This message may be the answer to a question from the background job "${runReply.title}"${runReply.question ? `, which asked: "${runReply.question}"` : ''}. The job has their answer and carries on by itself, and follows up itself if the answer is unclear. If it is an answer, acknowledge it in a few words ("got it") without asking that question again and without doing the job's work; if it is about something else, answer it normally.`
      playbooks.block = playbooks.block ? `${note}\n\n${playbooks.block}` : note
    }
    {
      // the chips under the message; cleared when a merged or retried message no longer fires anything
      const current = this.messages.find((m) => m.id === user.id) ?? user
      if (playbooks.fired.length || current.playbooks?.length) this.upsert({ ...current, playbooks: playbooks.fired.length ? playbooks.fired : undefined })
    }
    const system = composeSystemParts(style, {
      agentName: settings.agentName,
      userName: settings.userName,
      aboutUser: settings.aboutUser,
      ...timeContext(),
      location: await this.location.resolve(settings.location),
      projectName: this.projectName(settings),
      appDir: this.pickedProject(settings) ? (this.deps.appDir?.() ?? undefined) : undefined,
      memoryBlock: memory.block,
      skillsBlock: skillsBlock(this.deps.skills()),
      claudeBlock: this.claudeOn(settings) ? claudeContextBlock(this.deps.claude!) + this.waitingForUser() : undefined,
      expressiveBlock: this.expressiveBlock(settings),
      voiceLine: this.voiceLine(settings),
      diagramsBlock: this.deps.diagrams ? diagramContextBlock(this.deps.diagrams.library, this.sessionId) : undefined,
      playbookBlock: playbooks.block,
      handoffOn: this.claudeOn(settings) && { ...DEFAULT_HANDOFF, ...(settings.claude.handoff ?? {}) }.enabled,
      models: {
        chat: chatModelLabel(settings.modelId, model, resolved, fallbacks[0]),
        stt: `${settings.stt.model}, running locally on this computer`,
        tts: this.ttsSummary(settings)
      },
      toolNames: Object.keys(tools),
      fillerEnabled: settings.behaviour.fillerBeforeTools
    })
    this.tr('turn.start', {
      via,
      text,
      asrMs: voiceMeta.asrMs,
      queuedMs: voiceMeta.queuedMs,
      endReason: speechEnd?.reason,
      silenceMs: speechEnd?.silenceMs,
      turnP: speechEnd?.turnP,
      capMs: speechEnd?.capMs,
      parts: voiceMeta.parts,
      segments: voiceMeta.segments,
      afterCut: voiceMeta.afterCut,
      model: model.id,
      fallback: fallback?.id ?? null,
      style: style.id,
      mode: settings.mode,
      speak: speakThisTurn,
      tools: Object.keys(tools).length,
      memoryHints: memory.profile + memory.relevant + memory.history,
      memoryProfile: memory.profile,
      memoryRelevant: memory.relevant,
      memoryHistory: memory.history,
      playbooks: playbooks.fired.map((f) => f.id),
      systemChars: system.stable.length + system.live.length
    })
    for (const [ev, data] of this.playbookEvents.splice(0)) this.tr(ev, data)
    // runbooks that fired start now, in the background (after turn.start, so their trace sits under this turn)
    for (const f of playbooks.fired) {
      if (f.kind !== 'runbook') continue
      const rb = this.deps.playbooks?.().find((p) => p.id === f.id)
      if (rb) this.runbooks.start(rb, { text, recent: recentText })
    }

    const metrics: TurnMetrics = {}
    if (voiceMeta.asrMs !== undefined) metrics.asrMs = voiceMeta.asrMs
    if (voiceMeta.queuedMs !== undefined) metrics.queuedMs = voiceMeta.queuedMs
    if (speechEnd) {
      metrics.endReason = speechEnd.reason
      metrics.silenceMs = speechEnd.silenceMs
      metrics.turnP = speechEnd.turnP
      if (speechEnd.speechMs !== undefined) metrics.speechMs = speechEnd.speechMs
    }
    const assistant: ChatMessage = {
      id: crypto.randomUUID(),
      turnId,
      sessionId: this.sessionId,
      role: 'assistant',
      text: '',
      streaming: true,
      metrics,
      createdAt: Date.now()
    }
    turn.assistant = assistant
    this.upsert(assistant)

    const toolMessages = new Map<string, ChatMessage>()
    let thinkingBreak = false
    const runner = new TurnRunner({
      factory: this.factory,
      model,
      fallbacks,
      system,
      messages: buildModelMessages(this.messages, turnId, text, { maxMessages: settings.brain.historyMessages, toolResultKeepChars: settings.brain.toolResultKeepChars }),
      tools,
      maxSteps: settings.mode === 'ask' ? settings.brain.maxStepsAsk : settings.brain.maxStepsAgent,
      format: style.format,
      speaker,
      speech: this.speechFor(settings, engine),
      brain: thought.think ? thinkingBrain(settings.brain, thinking.effort) : settings.brain,
      fillerEnabled: settings.behaviour.fillerBeforeTools && speakThisTurn,
      // thinking models are silent while they reason: don't give up on them for being slow to start
      firstTokenTimeoutMs: thought.think ? Math.max(settings.brain.firstTokenTimeoutMs, 30_000) : settings.brain.firstTokenTimeoutMs,
      stallTimeoutMs: settings.brain.stallTimeoutMs,
      toolStallTimeoutMs: settings.brain.toolStallTimeoutMs,
      // the explorer works on a goal for up to its own time cap; give it that, and a little to hand the answer back
      toolStallMsFor: (name) => (name === 'pc_explore' ? EXPLORER_MAX_MS + 5000 : undefined),
      onDelta: (delta) => {
        // a reply that will not be spoken: its first words end the wait
        if (thought.think && !speakThisTurn && !assistant.text && delta.trim()) this.deps.emit({ type: 'thinking', on: false })
        if (assistant.thinking && assistant.thinkingMs === undefined && delta.trim()) assistant.thinkingMs = Date.now() - assistant.createdAt
        assistant.text += delta
        this.upsert(assistant)
      },
      onThinking: (delta) => {
        // thinking after a tool call starts a new paragraph, like the reply does
        const sofar = assistant.thinking ?? ''
        assistant.thinking = sofar && thinkingBreak && !/\n\s*$/.test(sofar) ? `${sofar}\n\n${delta.replace(/^\s+/, '')}` : sofar + delta
        thinkingBreak = false
        this.upsert(assistant)
      },
      onToolStart: (id, name, input) => {
        this.sm.tool(true)
        thinkingBreak = true
        const m: ChatMessage = {
          id,
          turnId,
          sessionId: this.sessionId,
          role: 'tool',
          text: name,
          tool: {
            name,
            label: toolLabel(name),
            kind: toolKind(name),
            server: mcpServerOf(name),
            summary: describeInput(name, input),
            input,
            status: 'running',
            startedAt: Date.now()
          },
          createdAt: Date.now()
        }
        toolMessages.set(id, m)
        this.tr('turn.tool_start', { id, name, summary: m.tool?.summary })
        this.upsert(m)
      },
      onToolEnd: (id, name, ok, output, error) => {
        const m = toolMessages.get(id)
        if (m?.tool) {
          m.tool.status = ok ? 'done' : 'error'
          m.tool.endedAt = Date.now()
          if (ok) {
            const described = describeOutput(name, output)
            m.tool.detail = described.detail
            m.tool.sources = described.sources
            m.tool.resultText = compactToolResult(output, settings.brain.toolResultKeepChars)
            const o = output as { before?: unknown; after?: unknown } | null
            if (o && typeof o.before === 'string' && typeof o.after === 'string') m.tool.diff = { before: o.before, after: o.after }
            const d = output as { status?: unknown; id?: unknown; version?: unknown } | null
            if ((name === 'diagram_create' || name === 'diagram_edit') && d && (d.status === 'shown' || d.status === 'updated') && typeof d.id === 'string' && typeof d.version === 'number') m.tool.diagram = { id: d.id, version: d.version }
          } else m.tool.detail = error
          this.tr('turn.tool_end', { id, name, ok, ms: m.tool.endedAt - m.tool.startedAt, detail: m.tool.detail, resultChars: ok ? resultChars(output) : undefined })
          this.upsert(m)
        }
        if ([...toolMessages.values()].every((x) => x.tool?.status !== 'running')) this.sm.tool(false)
      },
      onCue: (on) => {
        if (settings.behaviour.loadingSound) this.deps.emit({ type: 'cue', on })
      },
      onMetrics: (m: TurnMetrics) => {
        assistant.metrics = { ...assistant.metrics, ...m }
        this.deps.emit({ type: 'metrics', turnId, metrics: assistant.metrics })
      },
      onNotice: (t) => {
        this.tr('turn.notice', { text: t })
        this.toast('warn', t)
      },
      log: this.deps.log,
      trace: (ev, data) => this.tr(ev, data)
    })

    try {
      const result = await runner.run(controller.signal)
      if (this.turn !== turn) return
      if (result.error && !assistant.text) {
        assistant.text = `I couldn't get a reply: ${result.error}`
        speaker.say(assistant.text)
      }
      assistant.streaming = false
      this.upsert(assistant)
      for (const m of toolMessages.values()) {
        if (m.tool?.status === 'running') {
          m.tool.status = 'cancelled'
          this.upsert(m)
        }
      }
      this.deps.emit({ type: 'cue', on: false })
    this.deps.emit({ type: 'thinking', on: false })
      this.deps.ears.agentThinking(false)
      await speaker.finish()
      if (this.turn !== turn) return
      turn.llmDone = true
      if (turn.drained) this.finishTurn(turn)
      else this.armDrainTimeout(turn)
    } catch (e) {
      if (this.turn !== turn) return
      this.deps.log(`turn failed: ${(e as Error).message}`)
      this.tr('turn.error', { message: (e as Error).message })
      assistant.text ||= `Something went wrong: ${(e as Error).message}`
      assistant.streaming = false
      this.upsert(assistant)
      this.finishTurn(turn)
    }
  }

  /** If the renderer never reports the audio drained (device error, closed window), do not hang in "speaking". */
  private armDrainTimeout(t: ActiveTurn): void {
    const waitMs = Math.round(t.speaker.busyForMs() + 10_000)
    const timer = setTimeout(() => {
      if (this.turn !== t || t.drained) return
      this.tr('turn.drain_timeout', { waitMs, chunksStarted: t.startedSeqs.size, chunksFinished: t.finishedSeqs.size })
      this.deps.log(`turn ${t.id}: playback never drained after ${waitMs} ms; finishing anyway`)
      this.finishTurn(t)
    }, waitMs)
    timer.unref?.()
  }

  private finishTurn(t: ActiveTurn): void {
    if (this.turn !== t) return
    if (this.mergeable?.turnId === t.id) this.mergeable = null
    const a = t.assistant
    if (a) {
      a.metrics = { ...a.metrics, totalMs: Date.now() - t.startedAt, fillers: t.speaker.fillers, interrupted: false }
      if (t.resume) {
        // the whole reply has now been heard
        a.spokenText = undefined
        a.unspokenText = undefined
      }
      this.upsert(a)
      this.deps.emit({ type: 'metrics', turnId: t.id, metrics: a.metrics })
    }
    this.tr('turn.end', {
      resumed: t.resume?.kind,
      interrupted: false,
      totalMs: Date.now() - t.startedAt,
      chars: a?.text.length ?? 0,
      chunks: t.startedSeqs.size,
      fillers: t.speaker.fillers,
      ttsDroppedFrames: edgeTtsStats.droppedFrames - t.ttsDroppedBefore,
      metrics: a?.metrics ?? {}
    })
    this.turn = null
    this.deps.ears.agentSpeaking(false)
    this.deps.ears.agentThinking(false)
    this.deps.emit({ type: 'cue', on: false })
    this.deps.emit({ type: 'thinking', on: false })
    this.sm.done()
    this.deps.emit({ type: 'context', snapshot: this.snapshot() })
    this.pumpAnnouncements()
  }

  private applySpokenSplit(t: ActiveTurn, a: ChatMessage, cut: CutPoint | null): void {
    const split = splitSpoken(a.text, [...t.chunks.values()], t.finishedSeqs, t.startedSeqs, cut)
    if (t.resume) {
      // a replay starts mid-text: what was heard is everything up to the new cut, not just this turn's chunks
      const full = a.text.replace(/\s+/g, ' ').trim()
      a.unspokenText = split.unspoken
      a.spokenText = split.unspoken ? full.slice(0, Math.max(0, full.length - split.unspoken.length)).trim() : full
    } else {
      a.spokenText = split.spoken
      a.unspokenText = split.unspoken
    }
    a.metrics = { ...a.metrics, spokenChars: split.spoken.length, unspokenChars: split.unspoken.length }
    this.upsert(a)
    this.deps.emit({ type: 'metrics', turnId: t.id, metrics: a.metrics })
  }

  cancelTurn(reason: string, keepInterrupted = false): void {
    const t = this.turn
    if (!t) return
    this.deps.log(`cancel turn ${t.id}: ${reason}`)
    this.turn = null
    if (this.mergeable?.turnId === t.id) this.mergeable = null
    t.controller.abort()
    this.deps.cancelAudio(t.id)
    this.deps.emit({ type: 'cue', on: false })
    this.deps.emit({ type: 'thinking', on: false })
    this.deps.emit({ type: 'duck', gain: 1 })
    this.deps.ears.agentSpeaking(false)
    this.deps.ears.agentThinking(false)
    // cut before it made a sound: kept so an empty interruption can answer it again (see silentCut)
    if (reason === 'barge-in' && t.user && t.startedSeqs.size === 0) this.silentCut = { userMsgId: t.user.id, text: t.user.text, via: t.user.via, at: Date.now(), retries: t.retries ?? 0 }
    let a = t.assistant
    if (a && reason === 'continuation' && t.startedSeqs.size === 0) {
      // the user was still talking; nothing was heard, so the reply never happened
      this.messages = this.messages.filter((m) => m.id !== a!.id)
      this.deps.store.deleteMessage(a.id)
      this.deps.emit({ type: 'message-removed', id: a.id })
      t.assistant = null
      a = null
    }
    if (a) {
      a.streaming = false
      if (a.text) {
        a.interrupted = true
        a.interruptedAt = Date.now()
        a.metrics = { ...a.metrics, interrupted: true, totalMs: Date.now() - t.startedAt, fillers: t.speaker.fillers }
        // provisional split now; refined when the renderer reports where the cut landed
        this.applySpokenSplit(t, a, null)
        this.cancelled = { turn: t, assistant: a }
        if (reason === 'barge-in') this.lastSpokenText = a.spokenText ?? ''
      } else {
        this.messages = this.messages.filter((m) => m.id !== a.id)
        this.cancelled = null
      }
      this.upsert(a)
    }
    for (const m of this.messages) {
      if (m.turnId === t.id && m.tool?.status === 'running') {
        m.tool.status = 'cancelled'
        m.tool.endedAt = Date.now()
        this.upsert(m)
      }
    }
    this.deps.trace({
      ev: 'turn.cancel',
      sid: this.sessionId,
      turn: t.id,
      reason,
      totalMs: Date.now() - t.startedAt,
      chars: a?.text.length ?? 0,
      chunksStarted: t.startedSeqs.size,
      chunksFinished: t.finishedSeqs.size,
      spokenText: a?.spokenText,
      unspokenText: a?.unspokenText,
      llmDone: t.llmDone,
      metrics: a?.metrics ?? {}
    })
    if (!keepInterrupted) this.sm.done()
  }

  cancel(): void {
    this.cancelTurn('user-cancel')
    this.stopReading()
  }

  // ---- read aloud / preview -------------------------------------------------------------
  async speakMessage(messageId: string): Promise<void> {
    const m = this.messages.find((x) => x.id === messageId)
    if (!m?.text) return
    await this.readText(m.text, this.style(this.deps.settings()).format, this.deps.settings().voice)
  }

  /** Speak a sample with `voice` on `engine` (default: the Edge voice list's engine), without changing settings. */
  async preview(voice: string, engine: TtsEngineId = 'edge'): Promise<void> {
    const s = this.deps.settings()
    const v: VoiceSettings = isCloudTts(engine)
      ? { ...s.voice, engine, cloud: { ...s.voice.cloud, [engine]: { ...s.voice.cloud?.[engine], voice } } }
      : engine === 'kokoro'
        ? { ...s.voice, engine, kokoroVoice: voice }
        : engine === 'pocket'
          ? { ...s.voice, engine, pocketVoice: voice }
          : { ...s.voice, engine, voice }
    await this.readText(`Hi, I'm ${s.agentName}. This is how I sound with this voice.`, 'plain', v)
  }

  async voices() {
    return this.edge.listVoices()
  }

  /** How long the Edge voice `voice` takes to answer new text right now, in ms (see voiceSpeed). */
  voiceSpeed(voice: string, runs = 3): Promise<number> {
    const v = this.deps.settings().voice
    return voiceSpeed(this.edge, voice, { runs, rate: v.rate, pitch: v.pitch })
  }

  /** True while a reply is being produced or spoken. */
  get busy(): boolean {
    return this.turn !== null
  }

  /** Voices and models a hosted provider offers (live listing where it has one). */
  catalog(provider: CloudTtsProvider): Promise<TtsCatalog> {
    const engine = this.deps.cloudTts?.[provider]
    if (!engine) return Promise.resolve({ provider, voices: [], models: [], error: 'not configured' })
    return engine.catalog()
  }

  /** The proxy or host settings changed: drop pooled sockets so the next sentence uses the new route. */
  resetTts(): void {
    for (const e of Object.values(this.deps.cloudTts ?? {})) e?.reset?.()
  }

  private async readText(text: string, format: PromptStyle['format'], voice: Settings['voice']): Promise<void> {
    this.stopReading()
    if (this.turn) this.cancelTurn('read-aloud')
    const id = `read-${crypto.randomUUID()}`
    const controller = new AbortController()
    this.readTurn = { id, controller }
    this.sm.think()
    this.deps.ears.agentSpeaking(true)
    const s = this.deps.settings()
    const engine = this.engineFor({ ...s, voice })
    const speaker = new Speaker(
      id,
      {
        engine,
        fallback: this.fallbackEngine(),
        voice,
        attempts: s.speech.ttsAttempts,
        degradeAfter: s.speech.ttsDegradeAfter,
        emit: (c) => {
          if (this.readTurn?.id === id) this.deps.emitAudio(c)
        },
        onDegraded: (reason) => this.engineDegraded(engine.name, reason),
        log: this.deps.log
      },
      controller.signal
    )
    const filter = new SpeakableFilter(format)
    const chunker = new SentenceChunker(s.speech.maxChars, s.speech.firstMinWords)
    for (const sentence of chunker.feed(filter.feed(text))) speaker.say(sentence)
    for (const sentence of chunker.flush()) speaker.say(sentence)
    await speaker.finish()
  }

  stopReading(): void {
    const r = this.readTurn
    if (!r) return
    this.readTurn = null
    r.controller.abort()
    this.deps.cancelAudio(r.id)
    this.deps.ears.agentSpeaking(false)
    if (!this.turn) this.sm.done()
  }

  // ---- memory confirmation ----------------------------------------------------------------
  confirmPending(id: string, accept: boolean): void {
    const p = this.pending
    if (!p || p.id !== id) return
    this.pending = null
    if (accept) {
      if (p.action === 'delete' && p.entryId !== undefined) this.deps.store.delete(p.entryId, 'user')
      else this.deps.store.upsert({ scopeId: GLOBAL_SCOPE, kind: p.kind, key: p.key, value: p.value, tags: p.tags, source: 'user' })
      this.deps.emit({ type: 'memory-changed' })
    }
    this.tr('memory.confirm', { action: p.action ?? 'save', key: p.key, accepted: accept })
    this.deps.emit({ type: 'memory-confirm', pending: null })
  }

  // ---- context ----------------------------------------------------------------------------
  snapshot(): ContextSnapshot {
    const s = this.deps.settings()
    const t = timeContext()
    return {
      now: t.now,
      timezone: t.timezone,
      location: s.location.mode === 'manual' ? s.location.manual || 'not set' : s.location.mode === 'ip' ? 'from IP (resolved each turn)' : 'off',
      project: this.pickedProject(s)?.name ?? (this.deps.appDir?.() ? 'this app' : 'none'),
      style: this.style(s).label,
      memoryEntries: this.deps.store.profile(this.scopeIds(s), s.memory.profileLimit).length,
      skills: this.deps.skills().filter((k) => k.enabled).map((k) => k.name),
      // only the names are used here; the model is what pc_explore would run on if it were called
      tools: Object.keys(this.tools(s, findModel(s.modelId) ?? findModel(DEFAULT_FALLBACK_MODEL_ID)!))
    }
  }

  // ---- helpers ----------------------------------------------------------------------------
  /** The engine the settings name, unless it is a remote one that is currently down (then the local fallback). */
  private engineFor(s: Settings): TtsEngine {
    const chosen = this.chosenEngine(s)
    if (chosen === this.system) return chosen
    if (chosen === this.kokoro) return this.kokoroCover() ?? chosen
    if (chosen === this.pocket) return this.pocketCover() ?? chosen
    return this.health(chosen.name).down ? this.fallbackEngine() : chosen
  }

  /**
   * Kokoro is picked but still loading (30-60 s): Edge speaks until it is ready, rather than the Windows
   * voice. Null once Kokoro is up, or when Edge is down too (then Kokoro's own null-while-loading
   * hands the sentence to the Windows voice).
   */
  private kokoroCover(): TtsEngine | null {
    if (!this.deps.kokoro || this.deps.kokoro.ready()) return null
    void this.deps.kokoro.start()
    return this.health('edge').down ? null : this.edge
  }

  /** Pocket TTS is picked but its server is still starting: Edge speaks until it answers, as for Kokoro. */
  private pocketCover(): TtsEngine | null {
    if (!this.deps.pocket || this.deps.pocket.ready()) return null
    void this.deps.pocket.start()
    return this.health('edge').down ? null : this.edge
  }

  private chosenEngine(s: Settings): TtsEngine {
    const id = s.voice.engine
    if (id === 'system') return this.system
    if (id === 'kokoro') return this.kokoro ?? this.system
    if (id === 'pocket') return this.pocket ?? this.edge
    if (isCloudTts(id)) return this.deps.cloudTts?.[id] ?? this.edge
    return this.edge
  }

  private health(name: TtsEngineId): EdgeHealth {
    let h = this.ttsHealth.get(name)
    if (!h) this.ttsHealth.set(name, (h = new EdgeHealth()))
    return h
  }

  private fallbackEngine(): TtsEngine {
    return this.kokoro ?? this.system
  }

  /** Speech settings for this turn: the first chunk grows with the engine's measured latency (see speech/pace). */
  private speechFor(s: Settings, engine: TtsEngine): SpeechSettings {
    const firstMinWords = firstChunkWords(s.speech, this.ttsLatency.get(engine.name))
    if (firstMinWords !== s.speech.firstMinWords) this.tr('tts.pace', { engine: engine.name, firstByteMs: this.ttsLatency.get(engine.name), firstMinWords })
    return { ...s.speech, firstMinWords }
  }

  /** The engine and voice actually speaking this turn, e.g. `Inworld, voice "Hana" (inworld-tts-2-flash)`. */
  private ttsSummary(s: Settings): string {
    const engine = this.engineFor(s)
    const chosen = this.chosenEngine(s)
    const fields = requestFields(s.voice, engine.name)
    let line = TTS_ENGINE_LABELS[engine.name]
    if (fields.voice && engine.name !== 'system') line += `, voice "${fields.voice.length > 40 ? `${fields.voice.slice(0, 38)}…` : fields.voice}"`
    if (fields.model) line += ` (${fields.model})`
    if (engine !== chosen) line += chosen === this.kokoro || chosen === this.pocket ? `, covering while ${TTS_ENGINE_LABELS[chosen.name]} loads` : `; the local fallback, because ${TTS_ENGINE_LABELS[chosen.name]} is down right now`
    return line
  }

  /** One line for the prompt about the voice actually speaking this turn, so the model never guesses. */
  private voiceLine(s: Settings): string {
    const engine = this.engineFor(s)
    const fields = requestFields(s.voice, engine.name)
    let line = this.ttsSummary(s)
    const cues = s.voice.expressive && isCloudTts(engine.name) && engine.acceptsTags?.(fields)
    line += cues
      ? '; delivery cues are on'
      : // without cues the voice reads every character: "*sigh*" or "heh heh" come out as words
        "; it reads plain text, no cue tags. This voice can't laugh, sigh, breathe or whisper, so never write sounds or actions (*sigh*, heh heh, *giggles*): they would be read out as words. If asked for one, say this voice can't, and that Inworld, Fish Audio or ElevenLabs v3/v4 can once Expressive cues is on in Settings > Voice output"
    return line
  }

  /** The delivery-cue guidance, when expressive mode is on and the current voice understands cues. */
  private expressiveBlock(s: Settings): string | undefined {
    if (!s.voice.expressive) return undefined
    const engine = this.engineFor(s)
    if (!isCloudTts(engine.name) || !engine.acceptsTags?.(requestFields(s.voice, engine.name))) return undefined
    return expressiveGuide(engine.name)
  }

  private engineDegraded(name: TtsEngineId, reason: string): void {
    if (name === 'system' || name === 'kokoro' || name === 'pocket') return
    const health = this.health(name)
    if (health.down) return // a turn that started on it just before a probe marked it down again
    const retryInMs = health.fail(reason)
    this.tr('tts.engine_down', { engine: name, retryInMs, reason: reason.slice(0, 120), fallback: this.fallbackEngine().name })
    if (this.kokoro) void this.deps.kokoro?.start()
    const label = TTS_ENGINE_LABELS[name]
    const why = /\b429\b/.test(reason) ? `${label} is rate-limiting us` : name === 'edge' ? 'Edge TTS is unreachable' : `${label} failed (${reason.slice(0, 220)})`
    this.toast('warn', this.kokoro
      ? `${why}; using the local Kokoro voice until it recovers (the Windows voice covers while Kokoro loads).`
      : `${why}; using the system voice until it recovers.`)
  }

  /** Between turns: check quietly whether the chosen remote voice works again, and switch back for the NEXT reply if so. */
  private probeEngine(s: Settings): void {
    const chosen = this.chosenEngine(s)
    if (chosen === this.system || chosen === this.kokoro || chosen === this.pocket) return
    const health = this.health(chosen.name)
    if (!health.probeDue()) return
    const check = async () => {
      const buf = await chosen.synth({ text: 'OK.', ...requestFields(s.voice, chosen.name), rate: s.voice.rate, pitch: s.voice.pitch }, AbortSignal.timeout(10_000))
      if (!buf?.length) throw new Error('empty audio')
    }
    void health.probe(check).then((r) => {
      this.tr('tts.engine_probe', { engine: chosen.name, ok: r.ok, reason: r.reason?.slice(0, 120), retryInMs: r.waitMs })
      if (r.ok) this.toast('info', `${TTS_ENGINE_LABELS[chosen.name]} voice is back.`)
    })
  }

  private style(s: Settings): PromptStyle {
    const all = [...BUILTIN_STYLES, ...this.deps.customStyles()]
    return all.find((x) => x.id === s.styleId) ?? all.find((x) => x.id === DEFAULT_STYLE_ID)!
  }

  private scopeIds(s: Settings): string[] {
    return s.projectId && s.projectId !== GLOBAL_SCOPE ? [GLOBAL_SCOPE, s.projectId] : [GLOBAL_SCOPE]
  }

  private pickedProject(s: Settings): Project | undefined {
    if (!s.projectId || s.projectId === GLOBAL_SCOPE) return undefined
    return this.deps.store.projects().find((p) => p.id === s.projectId)
  }

  /** The active project for the prompt, with its folder: the picked one, else this app's own code when it runs from source. */
  /** The last few messages before the current one, for runbooks that need "that thing" filled in. */
  private recentText(): string {
    return this.messages
      .slice(0, -1)
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim())
      .slice(-3)
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text.replace(/\s+/g, ' ').slice(0, 400)}`)
      .join('\n')
  }

  /**
   * Something happened that is not a user message (a Claude Code session finished, the clock ticked): the runbook
   * that reacts to it, if any, starts in the background. `text` is a one-line description for {{text}}.
   */
  onEvent(type: string, fields: Record<string, unknown>, text: string): void {
    try {
      const s = this.deps.settings()
      const list = this.deps.playbooks?.() ?? []
      if (!list.length || s.playbooks.maxInjected <= 0) return
      const fired = this.playbookEngine.onEvent(list, type, fields, { ...s.playbooks }, (ev, data) => this.tr(ev, data))
      if (!fired) return
      const rb = list.find((p) => p.id === fired.id)
      if (rb) this.runbooks.start(rb, { text, recent: '', fields })
    } catch (e) {
      this.deps.log(`runbook event ${type} failed: ${(e as Error).message}`)
    }
  }

  private clock: ReturnType<typeof setTimeout> | null = null

  /**
   * Every whole minute, for the runbooks that listen: clock.tick, the schedule event (each runbook takes the
   * minutes its schedule names) and cc.idle for sessions that have sat finished for a while.
   */
  startClock(now: () => Date = () => new Date()): void {
    if (this.clock) return
    const schedule = (): void => {
      const d = now()
      this.clock = setTimeout(tick, 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 50)
      this.clock.unref?.()
    }
    const tick = (): void => {
      try {
        const list = (this.deps.playbooks?.() ?? []).filter((p) => p.enabled && p.kind === 'runbook')
        const d = now()
        if (list.some((p) => listensTo(p, 'clock.tick'))) {
          const fields = this.clockFields(d)
          this.onEvent('clock.tick', fields, `It is ${fields.time} on ${fields.weekday}.`)
        }
        if (list.some((p) => listensTo(p, 'schedule'))) {
          const fields = this.clockFields(d)
          this.onEvent('schedule', fields, `It is ${fields.time} on ${fields.weekday}.`)
        }
        if (list.some((p) => listensTo(p, 'cc.idle'))) {
          for (const s of this.deps.claude?.list() ?? []) {
            if (s.status !== 'idle' || !s.sdkSessionId) continue
            const idleMinutes = Math.floor((d.getTime() - s.updatedAt) / 60_000)
            if (!IDLE_MARKS.has(idleMinutes) && !(idleMinutes > 60 && idleMinutes % 30 === 0)) continue
            this.onEvent('cc.idle', { session: s.name, sessionId: s.id, idleMinutes, summary: s.lastSummary.slice(0, 2000) }, `The Claude Code session "${s.name}" has been idle for ${idleMinutes} minutes.`)
          }
        }
      } finally {
        schedule()
      }
    }
    schedule()
  }

  /** Once, when the app has started and the playbooks are loaded: the app.start event. */
  appStarted(d: Date = new Date()): void {
    const c = this.clockFields(d)
    const sessions = this.deps.claude?.list() ?? []
    this.onEvent('app.start', { time: c.time, hour: c.hour, minute: c.minute, weekday: c.weekday, sessions: sessions.length, sessionsWaiting: c.sessionsWaiting }, `The app started at ${String(c.time)} on ${String(c.weekday)}.`)
  }

  stopClock(): void {
    if (this.clock) clearTimeout(this.clock)
    this.clock = null
  }

  /** What a clock.tick carries: the time, and how the Claude Code sessions stand. */
  clockFields(d: Date): Record<string, unknown> {
    const pad = (n: number): string => String(n).padStart(2, '0')
    const sessions = this.deps.claude?.list() ?? []
    const waiting = sessions.filter((x) => x.status === 'needs_input' || x.status === 'needs_permission')
    const names = waiting.map((x) => x.name)
    return {
      time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      hour: d.getHours(),
      minute: d.getMinutes(),
      weekday: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][d.getDay()],
      sessionsWaiting: waiting.length,
      waitingNames: names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''),
      oldestWaitMinutes: waiting.length ? Math.floor((d.getTime() - Math.min(...waiting.map((x) => x.updatedAt))) / 60_000) : 0,
      sessionsWorking: sessions.filter((x) => x.status === 'running').length
    }
  }

  /** Runs saved on disk pick up again: one waiting for a reply waits on, one cut off mid-step is marked so. */
  resumeRunbooks(): void {
    const saved = this.deps.runbookStore?.load() ?? []
    if (saved.length) this.runbooks.resume(saved, (id) => this.deps.playbooks?.().find((p) => p.id === id))
  }

  /** The background model for runbook steps: the chat model when its provider has a key, else any keyed one. */
  private async backgroundGenerate(prompt: string, signal: AbortSignal): Promise<{ text: string; inputTokens?: number; outputTokens?: number }> {
    const s = this.deps.settings()
    const model = resolveModel(s.modelId, this.deps.keys)?.model ?? findModel(DEFAULT_FALLBACK_MODEL_ID)
    if (!model) throw new Error('no chat model has a key')
    const r = await generateText({ model: this.factory.create(model).model, prompt, maxOutputTokens: 800, temperature: 0.2, abortSignal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]) })
    return { text: r.text, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens }
  }

  /** A runbook's tool step: only the allowed tools, run the way a turn runs them. */
  private async runbookTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    if (!(RUNBOOK_TOOLS as readonly string[]).includes(name)) throw new Error(`${name} is not allowed in a runbook`)
    const s = this.deps.settings()
    const model = resolveModel(s.modelId, this.deps.keys)?.model ?? findModel(DEFAULT_FALLBACK_MODEL_ID)!
    const t = this.tools(s, model)[name] as unknown as { execute?: (a: unknown, o: unknown) => Promise<unknown> } | undefined
    if (!t?.execute) throw new Error(`${name} is not available right now`)
    return t.execute(args, { toolCallId: `runbook-${crypto.randomUUID()}`, messages: [], abortSignal: signal })
  }

  /**
   * A runbook's claude step: a new session in plan mode, so it changes nothing until its plan is approved, or a
   * message to one that exists (it works in that session's own mode, behind the fence as always).
   */
  private runbookClaude(target: { name?: string; session?: string }, prompt: string, folder: 'app' | 'sandbox'): { ok: boolean; note: string } {
    const s = this.deps.settings()
    if (!this.claudeOn(s)) return { ok: false, note: 'Claude Code sessions are switched off in Settings' }
    if (target.session) {
      const want = target.session.trim().toLowerCase()
      const found = this.deps.claude!.list().find((x) => x.id === target.session || x.name.toLowerCase() === want)
      if (!found) return { ok: false, note: `there is no Claude Code session called "${target.session}"` }
      this.follow?.track({ sessionId: found.id, session: found.name, ask: this.lastAsk(), task: prompt, from: 'runbook' })
      const sent = this.deps.claude!.send(found.id, prompt)
      return sent.ok ? { ok: true, note: `told "${found.name}"${sent.queued ? ' (queued behind its current work)' : ''}` } : { ok: false, note: sent.error }
    }
    const name = target.name ?? 'job'
    const appDir = folder === 'app' ? (this.deps.appDir?.() ?? null) : null
    if (folder === 'app' && !appDir) return { ok: false, note: "this app's own folder is not known (it is not running from source)" }
    const r = this.deps.claude!.start(name, prompt, { folder: appDir ?? undefined, mode: 'plan' })
    return r.ok ? { ok: true, note: `started "${r.session.name}" in plan mode` } : { ok: false, note: r.error }
  }

  private turnFacts(text: string, via: string, s: Settings): TurnFacts {
    const picked = this.pickedProject(s)
    return {
      text,
      via: via === 'voice' ? 'voice' : 'typed',
      project: picked?.name ?? '',
      projectId: picked?.id ?? '',
      turnIndex: Math.max(0, this.messages.filter((m) => m.role === 'user').length - 1),
      fromSplit: false
    }
  }

  /**
   * Ask Jev what the playbooks need to know about this message, when any enabled playbook needs it and there is a
   * key. One request; the answers, a timeout or an error are traced under the turn. Resolves to null without answers.
   */
  /** What Jev would be asked about `text`, or null when no enabled playbook needs it (or there is no key). */
  private jevPlan(text: string, via: string, s: Settings): { jev: JevClient; plan: ReturnType<typeof planJev>; questions: QuestionMap; key: string } | null {
    const jev = this.deps.jev
    if (!jev || !s.playbooks.useJev || s.playbooks.maxInjected <= 0 || !jev.configured()) return null
    const list = this.deps.playbooks?.() ?? []
    const plan = planJev(list, this.turnFacts(text, via, s), { ...s.playbooks })
    if (!plan.root && !plan.asks.length) return null
    const questions = turnQuestions(plan)
    return { jev, plan, questions, key: Object.keys(questions).sort().join('|') }
  }

  /**
   * The user just stopped talking: ask Jev now, on the partial transcript, while the final one is still being decoded.
   * The turn reuses the answer when the final text says the same thing, so the reply doesn't wait ~250 ms for Jev.
   */
  private askJevEarly(): void {
    this.jevEarly = null
    try {
      const s = this.deps.settings()
      const segs = this.segmentBuffer?.texts ?? []
      let text = segs.reduce((acc, t) => mergeTexts(acc, t ?? ''), '')
      text = mergeTexts(text, this.lastPartial)
      if (this.mergePending) text = mergeTexts(this.mergePending.text, text)
      text = text.trim()
      if (!text) return
      const asked = this.jevPlan(text, 'voice', s)
      if (!asked) return
      const skip = new Set([this.segmentBuffer?.userMsgId, this.mergePending?.userMsgId])
      const earlier = this.messages.filter((m) => !skip.has(m.id))
      const ask = asked.jev.ask(turnState(text, earlier), asked.questions, { timeoutMs: s.playbooks.jevTimeoutMs })
      ask.catch(() => undefined) // read by the turn, or dropped; never an unhandled rejection
      this.jevEarly = { text, key: asked.key, at: Date.now(), ask }
    } catch (e) {
      this.deps.log(`jev (early) failed: ${(e as Error).message}`)
    }
  }

  private startJev(text: string, via: string, s: Settings): Promise<JevFacts | null> | null {
    try {
      const asked = this.jevPlan(text, via, s)
      const early = this.jevEarly
      this.jevEarly = null
      if (!asked) return null
      const { jev, plan, questions } = asked
      // this turn's buffer: a late answer for a turn that was cancelled must not land under the next one
      const buf = this.playbookEvents
      const earlier = this.messages.slice(0, -1)
      const timeoutMs = s.playbooks.jevTimeoutMs
      const reuse = via === 'voice' && early !== null && early.key === asked.key && Date.now() - early.at < JEV_EARLY_MAX_AGE_MS && sameMessage(early.text, text)
      const ask = reuse ? early.ask : jev.ask(turnState(text, earlier), questions, { timeoutMs })
      return ask.then(
        (r) => {
          buf.push(['jev.request', { questions: Object.keys(questions), ms: r.ms, inputTokens: r.inputTokens, costUsd: r.usd, model: r.model, ...(reuse ? { early: true } : {}) }])
          for (const a of describeAnswers(r.answers)) buf.push(['jev.answer', a])
          return readAnswers(r.answers, plan, s.playbooks.intentMin)
        },
        (e: unknown) => {
          const err = e instanceof JevError ? e : new JevError((e as Error)?.message ?? String(e), 'network')
          if (err.kind === 'timeout') buf.push(['jev.timeout', { ms: timeoutMs, questions: Object.keys(questions) }])
          else buf.push(['jev.error', { kind: err.kind, status: err.status, message: err.message }])
          return null
        }
      )
    } catch (e) {
      this.deps.log(`jev failed: ${(e as Error).message}`)
      return null
    }
  }

  /** Which playbooks fire on this message, and the instructions they add to the reply's prompt. */
  private async playbooksFor(text: string, via: string, s: Settings, jevTurn: Promise<JevFacts | null> | null): Promise<ReturnType<PlaybookEngine['onUserTurn']>> {
    try {
      const list = this.deps.playbooks?.() ?? []
      if (!list.length || s.playbooks.maxInjected <= 0) return { block: '', fired: [] }
      const jev = (await jevTurn) ?? undefined
      return this.playbookEngine.onUserTurn(list, this.turnFacts(text, via, s), { maxInjected: s.playbooks.maxInjected, injectMaxChars: s.playbooks.injectMaxChars, tuning: { ...s.playbooks } }, jev)
    } catch (e) {
      // a playbook must never cost the user a reply
      this.deps.log(`playbooks failed: ${(e as Error).message}`)
      return { block: '', fired: [] }
    }
  }

  private projectName(s: Settings): string {
    const picked = this.pickedProject(s)
    if (picked) return picked.path ? `${picked.name}, in the folder ${picked.path}` : picked.name
    const app = this.deps.appDir?.()
    return app ? `this app itself (your own source code), in the folder ${app}` : 'none'
  }

  /** The project a session works in (its folder, a sub-folder of it, or linked to it by hand), with its notes. */
  private projectOf(cs: CcSession): { name: string; description?: string; notes?: string } | undefined {
    const norm = (p: string): string => p.replaceAll('\\', '/').replace(/[/]+$/, '').toLowerCase()
    const at = norm(cs.workspace)
    const p = this.deps.store.projects().find((x) => x.sessionIds?.includes(cs.id) || (!!x.path && (at === norm(x.path) || at.startsWith(`${norm(x.path)}/`))))
    return p ? { name: p.name, description: p.description, notes: formatNotes(this.deps.store.notes(p.id)) } : undefined
  }

  /**
   * The full brief for a Claude Code session: the voice model's task plus the recent conversation, rewritten by the
   * handoff model (Settings, else this turn's model). Falls back to the task as it was on any failure.
   */
  private async handoffBrief(task: string, cs: CcSession, isNew: boolean, turnModel: ModelInfo, s: Settings, callId?: string): Promise<string> {
    const h = { ...DEFAULT_HANDOFF, ...(s.claude.handoff ?? {}) }
    const model = (h.model && findModel(h.model)) || turnModel
    const turns = this.messages
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.streaming && m.text.trim())
      .slice(-Math.max(2, h.turns))
      .map((m) => ({ role: m.role as 'user' | 'assistant', text: m.spokenText && m.interrupted ? m.spokenText : m.text }))
    const t0 = Date.now()
    let inputTokens = 0
    let outputTokens = 0
    const r = await writeHandoff(
      { task, turns, project: this.projectName(s), sessionProject: this.projectOf(cs), session: { name: cs.name, workspace: cs.workspace, external: cs.external, folders: cs.folders, isNew, lastSummary: cs.lastSummary } },
      async (system, prompt) => {
        const out = await generateText({ model: this.factory.create(model).model, system, prompt, maxOutputTokens: HANDOFF_MAX_TOKENS, temperature: 0.2, abortSignal: AbortSignal.timeout(45_000) })
        inputTokens = out.usage.inputTokens ?? 0
        outputTokens = out.usage.outputTokens ?? 0
        return out.text
      }
    )
    this.tr('claude.handoff', { session: cs.name, model: model.id, ms: Date.now() - t0, rewritten: r.rewritten, taskChars: task.length, briefChars: r.text.length, turns: turns.length, inputTokens, outputTokens, ...(r.error ? { error: r.error } : {}) })
    // the step in the chat shows what the session was actually handed
    const step = callId ? this.messages.find((m) => m.id === callId && m.role === 'tool') : undefined
    if (step?.tool) {
      step.tool.briefs = [...(step.tool.briefs ?? []), { session: cs.name, text: r.text }]
      this.upsert(step)
    }
    return r.text
  }

  /**
   * Follow-through on Claude Code sessions (core/claude/followup), set by the main process once both exist: jobs the
   * assistant hands over are tracked here, and its open questions are put in front of the voice model.
   */
  follow?: FollowThrough
  /** The board tidy (core/linear/tidy), set by the main process: the linear_tidy tools exist when it is. */
  board?: BoardKeeper

  /** What the user last said, word for word: the measure a finished job is checked against. */
  private lastAsk(): string {
    return this.messages
      .filter((m) => m.role === 'user' && m.text.trim())
      .slice(-3)
      .map((m) => m.text.replace(/\s+/g, ' ').trim())
      .join('\n\n')
  }

  /** Reviewed jobs that still want the user, as lines under the session list in the prompt. */
  private waitingForUser(): string {
    const block = this.follow ? waitingBlock(this.follow.reports()) : ''
    return block ? `\n\nFinished jobs waiting on the user (claude_reports reads them; action "send" sends a suggested step, "reply" passes on their answer):\n${block}` : ''
  }

  /** The board tidy's model call: the same model as the session check, with room for a long list of moves. */
  boardReview(system: string, prompt: string): Promise<string> {
    return this.followReview(system, prompt, 6000, 90_000)
  }

  /** The model call that checks a finished session's reply against what was asked (Settings, else the chat model). */
  async followReview(system: string, prompt: string, maxOutputTokens = 1500, timeoutMs?: number): Promise<string> {
    const s = this.deps.settings()
    const f = { ...DEFAULT_FOLLOW, ...(s.claude.followUp ?? {}) }
    const model = (f.model && findModel(f.model)) || resolveModel(s.modelId, this.deps.keys)?.model || findModel(DEFAULT_FALLBACK_MODEL_ID)!
    const t0 = Date.now()
    const out = await generateText({ model: this.factory.create(model).model, system, prompt, maxOutputTokens, temperature: 0, abortSignal: AbortSignal.timeout(timeoutMs ?? s.sessions.reviewTimeoutMs) })
    this.tr('follow.model', { model: model.id, ms: Date.now() - t0, inputTokens: out.usage.inputTokens ?? 0, outputTokens: out.usage.outputTokens ?? 0 })
    return out.text
  }

  /** The read-only PC tools are offered when they are on and at least one folder is approved. */
  private exploreOn(s: Settings): boolean {
    return !!s.explore?.enabled && this.explorer.roots().length > 0
  }

  /** What an approved folder is: what was said when it was approved or typed in Settings, else what the app knows of it. */
  private rootNote(root: string): { about?: string; readOnly?: boolean } {
    const saved = noteFor(this.deps.settings().explore?.notes, root)
    return { about: saved?.about || this.knownFolder(root), readOnly: !!saved?.readOnly }
  }

  /** A folder the app already knows by another name: its own source, a project, the Claude Code workspace, a drive. */
  private knownFolder(root: string): string | undefined {
    const app = this.deps.appDir?.()
    if (app && samePath(app, root)) return "This app's own source code (the voice assistant)"
    const project = this.deps.store.projects().find((p) => p.path && samePath(p.path, root))
    if (project) return `Project "${project.name}"${project.description ? `: ${project.description}` : ''}`
    const ws = this.deps.settings().claude?.workspaceRoot
    if (ws && samePath(ws, root)) return 'The Claude Code workspace: where its sessions get their folders'
    if (/^[a-z]:[\\/]?$/i.test(root)) return `The whole ${root[0]!.toUpperCase()} drive`
    return undefined
  }

  /** pc_explore: hand the goal to the explorer module, on the model this turn runs on. The module has its own caps. */
  private async exploreWith(goal: string, mayEdit: boolean, model: ModelInfo, s: Settings, signal?: AbortSignal): Promise<unknown> {
    let lm
    try {
      lm = this.factory.create(model).model
    } catch (e) {
      return { status: 'error', note: `The explorer has no model to run on (${(e as Error).message}). Use pc_find, pc_list and pc_read yourself.` }
    }
    return this.explorer.run({
      goal,
      mayEdit,
      model: lm,
      context: `The user's active project: ${this.projectName(s)}.`,
      signal,
      trace: (ev, data) => this.tr(ev, { ...data, ...(ev === 'explore.start' ? { model: model.id, mayEdit } : {}) })
    })
  }

  /** The drafter for playbook_write: the turn's own model writes the file; tokens are traced like the explorer's. */
  private async draftPlaybook(brief: string, current: { id: string; source: string } | undefined, model: ModelInfo): Promise<DraftResult> {
    const admin = this.deps.playbookAdmin!
    const lm = this.factory.create(model).model
    const state = admin.state()
    const ok = state.playbooks.filter((p) => p.ok)
    // two examples to imitate: ideally one with a condition and one with phrases, never the one being changed
    const pool = ok.filter((p) => p.id !== current?.id)
    const examples = [pool.find((p) => p.when), pool.find((p) => p.said?.length) ?? pool.find((p) => !p.when)].filter((p, i, a): p is NonNullable<typeof p> => !!p && a.indexOf(p) === i).map((p) => p.source)
    let inputTokens = 0
    let outputTokens = 0
    const generate = async (system: string, prompt: string): Promise<string> => {
      const r = await generateText({ model: lm, system, prompt, maxOutputTokens: 1200, temperature: 0.2, abortSignal: AbortSignal.timeout(45_000) })
      inputTokens += r.usage.inputTokens ?? 0
      outputTokens += r.usage.outputTokens ?? 0
      return r.text
    }
    try {
      return await draftPlaybook({ brief, current, taken: state.playbooks.map((p) => p.id), examples, jev: state.jev === 'ready' }, generate)
    } finally {
      this.tr('playbook.usage', { model: model.id, inputTokens, outputTokens })
    }
  }

  /** Profile entries, BM25-relevant entries and matching lines from past sessions, as prompt lines. */
  private memoryBlock(userText: string, s: Settings): { block: string; profile: number; relevant: number; history: number } {
    const scopes = this.scopeIds(s)
    const max = s.memory.hintMaxChars
    const profile = this.deps.store.profile(scopes, s.memory.profileLimit)
    const relevant = this.deps.store.relevant(userText, scopes, s.memory.relevantLimit, s.memory.relevantMinScore)
    const seen = new Set<number>()
    const lines: string[] = []
    let relevantCount = 0
    for (const e of profile) {
      seen.add(e.id)
      lines.push(`- ${e.key}: ${clip(e.value, max)}${e.scopeId !== GLOBAL_SCOPE ? ' (project)' : ''}`)
    }
    for (const e of relevant) {
      if (seen.has(e.id)) continue
      seen.add(e.id)
      relevantCount++
      lines.push(`- ${e.key}: ${clip(e.value, max)} (${e.kind}, ${relativeTime(e.updatedAt)}${e.scopeId !== GLOBAL_SCOPE ? ', project' : ''})`)
    }
    const history = this.deps.store.searchHistory(userText, this.sessionId, s.memory.historyHits, s.memory.relevantMinScore)
    for (const h of history) {
      const who = h.role === 'user' ? s.userName : 'you'
      lines.push(`- ${relativeTime(h.createdAt)}, in "${clip(h.sessionTitle, 40)}", ${who} said: "${clip(h.text, max)}"`)
    }
    return { block: lines.join('\n'), profile: profile.length, relevant: relevantCount, history: history.length }
  }

  private tools(s: Settings, model: ModelInfo): ToolSet {
    const tools: ToolSet = {
      current_time: currentTimeTool,
      ...memoryTools({
        store: this.deps.store,
        scopeIds: () => this.scopeIds(s),
        activeScope: () => (s.projectId && s.projectId !== GLOBAL_SCOPE ? s.projectId : GLOBAL_SCOPE),
        sessionId: () => this.sessionId,
        confirmBeforeSave: () => s.behaviour.confirmBeforeSave,
        requestConfirm: (p) => {
          this.pending = p
          this.deps.emit({ type: 'memory-confirm', pending: p })
        },
        changed: () => this.deps.emit({ type: 'memory-changed' })
      })
    }
    Object.assign(
      tools,
      projectTools({
        store: this.deps.store,
        folders: () => this.deps.claude?.folders() ?? [],
        activate: (id) => this.deps.activateProject?.(id),
        changed: () => this.deps.emit({ type: 'projects-changed' }),
        show: (id) => this.deps.emit({ type: 'open-project', id }),
        activeId: () => (s.projectId && s.projectId !== GLOBAL_SCOPE ? s.projectId : ''),
        claude: this.claudeOn(s) ? this.deps.claude : undefined
      })
    )
    if (this.deps.traceEvents) Object.assign(tools, diagnosticsTools({ events: this.deps.traceEvents }))
    if (this.deps.search.configured()) Object.assign(tools, searchTools(this.deps.search))
    // a folder can be asked for even while none is approved; the read tools need at least one
    const approvals = s.explore?.enabled && this.deps.explore?.save ? this.approvals : undefined
    if (this.exploreOn(s) || approvals) {
      Object.assign(tools, exploreTools({ module: this.explorer, read: this.exploreOn(s), approvals, run: s.explore.agent ? (goal, mayEdit, signal) => this.exploreWith(goal, mayEdit, model, s, signal) : undefined }))
    }
    if (this.deps.mcp.enabled()) Object.assign(tools, mcpTools(this.deps.mcp))
    if (this.claudeOn(s)) {
      const h = { ...DEFAULT_HANDOFF, ...(s.claude.handoff ?? {}) }
      const follow = this.follow
      Object.assign(
        tools,
        claudeTools(this.deps.claude!, {
          ...(h.enabled ? { handoff: (task, cs, isNew, callId) => this.handoffBrief(task, cs, isNew, model, s, callId) } : {}),
          ...(follow ? { track: (cs, task, issue) => follow.track({ sessionId: cs.id, session: cs.name, ask: this.lastAsk(), task, issue, from: 'assistant' }), retask: (id, text) => follow.setTask(id, text) } : {})
        })
      )
      if (follow) Object.assign(tools, reportTools(follow))
    }
    if (this.deps.diagrams) Object.assign(tools, diagramTools(this.deps.diagrams, () => this.sessionId))
    if (this.deps.linear?.configured) Object.assign(tools, linearTools(this.deps.linear, this.linearConfirms))
    if (this.deps.linear?.configured && this.board) Object.assign(tools, tidyTools(this.board))
    const admin = this.deps.playbookAdmin
    if (admin) {
      Object.assign(
        tools,
        playbookTools({
          admin,
          draft: (brief, current) => this.draftPlaybook(brief, current, model),
          replay: admin.replay?.bind(admin),
          trace: (ev, data) => this.tr(ev, data),
          pendingDeletes: this.playbookDeletes
        })
      )
    }
    return tools
  }

  private claudeOn(s: Settings): boolean {
    return !!this.deps.claude && s.claude.enabled
  }

  // ---- proactive speech (Claude session events) --------------------------------------------
  private announceQueue: string[] = []
  private announceTimer: ReturnType<typeof setTimeout> | null = null

  /** Say something unprompted (a session has a question, a job finished). Waits for a quiet moment; never cuts anyone off. */
  announce(text: string): void {
    const clean = text.trim()
    if (!clean) return
    this.announceQueue.push(clean)
    this.tr('announce.queued', { text: clean, queued: this.announceQueue.length })
    this.pumpAnnouncements()
  }

  private pumpAnnouncements(): void {
    if (this.announceTimer || !this.announceQueue.length) return
    const quiet = !this.turn && (this.sm.state === 'idle' || this.sm.state === 'listening')
    if (quiet) {
      void this.speakAnnouncement(this.announceQueue.splice(0).join('\n\n'))
      return
    }
    this.announceTimer = setTimeout(() => {
      this.announceTimer = null
      this.pumpAnnouncements()
    }, 800)
    this.announceTimer.unref?.()
  }

  private async speakAnnouncement(text: string): Promise<void> {
    const settings = this.deps.settings()
    const turnId = crypto.randomUUID()
    const controller = new AbortController()
    const silent = !this.micOn && !settings.behaviour.speakTypedReplies
    const speaker = this.newSpeaker(turnId, settings, silent, controller)
    const assistant: ChatMessage = { id: crypto.randomUUID(), turnId, sessionId: this.sessionId, role: 'assistant', text, createdAt: Date.now() }
    const turn: ActiveTurn = {
      id: turnId,
      controller,
      assistant,
      chunks: new Map(),
      startedSeqs: new Set(),
      finishedSeqs: new Set(),
      speaker,
      llmDone: false,
      drained: false,
      startedAt: Date.now(),
      ttsDroppedBefore: edgeTtsStats.droppedFrames
    }
    this.turn = turn
    this.mergeable = null
    this.upsert(assistant)
    this.sm.think()
    this.deps.ears.agentSpeaking(true)
    this.tr('turn.announce', { text })

    const filter = new SpeakableFilter(this.style(settings).format)
    const chunker = new SentenceChunker(settings.speech.maxChars, settings.speech.firstMinWords)
    for (const sentence of chunker.feed(filter.feed(text))) speaker.say(sentence)
    for (const sentence of chunker.flush()) speaker.say(sentence)
    try {
      await speaker.finish()
      if (this.turn !== turn) return
      turn.llmDone = true
      if (silent || turn.drained) this.finishTurn(turn)
      else this.armDrainTimeout(turn)
    } catch (e) {
      if (this.turn !== turn) return
      this.deps.log(`announcement failed: ${(e as Error).message}`)
      this.finishTurn(turn)
    }
  }

  private upsert(m: ChatMessage): void {
    const idx = this.messages.findIndex((x) => x.id === m.id)
    if (idx >= 0) this.messages[idx] = m
    else if (m.role === 'tool') {
      // a tool ran before the reply it belongs to, so it reads above that reply
      const reply = this.messages.findIndex((x) => x.turnId === m.turnId && x.role === 'assistant')
      if (reply >= 0) {
        m.createdAt = Math.min(m.createdAt, this.messages[reply]!.createdAt - 1)
        this.messages.splice(reply, 0, m)
      } else this.messages.push(m)
    } else this.messages.push(m)
    if (m.streaming) this.flusher.push(m.id, m)
    else this.flusher.now(m.id, m)
  }

  private modelNotice = ''
  /** One toast per situation: no keys at all, or the configured model standing aside for a keyed provider. */
  private noticeModelChoice(resolved: ReturnType<typeof resolveModel>): void {
    const key = resolved ? (resolved.substituted ? `${resolved.substituted.from.id}>${resolved.model.id}` : '') : 'none'
    if (key === this.modelNotice) return
    this.modelNotice = key
    if (!resolved) this.toast('warn', 'No API key for any provider yet. Add one in Settings \u2192 Providers.')
    else if (resolved.substituted) this.toast('info', `No key for ${resolved.substituted.from.providerLabel}: using ${resolved.model.label} (${resolved.model.providerLabel}).`)
  }

  private toast(kind: 'info' | 'warn' | 'error', text: string): void {
    this.tr('ui.toast', { kind, text })
    this.deps.emit({ type: 'toast', toast: { id: crypto.randomUUID(), kind, text } })
  }
}

/** Room for a hand-off brief (about 700 words) plus the thinking the newer Claude models do before writing it. */
const HANDOFF_MAX_TOKENS = 4000

/** Reasoning effort raised for a thinking turn, on whichever provider the turn runs. */
function thinkingBrain(b: BrainSettings, effort: 'medium' | 'high'): BrainSettings {
  return { ...b, claudeEffort: effort, openaiReasoningEffort: effort, groqReasoningEffort: effort }
}
