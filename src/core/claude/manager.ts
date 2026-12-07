/**
 * Runs several Claude Code sessions at once and exposes a small, voice-friendly control surface:
 * start / send (queue) / interrupt / stop / resume / answer a pending question or approval.
 * Electron-free; the SDK is injected (`CcSdk`) so everything is testable with a scripted fake.
 *
 * Lab-verified behaviour this relies on (lab/claude-sdk/FINDINGS.md):
 *  - interrupt() ends the turn (`terminal_reason` aborted_*), keeps the stream usable and the session resumable
 *  - AskUserQuestion arrives in canUseTool and is answered with updatedInput.answers
 *  - a PreToolUse deny hook is the hard gate (here: `gate`, backed by fence.ts)
 */
import fs from 'node:fs'
import path from 'node:path'
import { billingOf } from './account'
import { digest } from './digest'
import { historyEvents, messageEvents } from './events'
import { checkToolUse, insideRoot, scratchRoots } from './fence'
import { listWorkspace, readWorkspaceFile, writeWorkspaceFile } from './files'
import { Pushable } from './pushable'
import { DEFAULT_CC_EFFORT, modelLabel } from '@shared/claude'
import { FENCE_TAG } from './types'
import type {
  CcAnswer, CcEffort, CcEvent, CcExternal, CcFile, CcFileContent, CcFileSaved, CcHistory, CcManagerEvent, CcMode, CcPending, CcPermissionResult, CcQuestion, CcResult, CcRun, CcSdk, CcSession,
} from './types'

/** Open Claude Code sessions allowed at once when Settings doesn't say (each is a running process). */
export const DEFAULT_MAX_SESSIONS = 8

export interface ManagerDeps {
  sdk: CcSdk
  /** The machine's saved Claude Code sessions (CLI, IDE, other apps), for browsing and attaching. */
  history?: CcHistory
  /** Every session workspace lives directly under this folder. */
  workspaceRoot: string
  model?: string
  /** Thinking effort for sessions that don't pick their own (default medium). */
  effort?: CcEffort
  /** Model and effort while a session is in Plan mode (empty: its normal ones). */
  planModel?: string
  planEffort?: CcEffort
  maxSessions?: number
  /** Mode for new sessions (default 'auto'). */
  defaultMode?: CcMode
  /** Live overrides of the fields above, read on every use so Settings changes apply at once. */
  config?: () => Partial<Pick<ManagerDeps, 'workspaceRoot' | 'model' | 'effort' | 'planModel' | 'planEffort' | 'maxSessions' | 'defaultMode'>>
  /** Folders every session may use besides its own (default: the temp dir and Claude Code's plan files). */
  scratch?: string[]
  eventBuffer?: number
  now?: () => number
  mkdir?: (dir: string) => void
  /** Deletes a sandbox workspace folder (injectable for tests). */
  rmdir?: (dir: string) => void
  /** Called with a snapshot whenever a session changes, for persistence. */
  persist?: (sessions: CcSession[]) => void
}

interface Rt {
  s: CcSession
  /** A run refused for billing an API key; its remaining messages are dropped. */
  refused?: CcRun
  events: CcEvent[]
  input?: Pushable<unknown>
  run?: CcRun
  resolve?: (r: CcPermissionResult) => void
  pendingInput?: Record<string, unknown>
  /** Prompt to send as soon as an in-flight interrupt lands (`send(..., {now:true})`). */
  redirect?: string
  /** The mode to build in once a plan is approved (the mode it had before planning). */
  afterPlan?: CcMode
  lastText: string
  /** A /compact this app sent is running: its result is not a finished job. */
  compacting?: boolean
  /** Context in use by the last main-loop reply, from its usage (until the CLI's own count arrives). */
  lastContext?: number
  /** The highest tenth of the window already reported by a 'context' event (reset when it shrinks). */
  ctxMark?: number
  /** The brief text the live run started with: a changed file restarts the run (resumed) before the next prompt. */
  briefSent?: string
  /** The extra folders its live run was told about (joined), to reload it when they change. */
  foldersSent?: string
  /** The model and effort its live run was started with or last switched to. */
  applied?: { model: string; effort: CcEffort }
  /** A run replaced because its brief changed: its last messages no longer count. */
  retired?: CcRun
  /** False after an auto-compact until the context drops back under the limit (so a stubborn one cannot loop). */
  compactArmed?: boolean
}

/** The window assumed until the CLI reports one. */
export const DEFAULT_CONTEXT_WINDOW = 200_000

/** A session with `autoCompact` compacts itself once its context passes the smaller of these two. */
export const AUTO_COMPACT_PERCENT = 70
export const AUTO_COMPACT_MAX_TOKENS = 150_000
export const AUTO_COMPACT_FOCUS = 'Keep the standing brief, anything the user still has to decide, and every decision already approved.'
/** Tokens at which an auto-compact starts, for a window of `max` tokens (140k on a 200k window, 150k on a 1M one). */
export const autoCompactLimit = (max: number): number => Math.min(Math.floor((max * AUTO_COMPACT_PERCENT) / 100), AUTO_COMPACT_MAX_TOKENS)

/** The brief file used when a session is given brief text without a name. */
export const DEFAULT_BRIEF_FILE = 'BRIEF.md'
const BRIEF_MAX_CHARS = 20_000
/** A brief file is a plain file name inside the session's folder, never a path. */
export const validBriefName = (n: string): boolean => !!n && n === path.basename(n) && !/[\\/:]/.test(n) && n !== '.' && n !== '..' && /\.(md|txt)$/i.test(n)

const kTok = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))


const SHELL = new Set(['Bash', 'PowerShell'])
export const MODE_LABEL: Record<CcMode, string> = { plan: 'Plan', ask: 'Ask', auto: 'Auto', bypass: 'Bypass' }
const sdkMode = (m: CcMode) => (m === 'plan' ? 'plan' : 'default') as 'plan' | 'default'
const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'session'
const userMsg = (text: string, sessionId = '') => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId })

/**
 * Question text -> chosen label(s) for an AskUserQuestion. One question: its option numbers (several only
 * when it is multi-select) or free text. Several questions: one option number per question, in order.
 */
