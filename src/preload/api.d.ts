import type { DiagramCheck, DiagramDoc, DiagramSummary } from '@shared/diagram'
import type { ConsoleEntry } from '@shared/console'
import type { SessionUsage } from '@shared/usage'
import type { LinearBoard, LinearIssueCreate, LinearIssueDetail, LinearIssuePatch, LinearJob, LinearSend, TidyApplied, TidyResult } from '@shared/linear'
import type { SessionReport } from '@shared/followup'
import type { CcAccount, CcAnswer, CcEffort, CcEvent, CcExternal, CcFile, CcFileContent, CcFileSaved, CcMode, CcResult, CcSession, CcUsage } from '@shared/claude'
import type {
  KeyName,
  PlaybookEvalResult,
  PlaybookLabel,
  RunbookRun,
  PlaybookCheck,
  PlaybookIssue,
  PlaybookSaveResult,
  PlaybooksState,
  PlaybookTestRow,
  AgentEvent,
  AudioChunk,
  ChatMessage,
  CloudTtsProvider,
  ContextSnapshot,
  KeyStatus,
  LogFileInfo,
  LogLevel,
  McpServerConfig,
  McpServerStatus,
  EdgeRouteState,
  MemoryEntry,
  MemoryHistoryEntry,
  MemoryScope,
  ProjectNote,
  ProjectNoteKind,
  ProjectNotePatch,
  ModelInfo,
  Project,
  PromptStyle,
  Provider,
  ServiceStatus,
  Session,
  SessionAnalysis,
  SessionSummary,
  Settings,
  Skill,
  StyleDraft,
  TraceEvent,
  TtsCatalog,
  TtsEngineId,
  TuningSuggestion,
  VoiceInfo
} from '../shared/types'