export function questionAnswers(qs: CcQuestion[], a: CcAnswer): CcResult<{ answers: Record<string, string> }> {
  const first = qs[0]
  const answers: Record<string, string> = {}
  if (a.kind === 'choice') {
    const labelOf = (q: CcQuestion, n: number) => q.options[n - 1]?.label
    if (qs.length === 1 && first) {
      const labels = a.choices.map((n) => labelOf(first, n))
      if (!labels.length || labels.some((l) => !l)) return { ok: false, error: `Pick a number from 1 to ${first.options.length}.` }
      if (labels.length > 1 && !first.multiSelect) return { ok: false, error: 'Only one option can be chosen.' }
      answers[first.question] = labels.join(', ')
    } else {
      if (a.choices.length !== qs.length) return { ok: false, error: `There are ${qs.length} questions; give one choice for each.` }
      for (const [i, q] of qs.entries()) {
        const l = labelOf(q, a.choices[i] ?? 0)
        if (!l) return { ok: false, error: `Question ${i + 1}: pick a number from 1 to ${q.options.length}.` }
        answers[q.question] = l
      }
    }
  } else if (a.kind === 'text') {
    if (qs.length !== 1 || !first) return { ok: false, error: `There are ${qs.length} questions; answer them by number.` }
    answers[first.question] = a.text
  } else return { ok: false, error: 'This is a question, not a yes/no approval.' }
  return { ok: true, answers }
}

export interface StartOpts {
  folder?: string
  mode?: CcMode
  /** Run on this Claude Code model (e.g. "haiku") instead of the global setting. */
  model?: string
  /** Thinking effort instead of the global setting. */
  effort?: CcEffort
  /** More folders it may work in as its own (full paths of existing folders). */
  folders?: string[]
  /** Standing brief text: saved as the brief file (not for a project folder, which is never written to). */
  brief?: string
  /** Brief file name inside the folder (default BRIEF.md when text is given). Read on every run. */
  briefFile?: string
  /** Compact by itself when the context gets large (see autoCompactLimit). */
  autoCompact?: boolean
}

export class ClaudeSessionManager {
  private rts = new Map<string, Rt>()
  private listeners = new Set<(e: CcManagerEvent) => void>()
  private seq = 0

  constructor(private d: ManagerDeps) {}

  private get cfg() {
    return { ...this.d, ...(this.d.config?.() ?? {}) }
  }

  on(fn: (e: CcManagerEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // ---- queries ----
  list(): CcSession[] { return [...this.rts.values()].map((r) => this.snap(r)) }
  get(id: string): CcSession | undefined { const r = this.rts.get(id); return r && this.snap(r) }
  events(id: string, n = 40): CcEvent[] { return (this.rts.get(id)?.events ?? []).slice(-n) }
  digest(id: string): string { return digest(this.rts.get(id)?.events ?? []) }
  files(id: string): CcFile[] { const r = this.rts.get(id); return r ? listWorkspace(r.s.workspace) : [] }
  readFile(id: string, rel: string): CcFileContent | { error: string } {
    const r = this.rts.get(id)
    return r ? readWorkspaceFile(r.s.workspace, rel) : { error: 'No such session.' }
  }
  /** A save from the in-app editor; refuses when the file changed on disk since `expectedMtime`. */
  writeFile(id: string, rel: string, text: string, expectedMtime?: number): CcFileSaved {
    const r = this.rts.get(id)
    return r ? writeWorkspaceFile(r.s.workspace, rel, text, expectedMtime) : { ok: false, error: 'No such session.' }
  }

  /** Voice-friendly lookup: id, exact name, slug, or a unique case-insensitive partial name. */
  find(ref: string | undefined): CcResult<{ session: CcSession }> {
    ref = ref ?? ''
    const q = ref.trim().toLowerCase()
    const all = this.list()
    if (!q) return all.length === 1 ? { ok: true, session: all[0]! } : { ok: false, error: all.length ? 'Which session? ' + all.map((s) => s.name).join(', ') : 'There are no sessions.' }
    const exact = all.find((s) => s.id === ref || s.name.toLowerCase() === q || slugify(s.name) === slugify(q))
    if (exact) return { ok: true, session: exact }
    const part = all.filter((s) => s.name.toLowerCase().includes(q) || slugify(s.name).includes(slugify(q)))
    if (part.length === 1) return { ok: true, session: part[0]! }
    return { ok: false, error: part.length ? `"${ref}" matches ${part.map((s) => s.name).join(' and ')}` : `No session called "${ref}".` }
  }

  // ---- lifecycle ----
  /** Load persisted sessions. Nothing is running after a restart; the next send resumes by SDK session id. */
  /** Bring saved sessions back (stopped; the next send resumes them) with whatever timeline was saved for each. */
  restore(list: CcSession[], events: Record<string, CcEvent[]> = {}): void {
    const cap = this.d.eventBuffer ?? 200
    for (const s of list) {
      // an open question stays on screen across a restart; answering it then sends the answer as a message (see answer())
      const pending = s.pending?.kind === 'question' ? s.pending : undefined
      this.rts.set(s.id, { s: { ...s, status: s.status === 'error' ? 'error' : 'stopped', pending, queued: [...s.queued] }, events: (events[s.id] ?? []).slice(-cap), lastText: '' })
    }
  }

  /**
   * Start a session. By default it gets a new folder of its own under the workspace root. `folder` picks
   * where it works instead: the name of a folder under the root (reused, or created), or the full path
   * of an existing project folder elsewhere, which makes it an "external" session like an attached one
   * (fenced to that folder; its mode decides what asks).
   */
  /**
   * The limit is on sessions that are open (idle, working or waiting on the user). Stopped and failed ones
   * stay in the list to be resumed or removed and don't count, or a few old sessions would block every new one.
   */
  private atLimit(): string | null {
    const max = this.cfg.maxSessions ?? DEFAULT_MAX_SESSIONS
    const open = [...this.rts.values()].filter((r) => r.s.status !== 'stopped' && r.s.status !== 'error').length
    return open >= max ? `Already at the limit of ${max} open sessions. Stop one, or raise "Open sessions at once" in the Claude Code settings.` : null
  }

  start(name: string, firstPrompt?: string, opts: StartOpts = {}): CcResult<{ session: CcSession }> {
    const full = this.atLimit()
    if (full) return { ok: false, error: full }
    const briefText = opts.brief?.trim()
    const briefFile = opts.briefFile?.trim() || (briefText ? DEFAULT_BRIEF_FILE : '')
    if (briefFile && !validBriefName(briefFile)) return { ok: false, error: `The brief file must be a plain .md or .txt file name inside the session's folder, not "${briefFile}".` }
    const root = path.resolve(this.cfg.workspaceRoot)
    let workspace: string
    let external = false
    const folder = opts.folder?.trim()
    if (folder && path.isAbsolute(folder)) {
      workspace = path.resolve(folder)
      if (workspace.toLowerCase() === root.toLowerCase()) return { ok: false, error: 'Pick a folder inside the workspace root, not the root itself.' }
      if (!insideRoot(workspace, { root })) {
        if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) return { ok: false, error: `No such folder: ${workspace}` }
        // a drive or a top-level folder (D:\, D:\Downloads) is too broad to hand over
        if (workspace.split(/[\\/]/).filter(Boolean).length < 3) {
          return { ok: false, error: 'That folder is too broad (a drive or top-level folder). Pick a project folder.' }
        }
        external = true
      }
    } else if (folder) {
      const slug = slugify(folder)
      workspace = path.join(root, slug)
    } else {
      let slug = slugify(name)
      const taken = new Set([...this.rts.values()].map((r) => path.basename(r.s.workspace)))
      for (let i = 2; taken.has(slug); i++) slug = `${slugify(name)}-${i}`
      workspace = path.join(root, slug)
    }
    const also: string[] = []
    for (const f of opts.folders ?? []) {
      const c = checkExtraFolder(f, workspace)
      if (!c.ok) return c
      if (!also.some((x) => x.toLowerCase() === c.folder.toLowerCase())) also.push(c.folder)
    }
    const t = this.now()
    const s: CcSession = {
      id: `cc${++this.seq}-${t.toString(36)}`, name: name.trim() || path.basename(workspace), workspace, status: 'idle', mode: opts.mode ?? this.defaultMode,
      ...(external ? { external } : {}), ...(opts.model?.trim() ? { model: opts.model.trim() } : {}), ...(opts.effort ? { effort: opts.effort } : {}), ...(also.length ? { folders: also } : {}), ...(briefFile ? { brief: briefFile } : {}),
      ...(opts.autoCompact ? { autoCompact: true } : {}), queued: [], lastSummary: '', costUsd: 0, turns: 0, createdAt: t, updatedAt: t,
    }
    if (!external) try { (this.d.mkdir ?? ((p) => fs.mkdirSync(p, { recursive: true })))(workspace) } catch (e) {
      return { ok: false, error: `Could not create the workspace: ${(e as Error).message}` }
    }
    // brief text is saved once as the file; the file is the source of truth after that (edit it, the next run uses it)
    if (briefText && briefFile && !external) try { fs.writeFileSync(path.join(workspace, briefFile), briefText + '\n', 'utf8') } catch (e) {
      return { ok: false, error: `Could not save the brief: ${(e as Error).message}` }
    }
    this.rts.set(s.id, { s, events: [], lastText: '' })
    this.changed(this.rts.get(s.id)!)
    this.emit({ type: 'started', id: s.id, name: s.name, task: firstPrompt?.trim() ?? '' })
    if (firstPrompt?.trim()) this.send(s.id, firstPrompt)
    return { ok: true, session: this.get(s.id)! }
  }

  /** Send a prompt. If the session is busy it is queued (stacked); `now` interrupts and redirects instead. */
  send(id: string, text: string, opts: { now?: boolean } = {}): CcResult<{ queued: boolean }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    if (!text.trim()) return { ok: false, error: 'Empty prompt.' }
    // a question left over from before a restart has nothing waiting on it; a new message moves on from it
    if (r.s.pending && !r.resolve) { r.s.pending = undefined; this.changed(r) }
    const busy = r.s.status === 'running' || r.s.status === 'needs_input' || r.s.status === 'needs_permission'
    if (busy && opts.now) {
      r.redirect = text
      void this.interrupt(id)
      return { ok: true, queued: false }
    }
    if (busy) {
      r.s.queued.push(text)
      this.changed(r)
      return { ok: true, queued: true }
    }
    this.dispatch(r, text)
    return { ok: true, queued: false }
  }