export interface VoiceAgentApi {
  settings: {
    get(): Promise<Settings>
    set(patch: Partial<Settings>): Promise<Settings>
  }
  models: { list(): Promise<ModelInfo[]> }
  keys: {
    status(): Promise<KeyStatus[]>
    set(provider: KeyName, key: string): Promise<KeyStatus[]>
  }
  chat: {
    send(text: string): Promise<void>
    cancel(): Promise<void>
    history(sessionId?: string): Promise<ChatMessage[]>
  }
  voice: {
    start(): Promise<void>
    stop(): Promise<void>
    sendFrame(pcm: ArrayBuffer): void
  }
  /** Training recording mode (RECORD_TRAINING_DATA=1): a raw, unprocessed copy of the mic. */
  training: {
    config(): Promise<{ enabled: boolean }>
    tapStart(info: { sampleRate: number; device: string; processing: Record<string, unknown> }): Promise<void>
    tapStop(): void
    /** Float32 mono samples at the tap's native rate. */
    sendFrame(pcm: ArrayBuffer): void
  }
  speak: {
    message(messageId: string): Promise<void>
    stop(): Promise<void>
    preview(voice: string, engine?: TtsEngineId): Promise<void>
    catalog(provider: CloudTtsProvider): Promise<TtsCatalog>
    /** The automatic Edge route: what it uses now, and the ranking behind it. */
    route(): Promise<EdgeRouteState>
    /** Test every route again now (the Settings "Test all" button). */
    testRoutes(): Promise<EdgeRouteState>
    /** Time an Edge voice on new text: ms until a sentence's audio is ready (median of 3). */
    speed(voice: string): Promise<number>
    /** Load Kokoro now (skips the back-off after a failed load); true once it is ready. */
    startKokoro(): Promise<boolean>
    /** Start the local Pocket TTS server now (it otherwise starts on the first sentence). */
    startPocket(): Promise<boolean>
    voices(): Promise<VoiceInfo[]>
  }
  playback: {
    /** `emittedAt` is the chunk's main-process emit time, echoed back so main can time the renderer stage. */
    started(turnId: string, seq: number, emittedAt?: number): void
    finished(turnId: string, seq: number): void
    /** The chunk that was playing when the turn was cancelled, and how far into it the cut landed. */
    cancelled(turnId: string, seq: number, offsetS: number, durationS: number): void
    drained(turnId: string): void
  }
  styles: {
    list(): Promise<PromptStyle[]>
    save(style: PromptStyle): Promise<PromptStyle[]>
    delete(id: string): Promise<PromptStyle[]>
    /** Draft a new style from a brief, or — when `base` is given — rewrite that existing prompt body per the brief. */
    generate(brief: string, base?: { label: string; body: string }): Promise<StyleDraft>
  }
  skills: {
    list(): Promise<Skill[]>
    save(skill: Skill): Promise<Skill[]>
    delete(id: string): Promise<Skill[]>
    generate(brief: string): Promise<{ name: string; trigger: string; procedure: string }>
  }
  linear: {
    /** One team's board (states + issues); the first team when none is given. Rejects without LINEAR_API_KEY. */
    board(teamId?: string): Promise<LinearBoard>
    issue(id: string): Promise<LinearIssueDetail>
    update(id: string, patch: LinearIssuePatch): Promise<void>
    create(input: LinearIssueCreate): Promise<{ id: string; identifier: string }>
    comment(id: string, body: string): Promise<void>
    /** Opens a linear.app link in the browser. */
    open(url: string): Promise<void>
    /** Hand an issue to a Claude Code session as a full task; its card then moves by itself. */
    send(x: LinearSend): Promise<CcResult<{ session: CcSession; queued: boolean }>>
    /** Issues that are out with a session right now. */
    jobs(): Promise<LinearJob[]>
    /** Check the board against what has been done and propose moves (takes up to a minute; nothing is moved). */
    tidy(teamId?: string): Promise<TidyResult>
    tidyLast(): Promise<TidyResult | null>
    /** Make the proposed moves for these issues (none given: the sure ones). */
    tidyApply(issues?: string[]): Promise<TidyApplied>
  }
  /** The Inbox: reports on finished Claude Code sessions. Live changes arrive as `{type:'reports'}` events. */
  reports: {
    list(): Promise<SessionReport[]>
    /** Mark read: these, or all when none are given. */
    read(ids?: string[]): Promise<SessionReport[]>
    /** send: its suggested next step (or `text`) goes to the session. reply: `text` answers its question. dismiss: close it. */
    act(id: string, action: 'send' | 'reply' | 'dismiss', text?: string): Promise<{ ok: true } | { ok: false; error: string }>
    /** Drop the reports that are read and want nothing more. */
    clear(): Promise<SessionReport[]>
  }
  playbooks: {
    list(): Promise<PlaybooksState>
    /** Parse a draft without saving: errors and warnings with line numbers. */
    check(id: string, text: string): Promise<PlaybookCheck>
    /** Write the file; refused (nothing written) when it does not parse. `previousId` renames. */
    save(id: string, text: string, previousId?: string): Promise<PlaybookSaveResult>
    toggle(id: string, on: boolean): Promise<PlaybookSaveResult>
    /** Moves the file to .trash in the playbooks folder. */
    delete(id: string): Promise<void>
    /** Replay recent user messages against a draft. */
    test(id: string, text: string): Promise<{ errors: PlaybookIssue[]; rows: PlaybookTestRow[]; jevNote?: string }>
    openFolder(): Promise<void>
    /** Review a trigger against recent messages: misses and false fires, judged by Jev or the model. */
    evaluate(id: string, text?: string): Promise<PlaybookEvalResult & { errors: PlaybookIssue[] }>
    /** Mark a message: the playbook should fire there, should not, or clear the mark (null). */
    label(id: string, messageId: string, label: PlaybookLabel | null): Promise<void>
    /** Draft a tighter trigger from a review; nothing is saved. */
    suggest(id: string, text?: string): Promise<{ ok: true; id: string; text: string; repaired: boolean; warnings: PlaybookIssue[] } | { ok: false; errors: PlaybookIssue[]; text: string }>
  }
  runbooks: {
    /** Recent runs, newest first: working, waiting for a reply, and finished. */
    runs(): Promise<RunbookRun[]>
    cancel(runId: string): Promise<boolean>
  }
  memory: {
    scopes(): Promise<MemoryScope[]>
    list(scopeId: string, query?: string): Promise<MemoryEntry[]>
    upsert(entry: Partial<MemoryEntry> & { scopeId: string; key: string; value: string }): Promise<MemoryEntry>
    delete(id: number): Promise<void>
    confirm(pendingId: string, accept: boolean): Promise<void>
    history(entryId: number): Promise<MemoryHistoryEntry[]>
    /** Restore the entry to its state before that history row (re-creating it in `scopeId` if it was deleted). */
    undo(historyId: number, scopeId?: string): Promise<MemoryEntry | undefined>
  }
  projects: {
    list(): Promise<Project[]>
    save(project: Project): Promise<Project[]>
    delete(id: string): Promise<Project[]>
    /** The project's folder listing (capped, read-only); empty when it has no folder. */
    files(id: string): Promise<CcFile[]>
    read(id: string, rel: string): Promise<CcFileContent | { error: string }>
    notes(id: string): Promise<ProjectNote[]>
    addNote(id: string, text: string, kind?: ProjectNoteKind): Promise<ProjectNote | undefined>
    updateNote(noteId: number, patch: ProjectNotePatch): Promise<ProjectNote | undefined>
    deleteNote(noteId: number): Promise<boolean>
    /** The one-line description on the project's card ('' clears it). */
    setDescription(id: string, description: string): Promise<Project[]>
    /** Pin a project to the top of the Projects panel, or unpin it. */
    setPinned(id: string, pinned: boolean): Promise<Project[]>
    /** Tie a Claude Code session to the project, or let go of it. */
    linkSession(id: string, sessionId: string): Promise<Project[]>
    unlinkSession(id: string, sessionId: string): Promise<Project[]>
    /** Open the project's folder in VS Code. */
    openInCode(id: string): Promise<{ ok: true } | { ok: false; error: string }>
  }
  sessions: {
    list(): Promise<Session[]>
    new: () => Promise<Session>
    select(id: string): Promise<ChatMessage[]>
    delete(id: string): Promise<Session[]>
  }
  services: {
    status(): Promise<ServiceStatus[]>
    mcpStatus(): Promise<McpServerStatus[]>
    mcpReload(): Promise<McpServerStatus[]>
    mcpTestTool(server: string, tool: string, input: unknown): Promise<unknown>
    mcpConfig(): Promise<McpServerConfig[]>
    /** Persists the full server list to the user-data mcp.json and reconnects. */
    mcpSetConfig(servers: McpServerConfig[]): Promise<McpServerStatus[]>
    searxngEnsure(): Promise<ServiceStatus>
    sidecarRestart(): Promise<void>
  }
  /** Diagrams the agent (or the owner) drew. Live changes arrive as `{type:'diagram'}` events. */
  diagrams: {
    list(): Promise<DiagramSummary[]>
    get(id: string): Promise<DiagramDoc | null>
    /** The owner's edit: adds a version (and/or renames). Null when the diagram is gone. */
    save(id: string, x: { code?: string; title?: string; note?: string }): Promise<DiagramDoc | null>
    create(x: { title: string; code: string }): Promise<DiagramDoc>
    remove(id: string): Promise<boolean>
    /** The main process asks this window to run Mermaid's parser (the agent's drawings are checked before they are shown). */
    onCheck(handler: (code: string) => Promise<DiagramCheck | null>): () => void
  }
  /** Claude Code sessions managed by the voice agent. Live changes arrive as `{type:'claude'}` events. */
  claude: {
    list(): Promise<CcSession[]>
    events(id: string, n?: number): Promise<CcEvent[]>
    /** `folder`: a workspace folder name to reuse, or a full project path (works in your real files). */
    start(name: string, task?: string, folder?: string, mode?: CcMode, model?: string, effort?: CcEffort): Promise<CcResult<{ session: CcSession }>>
    send(id: string, text: string, now?: boolean): Promise<CcResult<{ queued: boolean }>>
    answer(id: string, answer: CcAnswer): Promise<CcResult<{ said: string }>>
    interrupt(id: string, clearQueue?: boolean): Promise<CcResult>
    stop(id: string): Promise<CcResult>
    dequeue(id: string, index: number): Promise<CcResult>
    /** Plan / Ask / Auto / Bypass, live; a waiting approval or plan the new mode would not ask about goes through. */
    setMode(id: string, mode: CcMode): Promise<CcResult<{ session: CcSession }>>
    /** Its own model / thinking effort (empty or null: back to the global setting). Applies from the next turn. */
    configure(id: string, o: { model?: string | null; effort?: CcEffort | null }): Promise<CcResult<{ session: CcSession }>>
    /** Another folder it works in as its own (full path); removeFolder takes it away. From its next turn. */
    addFolder(id: string, folder: string): Promise<CcResult<{ session: CcSession }>>
    removeFolder(id: string, folder: string): Promise<CcResult<{ session: CcSession }>>
    rename(id: string, name: string): Promise<CcResult>
    /** Fresh start: forget the conversation, keep the folder. */
    reset(id: string): Promise<CcResult>
    /** Summarise its conversation to free the context; `focus` says what to keep. Queued when busy. */
    compact(id: string, focus?: string): Promise<CcResult<{ queued: boolean }>>
    /** Drop from the list; the folder stays on disk unless `deleteFolder` (sandbox folders only). */
    remove(id: string, deleteFolder?: boolean): Promise<CcResult<{ deletedFolder?: string }>>
    files(id: string): Promise<CcFile[]>
    read(id: string, rel: string): Promise<CcFileContent | { error: string }>
    /** Save an edit; `expectedMtime` (from `read`) makes it refuse when the file changed on disk meanwhile. */
    write(id: string, rel: string, text: string, expectedMtime?: number): Promise<CcFileSaved>
    /** Open the workspace (rel '') or a file in it: default app, Explorer, or VS Code. */
    open(id: string, rel: string, how: 'default' | 'reveal' | 'code'): Promise<CcResult>
    /** Your other saved Claude Code sessions on this machine, newest first. */
    external(): Promise<CcExternal[]>
    externalEvents(sessionId: string, cwd?: string): Promise<CcEvent[]>
    /** Continue a saved session here (forks it; works in its own project folder). */
    attach(x: { sessionId: string; title: string; cwd: string }): Promise<CcResult<{ session: CcSession }>>
    /** Folders directly under the workspace root, newest first. */
    folders(): Promise<Array<{ name: string; path: string; mtime: number; inUse: boolean }>>
    /** Native folder picker; null when cancelled. */
    pickFolder(): Promise<string | null>
    /** Who sessions run as (asked of the CLI, no usage); `fresh` skips the cached answer. */
    account(fresh?: boolean): Promise<CcAccount>
    /** Today's Claude Code usage on this computer and the plan's limit windows. */
    usage(fresh?: boolean): Promise<CcUsage>
  }
  /** Settings > PC access: the folders the agent's read-only pc_* tools may look in. */
  explore: {
    /** Native folder picker; null when cancelled. */
    pickFolder(): Promise<string | null>
    /** A typed path, tidied and checked: it must be an existing folder given in full. */
    check(path: string): Promise<{ ok: true; path: string } | { ok: false; error: string }>
  }
  context: { snapshot(): Promise<ContextSnapshot> }
  shell: { open(url: string): Promise<void> }
  /** Renderer log lines land in the main process log files (through the same flood guard). */
  log: { write(level: LogLevel, scope: string, msg: string): void }
  diag: {
    logs(): Promise<LogFileInfo[]>
    tail(name: string, lines?: number): Promise<string[]>
    openLogsFolder(): Promise<void>
    /** Markdown report: setup, services, tuning diff, session summary, last turn timeline, recent errors. */
    report(): Promise<string>
    /** Turn-taking statistics for the current session, computed from its trace. */
    analysis(): Promise<SessionAnalysis>
    /** Ask the current model for tuning changes justified by the analysis. */
    suggest(): Promise<{ suggestions: TuningSuggestion[]; analysis: SessionAnalysis; model: string; raw?: string }>
    trace(sessionId?: string | null, limit?: number): Promise<TraceEvent[]>
    lastTurn(): Promise<TraceEvent[]>
    summary(): Promise<SessionSummary>
    /** Tokens and cost of every kept session trace, oldest first, for the console's history chart. */
    usageHistory(): Promise<SessionUsage[]>
  }
  /** The live console: this run's log lines and trace events so far, then batches as they happen. */
  console: {
    history(): Promise<ConsoleEntry[]>
    onEntries(handler: (entries: ConsoleEntry[]) => void): () => void
  }
  onEvent(handler: (event: AgentEvent) => void): () => void
  onAudioChunk(handler: (chunk: AudioChunk) => void): () => void
  onAudioCancel(handler: (turnId: string | null) => void): () => void
}

declare global {
  interface Window {
    api: VoiceAgentApi
  }
}