  /**
   * Compact its conversation: Claude Code summarises it and carries on from the summary, freeing the context.
   * `focus` says what the summary must keep. Queued like any prompt when it is busy.
   */
  compact(id: string, focus = ''): CcResult<{ queued: boolean }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    if (!r.s.sdkSessionId && !r.run) return { ok: false, error: `${r.s.name} has no conversation to compact yet.` }
    return this.send(id, `/compact${focus.trim() ? ` ${focus.trim().replace(/\s+/g, ' ')}` : ''}`)
  }

  async interrupt(id: string, opts: { clearQueue?: boolean } = {}): Promise<CcResult> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    if (opts.clearQueue) r.s.queued = []
    this.settle(r, { behavior: 'deny', message: 'The user interrupted.', interrupt: true })
    if (!r.run || r.s.status === 'idle' || r.s.status === 'stopped') return { ok: true }
    this.log(r, 'interrupt', 'Interrupted by the user.')
    try { await r.run.interrupt() } catch (e) { return { ok: false, error: (e as Error).message } }
    return { ok: true }
  }

  async stop(id: string): Promise<CcResult> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    r.s.queued = []
    r.redirect = undefined
    await this.interrupt(id)
    r.input?.close()
    r.run?.close()
    r.run = undefined
    r.input = undefined
    r.s.status = 'stopped'
    this.changed(r)
    return { ok: true }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.rts.keys()].map((id) => this.stop(id)))
  }

  /** Answer the session's pending AskUserQuestion or approval. */
  answer(id: string, a: CcAnswer): CcResult<{ said: string }> {
    const r = this.rts.get(id)
    const p = r?.s.pending
    if (!r || !p) return { ok: false, error: 'Nothing is waiting for an answer.' }
    if (!r.resolve) {
      // asked before the app restarted: the run that asked is gone, so the answer goes in as a message
      if (p.kind !== 'question') return { ok: false, error: 'Nothing is waiting for an answer.' }
      const got = questionAnswers(p.questions, a)
      if (!got.ok) return got
      const text = `Answers to your earlier question${p.questions.length > 1 ? 's' : ''}:\n${Object.entries(got.answers).map(([q, l]) => `- ${q} ${l}`).join('\n')}`
      const sent = this.send(id, text)
      return sent.ok ? { ok: true, said: Object.values(got.answers).join('; ') } : sent
    }

    if (p.kind === 'permission') {
      if (a.kind === 'allow') {
        if (a.mode) this.applyMode(r, a.mode)
        this.settle(r, { behavior: 'allow', updatedInput: r.pendingInput ?? {} })
        return { ok: true, said: a.mode ? `approved, and ${MODE_LABEL[a.mode]} mode from now on` : 'approved' }
      }
      if (a.kind === 'deny') {
        this.log(r, 'denied', `You said no: ${p.summary.replace(/^Run:\s*/, '')}`)
        this.settle(r, { behavior: 'deny', message: a.reason ?? 'The user said no.' })
        return { ok: true, said: 'denied' }
      }
      return { ok: false, error: 'That is a yes/no approval.' }
    }

    if (p.kind === 'plan') {
      if (a.kind === 'allow') {
        const then = this.buildMode(r, a.mode)
        this.approvePlan(r, then)
        return { ok: true, said: `plan approved, building in ${MODE_LABEL[then]} mode` }
      }
      const feedback = (a.kind === 'text' ? a.text : a.kind === 'deny' ? a.reason : undefined)?.trim()
      this.settle(r, {
        behavior: 'deny',
        message: feedback
          ? `The user wants changes before you build. Their feedback: ${feedback}\nStay in plan mode: revise the plan and present it again with ExitPlanMode.`
          : 'The user did not approve this plan yet. Stay in plan mode and ask them what to change.',
      })
      return { ok: true, said: feedback ? 'sent back with your changes' : 'kept planning' }
    }

    // Question
    const got = questionAnswers(p.questions, a)
    if (!got.ok) return got
    this.settle(r, { behavior: 'allow', updatedInput: { ...(r.pendingInput ?? {}), answers: got.answers } })
    return { ok: true, said: Object.values(got.answers).join('; ') }
  }

  /** Saved Claude Code sessions elsewhere on this machine, newest first (not ones already in the list). */
  async external(limit = 80): Promise<CcExternal[]> {
    if (!this.d.history) return []
    const mine = new Set([...this.rts.values()].map((r) => r.s.sdkSessionId).filter(Boolean))
    const root = path.resolve(this.cfg.workspaceRoot).toLowerCase()
    return (await this.d.history.list(limit)).filter((x) => !mine.has(x.sessionId) && !(x.cwd && path.resolve(x.cwd).toLowerCase().startsWith(root)))
  }

  /** A saved session's transcript as events (read-only preview). */
  async externalEvents(sessionId: string, cwd?: string): Promise<CcEvent[]> {
    if (!this.d.history) return []
    return historyEvents(await this.d.history.messages(sessionId, cwd))
  }

  /**
   * Bring a saved session into the list so it can be continued by voice. It works in its own project
   * folder (fenced to it; its mode decides what asks) and its first run forks the conversation, so the
   * original transcript is left as it was.
   */
  async attach(x: { sessionId: string; title: string; cwd: string }): Promise<CcResult<{ session: CcSession }>> {
    const full = this.atLimit()
    if (full) return { ok: false, error: full }
    if (!x.cwd || !fs.existsSync(x.cwd)) return { ok: false, error: 'Its project folder no longer exists.' }
    const dup = [...this.rts.values()].find((r) => r.s.sdkSessionId === x.sessionId)
    if (dup) return { ok: true, session: this.snap(dup) }
    const t = this.now()
    const s: CcSession = {
      id: `cc${++this.seq}-${t.toString(36)}`, name: x.title.trim().slice(0, 60) || path.basename(x.cwd), workspace: path.resolve(x.cwd), status: 'idle',
      mode: this.defaultMode, sdkSessionId: x.sessionId, forkOnResume: true, external: true, queued: [], lastSummary: '', costUsd: 0, turns: 0, createdAt: t, updatedAt: t,
    }
    const r: Rt = { s, events: [], lastText: '' }
    try {
      r.events = (await this.externalEvents(x.sessionId, x.cwd)).slice(-(this.d.eventBuffer ?? 200)).map((e) => ({ ...e, t }))
    } catch { /* the transcript is only context; attaching still works */ }
    this.rts.set(s.id, r)
    this.log(r, 'status', `Continued here from ${path.basename(x.cwd)} (a copy: the original session is untouched)`)
    this.changed(r)
    return { ok: true, session: this.snap(r) }
  }

  /**
   * Switch how much the session may do on its own, live. Anything it is waiting on that the new mode would not
   * ask about goes through: an approval under Auto/Bypass, a plan when leaving Plan (it builds in the new mode).
   */
  setMode(id: string, mode: CcMode): CcResult<{ session: CcSession }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    const p = r.s.pending
    if (p?.kind === 'plan' && mode !== 'plan') {
      this.approvePlan(r, mode)
      return { ok: true, session: this.snap(r) }
    }
    this.applyMode(r, mode)
    if (p?.kind === 'permission' && (mode === 'bypass' ? !/deletes outside/.test(p.reason ?? '') : mode === 'auto' && !p.reason)) {
      this.settle(r, { behavior: 'allow', updatedInput: r.pendingInput ?? {} })
    }
    this.changed(r)
    return { ok: true, session: this.snap(r) }
  }

  /**
   * Change the session's own model and/or thinking effort, live (the next turn uses them). An empty model or
   * null effort goes back to the global setting. Plan mode's own model/effort (Settings) still win while planning.
   */
  configure(id: string, o: { model?: string | null; effort?: CcEffort | null }): CcResult<{ session: CcSession }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    if (o.model !== undefined) {
      const m = o.model?.trim()
      if (m) r.s.model = m
      else delete r.s.model
    }
    if (o.effort !== undefined) {
      if (o.effort) r.s.effort = o.effort
      else delete r.s.effort
    }
    this.syncRun(r)
    this.changed(r)
    return { ok: true, session: this.snap(r) }
  }

  /** Let it work in another folder as its own (edits free, deletes ask), from its next turn. */
  addFolder(id: string, folder: string): CcResult<{ session: CcSession }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    const c = checkExtraFolder(folder, r.s.workspace)
    if (!c.ok) return c
    const list = r.s.folders ?? []
    if (list.some((x) => x.toLowerCase() === c.folder.toLowerCase())) return { ok: true, session: this.snap(r) }
    r.s.folders = [...list, c.folder]
    this.log(r, 'status', `Can also work in ${c.folder}`)
    this.changed(r)
    return { ok: true, session: this.snap(r) }
  }

  removeFolder(id: string, folder: string): CcResult<{ session: CcSession }> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    const want = path.resolve(folder).toLowerCase()
    const list = (r.s.folders ?? []).filter((x) => x.toLowerCase() !== want)
    if (list.length === (r.s.folders ?? []).length) return { ok: false, error: `It doesn't have ${folder}.` }
    if (list.length) r.s.folders = list
    else delete r.s.folders
    this.log(r, 'status', `No longer works in ${path.resolve(folder)}`)
    this.changed(r)
    return { ok: true, session: this.snap(r) }
  }

  rename(id: string, name: string): CcResult {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    if (!name.trim()) return { ok: false, error: 'Empty name.' }
    r.s.name = name.trim()
    this.changed(r)
    return { ok: true }
  }

  /** Fresh start: stop it and forget the conversation, so the next prompt begins a new one. Files stay. */
  async reset(id: string): Promise<CcResult> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    await this.stop(id)
    r.s.sdkSessionId = undefined
    r.s.status = 'idle'
    r.s.lastSummary = ''
    this.log(r, 'status', 'Fresh start: new conversation, same folder.')
    this.changed(r)
    return { ok: true }
  }

  /** Stop it and drop it from the list. Its workspace folder is left on disk. */
  /**
   * Stop it and drop it from the list. The folder stays unless `deleteFolder`, which is only allowed for a
   * sandbox folder of its own under the workspace root: never a real project, never the root itself, and
   * never a folder another session still uses.
   */
  async remove(id: string, opts: { deleteFolder?: boolean } = {}): Promise<CcResult<{ deletedFolder?: string }>> {
    const r = this.rts.get(id)
    if (!r) return { ok: false, error: 'No such session.' }
    let target: string | undefined
    if (opts.deleteFolder) {
      const v = this.deletable(r)
      if (!v.ok) return v
      target = v.dir
    }
    await this.stop(id)
    this.rts.delete(id)
    if (target) {
      try { (this.d.rmdir ?? ((p) => fs.rmSync(p, { recursive: true, force: true })))(target) } catch (e) {
        this.d.persist?.(this.list())
        this.emit({ type: 'removed', id })
        return { ok: false, error: `Removed the session, but could not delete its folder: ${(e as Error).message}` }
      }
    }
    this.d.persist?.(this.list())
    this.emit({ type: 'removed', id })
    return { ok: true, ...(target ? { deletedFolder: target } : {}) }
  }

  /** Can this session's folder be deleted? Only its own sandbox folder, directly under the workspace root. */
  private deletable(r: Rt): CcResult<{ dir: string }> {
    const root = path.resolve(this.cfg.workspaceRoot)
    const dir = path.resolve(r.s.workspace)
    if (r.s.external) return { ok: false, error: `${r.s.name} works in your own project folder; it is never deleted from here.` }
    if (dir.toLowerCase() === root.toLowerCase() || path.dirname(dir).toLowerCase() !== root.toLowerCase() || !insideRoot(dir, { root })) {
      return { ok: false, error: 'Its folder is not a sandbox folder under the workspace root, so it is kept.' }
    }
    const shared = [...this.rts.values()].some((o) => o !== r && path.resolve(o.s.workspace).toLowerCase() === dir.toLowerCase())
    if (shared) return { ok: false, error: 'Another session still uses that folder, so it is kept.' }
    return { ok: true, dir }
  }

  /** Folders directly under the workspace root, newest first (to reuse one for a new session). */
  folders(): Array<{ name: string; path: string; mtime: number; inUse: boolean }> {
    const root = path.resolve(this.cfg.workspaceRoot)
    const used = new Set([...this.rts.values()].map((r) => path.resolve(r.s.workspace).toLowerCase()))
    try {
      return fs.readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.isSymbolicLink())
        .map((e) => {
          const p = path.join(root, e.name)
          let mtime = 0
          try { mtime = fs.statSync(p).mtimeMs } catch { /* vanished */ }
          return { name: e.name, path: p, mtime, inUse: used.has(p.toLowerCase()) }
        })
        .sort((a, b) => b.mtime - a.mtime)
    } catch {
      return []
    }
  }

  /** Remove a queued prompt (index 0-based). */
  dequeue(id: string, index: number): CcResult {
    const r = this.rts.get(id)
    if (!r || index < 0 || index >= r.s.queued.length) return { ok: false, error: 'No such queued prompt.' }
    r.s.queued.splice(index, 1)
    this.changed(r)
    return { ok: true }
  }

  // ---- internals ----
  private now(): number { return (this.d.now ?? Date.now)() }

  private get defaultMode(): CcMode { return this.cfg.defaultMode ?? 'auto' }

  private modeOf(r: Rt): CcMode { return r.s.mode ?? this.defaultMode }

  /** The model and effort the session should run on now: Plan mode's own (if set), else its own, else the global. */
  private want(r: Rt): { model: string; effort: CcEffort } {
    const c = this.cfg
    const plan = this.modeOf(r) === 'plan'
    return {
      model: (plan && c.planModel?.trim()) || r.s.model || c.model?.trim() || '',
      effort: (plan && c.planEffort) || r.s.effort || c.effort || DEFAULT_CC_EFFORT,
    }
  }

  /** Bring a live run in line with want() (a setting, the session's choice or its mode changed). */
  private syncRun(r: Rt): void {
    const run = r.run
    if (!run || !r.applied) return
    const w = this.want(r)
    const a = r.applied
    if (w.model === a.model && w.effort === a.effort) return
    if (w.model !== a.model) void run.setModel?.(w.model || undefined).catch(() => {})
    if (w.effort !== a.effort) void run.setEffort?.(w.effort).catch(() => {})
    r.applied = w
    this.log(r, 'status', `Now on ${modelLabel(w.model)}, ${w.effort} effort`)
  }

  /** Record the mode and tell the live CLI (plan mode is the CLI's own; the rest is our policy). */
  private applyMode(r: Rt, mode: CcMode): void {
    const was = this.modeOf(r)
    if (was === mode) return
    if (mode === 'plan') r.afterPlan = was
    r.s.mode = mode
    if (sdkMode(was) !== sdkMode(mode)) void r.run?.setPermissionMode?.(sdkMode(mode)).catch(() => {})
    this.log(r, 'status', `${MODE_LABEL[mode]} mode`)
    this.syncRun(r)
  }

  /** The mode to build in after a plan: the one asked for, else the one before planning, else Auto. */
  private buildMode(r: Rt, asked?: CcMode): CcMode {
    if (asked && asked !== 'plan') return asked
    if (r.afterPlan && r.afterPlan !== 'plan') return r.afterPlan
    return this.defaultMode === 'plan' ? 'auto' : this.defaultMode
  }

  /** Leave plan mode first, then let ExitPlanMode through (the order lab 07 verified). */
  private approvePlan(r: Rt, then: CcMode): void {
    const input = r.pendingInput ?? {}
    const resolve = r.resolve
    r.resolve = undefined
    r.s.mode = then
    r.afterPlan = undefined
    this.log(r, 'status', `Plan approved: building in ${MODE_LABEL[then]} mode`)
    const go = () => { r.resolve = resolve; this.settle(r, { behavior: 'allow', updatedInput: input }) }
    const switching = r.run?.setPermissionMode?.('default')
    if (switching) void switching.catch(() => {}).finally(go)
    else go()
  }

  private snap(r: Rt): CcSession { return { ...r.s, queued: [...r.s.queued], pending: r.s.pending && { ...r.s.pending } as CcPending, running: this.want(r) } }

  private emit(e: CcManagerEvent): void { for (const fn of this.listeners) fn(e) }

  private changed(r: Rt): void {
    r.s.updatedAt = this.now()
    this.emit({ type: 'session', session: this.snap(r) })
    this.d.persist?.(this.list())
  }

  private log(r: Rt, kind: CcEvent['kind'], text: string, extra: Partial<CcEvent> = {}): void {
    this.push(r, { t: this.now(), kind, text, ...extra })
  }

  private push(r: Rt, e: CcEvent): void {
    r.events.push(e)
    const cap = this.d.eventBuffer ?? 200
    if (r.events.length > cap) r.events.splice(0, r.events.length - cap)
    this.emit({ type: 'event', id: r.s.id, event: e })
  }

  /** Resolve the blocked canUseTool promise (if any) and clear the pending prompt. */
  private settle(r: Rt, result: CcPermissionResult): void {
    const resolve = r.resolve
    r.resolve = undefined
    r.pendingInput = undefined
    if (r.s.pending) {
      r.s.pending = undefined
      if (r.s.status === 'needs_input' || r.s.status === 'needs_permission') r.s.status = 'running'
      this.changed(r)
    }
    resolve?.(result)
  }

  /** The session's standing brief as a system-prompt append, read from its file now ('' when it has none or the file is missing). */
  private readBrief(r: Rt): string {
    const file = r.s.brief
    if (!file || !validBriefName(file)) return ''
    let text = ''
    try { text = fs.readFileSync(path.join(r.s.workspace, file), 'utf8').trim() } catch { return '' }
    if (!text) return ''
    return `Standing brief for this session (from ${file} in your folder; the user may edit it, and each new run reads it again):\n\n${text.slice(0, BRIEF_MAX_CHARS)}`
  }

  /** An idle live run keeps the brief it started with; when the file changed, swap it for a resumed run that has the new text. */
  private refreshBrief(r: Rt): void {
    if (!r.run || r.s.status === 'running') return
    const briefChanged = !!r.s.brief && this.readBrief(r) !== (r.briefSent ?? '')
    const foldersChanged = (r.s.folders ?? []).join('|') !== (r.foldersSent ?? '')
    if (!briefChanged && !foldersChanged) return
    const old = r.run
    r.retired = old
    r.run = undefined
    r.input = undefined
    this.log(r, 'status', briefChanged ? 'Its brief changed: reloading it.' : 'Its folders changed: reloading it.')
    try { old.close() } catch { /* already gone */ }
  }

  private ensureRun(r: Rt): void {
    if (r.run) return
    const input = new Pushable<unknown>()
    r.input = input
    const brief = this.readBrief(r)
    r.briefSent = brief
    const also = r.s.folders ?? []
    r.foldersSent = also.join('|')
    const w = this.want(r)
    r.applied = w
    const run = this.d.sdk({
      cwd: r.s.workspace,
      model: w.model || undefined,
      effort: w.effort,
      ...(brief ? { appendSystemPrompt: brief } : {}),
      ...(also.length ? { additionalDirectories: also } : {}),
      resume: r.s.sdkSessionId,
      fork: r.s.forkOnResume && !!r.s.sdkSessionId,
      permissionMode: sdkMode(this.modeOf(r)),
      input,
      canUseTool: (name, inp, meta) => this.canUseTool(r, name, inp, meta),
      gate: (name, inp, cwd) => {
        const v = checkToolUse(name, inp, {
          root: r.s.workspace, cwd, extra: this.d.scratch ?? scratchRoots(), also: r.s.folders ?? [], policy: this.modeOf(r) === 'bypass' ? 'bypass' : 'fenced',
        })
        if (!v.allow && !v.ask) this.log(r, 'denied', v.reason)
        return v
      },
    })
    r.run = run
    void this.pump(r, run)
  }

  private dispatch(r: Rt, text: string): void {
    this.refreshBrief(r)
    this.ensureRun(r)
    this.syncRun(r)
    r.compacting = /^\/compact(\s|$)/.test(text.trim())
    this.log(r, 'user', text)
    r.lastText = ''
    r.s.status = 'running'
    this.changed(r)
    r.input?.push(userMsg(text, r.s.sdkSessionId))
  }

  private async pump(r: Rt, run: CcRun): Promise<void> {
    try {
      for await (const m of run.messages) {
        if (r.retired === run) continue // replaced because its brief changed
        if (r.refused === run) continue // stopped for billing a key: nothing more from this run counts
        this.handle(r, m, run)
      }
    } catch (e) {
      if (r.run === run) {
        this.log(r, 'error', (e as Error).message)
        r.s.status = 'error'
        r.s.lastSummary = `Connection problem: ${(e as Error).message}`
        this.changed(r)
        this.emit({ type: 'error', id: r.s.id, name: r.s.name, error: r.s.lastSummary })
      }
    } finally {
      if (r.run === run) {
        // Stream ended: the process is gone. Keep the SDK session id so the next send resumes.
        r.run = undefined
        r.input = undefined
        this.settle(r, { behavior: 'deny', message: 'Session ended.', interrupt: true })
        if (r.s.status === 'running') { r.s.status = 'stopped'; this.changed(r) }
      }
    }
  }

  private handle(r: Rt, m: any, run?: CcRun): void {
    if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
      const billing = billingOf(m.apiKeySource)
      if (billing === 'api-key') {
        // Sessions must run on the user's Claude subscription, never a pay-per-token key: stop before the turn costs anything.
        const why = `Stopped: it was about to bill an API key (${m.apiKeySource}) instead of your Claude subscription.`
        r.s.billing = billing
        r.refused = run
        this.log(r, 'error', why)
        void this.stop(r.s.id).then(() => { r.s.status = 'error'; r.s.lastSummary = why; this.changed(r) })
        return
      }
      if (billing !== 'unknown') r.s.billing = billing
      if (r.s.sdkSessionId !== m.session_id || r.s.forkOnResume) { r.s.sdkSessionId = m.session_id; r.s.forkOnResume = undefined }
      this.changed(r)
    } else if (m.type === 'system' && m.subtype === 'status' && m.permissionMode === 'plan' && this.modeOf(r) !== 'plan') {
      // the model entered plan mode by itself (EnterPlanMode): keep our mode in step
      r.afterPlan = this.modeOf(r)
      r.s.mode = 'plan'
      this.log(r, 'status', 'Plan mode')
      this.changed(r)
    } else if (m.type === 'system' && m.subtype === 'compact_boundary') {
      this.onCompacted(r, m.compact_metadata ?? {})
    } else if (m.type === 'system' && m.subtype === 'permission_denied') {
      this.log(r, 'denied', String(m.message ?? m.tool_name ?? 'Permission denied'))
    } else if (m.type === 'assistant' || m.type === 'user') {
      // the main loop's latest reply says how much context it read: that is how full the window is
      const u = m.type === 'assistant' && !m.parent_tool_use_id ? m.message?.usage : undefined
      if (u) {
        const n = (v: unknown): number => Number(v) || 0
        const used = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) + n(u.output_tokens)
        if (used > 0) r.lastContext = used
      }
      for (const e of messageEvents(m, this.now())) {
        if (e.kind === 'text') r.lastText = e.text
        this.push(r, e)
      }
    } else if (m.type === 'result') this.onResult(r, m)
  }

  private onResult(r: Rt, m: any): void {
    r.s.costUsd += Number(m.total_cost_usd) || 0
    const u = (m.usage ?? {}) as Record<string, unknown>
    const n = (v: unknown): number => Number(v) || 0
    const tokensIn = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens)
    const tokensOut = n(u.output_tokens)
    r.s.tokensIn = (r.s.tokensIn ?? 0) + tokensIn
    r.s.tokensOut = (r.s.tokensOut ?? 0) + tokensOut
    r.s.turns += Number(m.num_turns) || 0
    const aborted = String(m.terminal_reason ?? '').startsWith('aborted')
    const compacting = r.compacting
    r.compacting = false
    if (compacting && !aborted && !m.is_error) {
      // a /compact: the session is as it was, with a lighter context; not a finished job to report
      r.s.status = 'idle'
      this.changed(r)
    } else if (aborted) {
      r.s.status = 'idle'
      r.s.lastSummary = 'Interrupted.'
    } else if (m.is_error) {
      this.log(r, 'error', String(m.result ?? m.subtype))
      r.s.status = 'error'
      r.s.lastSummary = String(m.result ?? 'The run failed.')
      this.emit({ type: 'error', id: r.s.id, name: r.s.name, error: r.s.lastSummary })
    } else {
      r.s.status = 'idle'
      r.s.lastSummary = String(m.result ?? r.lastText ?? '')
      this.log(r, 'result', r.s.lastSummary, { durationMs: Number(m.duration_ms) || undefined, costUsd: Number(m.total_cost_usd) || undefined, turns: Number(m.num_turns) || undefined, tokensIn: tokensIn || undefined, tokensOut: tokensOut || undefined })
    }
    this.changed(r)
    if (!aborted && !m.is_error && !compacting) this.emit({ type: 'finished', id: r.s.id, name: r.s.name, summary: r.s.lastSummary })
    void this.refreshContext(r, windowOf(m.modelUsage))

    // Next: a redirect beats the queue; an interrupt otherwise leaves the queue alone for the user to decide.
    const next = r.redirect ?? (aborted || m.is_error ? undefined : r.s.queued.shift())
    r.redirect = undefined
    if (next) this.dispatch(r, next)
  }

  /** Update how full the context is after a turn: the CLI's own count, else the last reply's usage. */
  private async refreshContext(r: Rt, window?: number): Promise<void> {
    const run = r.run
    let tokens = r.lastContext
    let max = window ?? r.s.context?.max ?? DEFAULT_CONTEXT_WINDOW
    if (run?.contextUsage) {
      try {
        const u = await run.contextUsage()
        if (u.maxTokens > 0) { tokens = u.totalTokens; max = u.maxTokens }
      } catch { /* the estimate stands */ }
    }
    if (tokens === undefined) return
    this.setContext(r, tokens, max)
    this.maybeAutoCompact(r)
  }

  /** A session with autoCompact asks for its own /compact once the context is past the limit (queued behind any work in flight). */
  private maybeAutoCompact(r: Rt): void {
    const c = r.s.context
    if (!r.s.autoCompact || !c) return
    const limit = autoCompactLimit(c.max)
    if (c.tokens < limit) { r.compactArmed = true; return }
    if (r.compactArmed === false || r.compacting) return
    if (r.s.status !== 'idle' && r.s.status !== 'running') return
    if (r.s.queued.some((q) => /^\/compact(\s|$)/.test(q.trim()))) return
    r.compactArmed = false
    this.log(r, 'status', `Compacting by itself: ${kTok(c.tokens)} of ${kTok(c.max)} tokens used (limit ${kTok(limit)}).`)
    this.compact(r.s.id, AUTO_COMPACT_FOCUS)
  }

  private setContext(r: Rt, tokens: number, max: number): void {
    const previous = r.s.context?.percent ?? 0
    const percent = Math.max(0, Math.min(100, Math.round((tokens / Math.max(1, max)) * 100)))
    r.s.context = { tokens, max, percent, at: this.now() }
    const tenth = Math.floor(percent / 10)
    if (percent < previous) r.ctxMark = tenth
    else if (tenth > (r.ctxMark ?? 0)) {
      r.ctxMark = tenth
      this.emit({ type: 'context', id: r.s.id, name: r.s.name, percent, previous, tokens, max })
    }
    this.changed(r)
  }

  private onCompacted(r: Rt, meta: { trigger?: string; pre_tokens?: number; post_tokens?: number }): void {
    const before = Number(meta.pre_tokens) || r.s.context?.tokens || 0
    const after = Number(meta.post_tokens) || undefined
    const how = meta.trigger === 'manual' ? 'manual' : 'auto'
    r.s.compactions = (r.s.compactions ?? 0) + 1
    this.log(r, 'status', `Compacted${how === 'auto' ? ' (it was nearly full)' : ''}: ${kTok(before)}${after ? ` → ${kTok(after)}` : ''} tokens`)
    r.lastContext = after
    if (after !== undefined) this.setContext(r, after, r.s.context?.max ?? DEFAULT_CONTEXT_WINDOW)
    else this.changed(r)
    this.emit({ type: 'compacted', id: r.s.id, name: r.s.name, before, after, how })
  }

  private canUseTool(r: Rt, toolName: string, input: Record<string, unknown>, meta: { reason?: string } = {}): Promise<CcPermissionResult> {
    const mode = this.modeOf(r)
    if (toolName === 'AskUserQuestion') {
      const questions = parseQuestions(input)
      if (!questions.length) return Promise.resolve({ behavior: 'allow', updatedInput: input })
      return this.block(r, input, {
        id: `${r.s.id}-q${++this.seq}`, kind: 'question', toolName: 'AskUserQuestion', questions,
        summary: questions.map((q) => q.question).join(' '),
      }, 'needs_input')
    }
    if (toolName === 'ExitPlanMode' && mode !== 'bypass') {
      const plan = String(input.plan ?? '').trim()
      return this.block(r, input, { id: `${r.s.id}-plan${++this.seq}`, kind: 'plan', toolName: 'ExitPlanMode', plan, summary: planHeadline(plan) }, 'needs_permission')
    }
    // the fence asked (outside its folder, deletes, pushes…), or Ask mode and a shell command
    const fence = meta.reason?.startsWith(FENCE_TAG) ? meta.reason.slice(FENCE_TAG.length) : undefined
    if (fence || (SHELL.has(toolName) && mode === 'ask')) {
      const what = SHELL.has(toolName) ? `Run: ${String(input.command ?? '')}` : `${toolName} ${String(input.file_path ?? input.notebook_path ?? input.path ?? '')}`.trim()
      const reason = fence?.replace(/^(Bash|PowerShell|\w+):\s*/, '')
      return this.block(r, input, { id: `${r.s.id}-p${++this.seq}`, kind: 'permission', toolName, summary: what, ...(reason ? { reason } : {}) }, 'needs_permission')
    }
    return Promise.resolve({ behavior: 'allow', updatedInput: input })
  }

  private block(r: Rt, input: Record<string, unknown>, pending: CcPending, status: 'needs_input' | 'needs_permission'): Promise<CcPermissionResult> {
    return new Promise((resolve) => {
      r.resolve = resolve
      r.pendingInput = input
      r.s.pending = pending
      r.s.status = status
      this.changed(r)
      this.emit({ type: 'needs-input', id: r.s.id, name: r.s.name, pending })
    })
  }
}

/** The largest context window the result's models report (the main model's, in practice). */
function windowOf(modelUsage: unknown): number | undefined {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined
  const sizes = Object.values(modelUsage as Record<string, { contextWindow?: unknown }>).map((u) => Number(u?.contextWindow) || 0)
  const max = Math.max(0, ...sizes)
  return max > 0 ? max : undefined
}

/** First line of a plan, as a short headline (markdown and a leading "Plan:" stripped). */
export function planHeadline(plan: string): string {
  const line = plan.split(/\r?\n/).map((l) => l.replace(/^[#>*\s-]+/, '').replace(/\*\*/g, '').trim()).find(Boolean) ?? 'A plan'
  const h = line.replace(/^plan\s*[:\-–]\s*/i, '') || line
  return h.length > 140 ? h.slice(0, 139).trimEnd() + '…' : h
}

function parseQuestions(input: Record<string, unknown>): CcQuestion[] {
  const raw = Array.isArray(input.questions) ? input.questions : []
  return raw.map((q: any) => ({
    question: String(q.question ?? ''),
    header: String(q.header ?? ''),
    options: (Array.isArray(q.options) ? q.options : []).map((o: any) => ({ label: String(o.label ?? ''), description: o.description ? String(o.description) : undefined })),
    multiSelect: !!q.multiSelect,
  })).filter((q) => q.question && q.options.length)
}

/** An extra folder for a session: an existing, specific folder (not a drive or top-level folder), not its own. */
function checkExtraFolder(folder: string, workspace: string): { ok: true; folder: string } | { ok: false; error: string } {
  const f = folder.trim()
  if (!f || !path.isAbsolute(f)) return { ok: false, error: `Give the full path of the folder, not "${folder}".` }
  const abs = path.resolve(f)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return { ok: false, error: `No such folder: ${abs}` }
  if (abs.split(/[\\/]/).filter(Boolean).length < 3) return { ok: false, error: 'That folder is too broad (a drive or top-level folder). Pick a project folder.' }
  if (insideRoot(abs, { root: workspace })) return { ok: false, error: 'That is already inside its own folder.' }
  return { ok: true, folder: abs }
}
