/**
 * Follow-through: when a Claude Code session finishes a job the assistant handed it, check the result against what
 * the user asked for and decide what happens next, so a job does not stop at "here is the plan" with nobody looking.
 * Three outcomes: it is done; it stopped short and the next step is obvious (sent for the user, a few times at
 * most); or only the user can decide (their question is kept waiting). Every outcome becomes a report for the Inbox.
 * Electron-free: the model call, the session manager, the Linear board and the file are injected.
 */
import type { FollowMode, ReportVerdict, SessionJob, SessionReport } from '@shared/followup'

export interface Verdict {
  verdict: 'done' | 'continue' | 'ask'
  headline: string
  next?: string
  question?: string
  reason?: string
}

export const FOLLOW_SYSTEM = `You check the work of Claude Code, a coding agent, for a user who handed it a job by voice and walked away. You are given what the user asked for (their own words: transcribed speech, with filler and mis-heard words), the brief the agent was sent, any next steps already sent on the user's behalf, and the agent's final reply. Decide what should happen now.

Answer with one JSON object and nothing else:
{"verdict": "done" | "continue" | "ask", "headline": "...", "next": "...", "question": "...", "reason": "..."}

- headline: one plain sentence, at most 25 words, saying what the agent actually did, to be read out to the user. No file paths, no praise.
- "done": the reply shows that what was asked for was done, or as much of it as can be done without the user. A finished job that mentions optional extras is done.
- "continue": the agent stopped before finishing what the user ASKED for, and what comes next needs no decision from the user. Typical cases: it researched or planned when it was asked to build; it did the first part of an ask with several parts; it offered to do something that was already part of the ask ("I can do X next if you want"); it left failing tests or an error it can fix itself; it asked permission for a step the user had already asked for. Put the instruction for the agent in "next": specific and self-contained, two to six sentences, naming what remains and what finished looks like.
- "ask": going on needs something only the user can give: a choice between real alternatives, a missing fact or credential, a preference, or approval of work the user did not ask for. Put the one question in "question", worded so it can be answered out loud, with the options when there are some.
- Look at the purpose, not only the literal words. When the user asked for research, a plan or an investigation in order to do something ("learn X so we can build Y", "find out why it breaks so we can fix it"), finished research is a halfway point: the purpose is not served until Y exists. If the findings settle what to do and the work belongs in this agent's own folder, choose "continue" with the build step. If it belongs to another project or session, costs money, or the findings leave a real choice open, choose "ask": the question says in one clause what was found and then what you propose ("It found that X. Shall it now do Y?"). Never "done" while the thing the user was after still does not exist.
- Never choose "continue" for deleting data, spending money, publishing, deploying, merging into or pushing to a main branch, messaging people, or anything beyond what the user asked for, unless the user's own words ask for exactly that. Those are "ask".
- If next steps were already sent and the reply shows no progress on them, do not send the same step again: choose "ask" and say what is stuck.
- Unsure between "continue" and "ask": choose "ask". Choose "done" only when the user's request is covered.
- reason: one sentence on why.`

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** A sentence without its closing full stop, so a caller can place it mid-line. */
const bare = (s: string): string => oneLine(s).replace(/[.\s]+$/, '')

export interface ReviewInput {
  job: SessionJob
  summary: string
  changedFiles?: number | null
  folder?: string
}

export function followPrompt(x: ReviewInput): string {
  const steps = x.job.steps.map((s, i) => `${i + 1}. ${clip(oneLine(s.prompt), 600)}`)
  return [
    "# What the user asked for (their own words)",
    x.job.ask.trim() || '(not recorded: go by the brief)',
    '',
    '# The brief the agent was sent',
    clip(x.job.task.trim(), 6000) || '(none)',
    '',
    '# Next steps already sent on the user\'s behalf',
    steps.length ? steps.join('\n') : '(none)',
    '',
    `# The agent's final reply${typeof x.changedFiles === 'number' ? ` (${x.changedFiles} uncommitted changed file${x.changedFiles === 1 ? '' : 's'} in its folder)` : ''}`,
    clip(x.summary.trim(), 8000) || '(empty)',
    '',
    'Answer with the JSON object now.'
  ].join('\n')
}

/** The reviewer's JSON, read leniently (it may arrive in a code fence or with a line of preamble). Null when unusable. */
export function parseVerdict(text: string): Verdict | null {
  const from = text.indexOf('{')
  const to = text.lastIndexOf('}')
  if (from < 0 || to <= from) return null
  let o: Record<string, unknown>
  try {
    o = JSON.parse(text.slice(from, to + 1)) as Record<string, unknown>
  } catch {
    return null
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const headline = str(o.headline)
  let verdict = str(o.verdict).toLowerCase()
  if (!headline || !['done', 'continue', 'ask'].includes(verdict)) return null
  const next = str(o.next)
  const question = str(o.question)
  // a verdict without the text it needs cannot be acted on: fall to the safer side
  if (verdict === 'continue' && !next) verdict = question ? 'ask' : 'done'
  if (verdict === 'ask' && !question) verdict = 'done'
  return { verdict: verdict as Verdict['verdict'], headline, ...(next ? { next } : {}), ...(question ? { question } : {}), ...(str(o.reason) ? { reason: str(o.reason) } : {}) }
}

/** What the board does for a job that works on an issue. Each returns a short note for the report, or nothing. */
export interface IssueHooks {
  started(issue: string, session: string): Promise<string | undefined>
  finished(issue: string, session: string, verdict: ReportVerdict, headline: string): Promise<string | undefined>
}

export interface FollowState {
  jobs: SessionJob[]
  reports: SessionReport[]
}

export interface FollowDeps {
  settings(): { mode: FollowMode; maxSteps: number }
  /** The reviewing model. */
  review(system: string, prompt: string): Promise<string>
  /** Give a session its next instruction. */
  send(sessionId: string, prompt: string): { ok: boolean; error?: string }
  /** The session is working, or has more prompts waiting behind the one that just finished. */
  busy(sessionId: string): boolean
  issues?: IssueHooks
  load?(): FollowState | null
  save?(state: FollowState): void
  onChange?(reports: SessionReport[]): void
  trace?(ev: string, data: Record<string, unknown>): void
  now?(): number
  id?(): string
}

export interface Finished {
  sessionId: string
  session: string
  summary: string
  changedFiles?: number | null
  folder?: string
}

export const MAX_REPORTS = 200
const ASK_CHARS = 4000

export class FollowThrough {
  private jobs: SessionJob[] = []
  private all: SessionReport[] = []
  private readonly now: () => number
  private readonly newId: () => string

  constructor(private readonly deps: FollowDeps) {
    this.now = deps.now ?? Date.now
    let n = 0
    this.newId = deps.id ?? (() => `${this.now().toString(36)}-${(n++).toString(36)}`)
    const s = deps.load?.()
    if (s) {
      this.jobs = Array.isArray(s.jobs) ? s.jobs : []
      this.all = Array.isArray(s.reports) ? s.reports : []
    }
  }

  reports(): SessionReport[] {
    return [...this.all]
  }

  /** Jobs still out with a session, for the board ("who is working on this card"). */
  open(): SessionJob[] {
    return [...this.jobs]
  }

  /**
   * Remember a task handed to a session. Call it before the task is sent. Older jobs of a session that is not
   * working are dropped: they were interrupted or never ran, and would be blamed for the next result.
   */
  track(j: { sessionId: string; session: string; ask: string; task: string; issue?: string; from: SessionJob['from'] }): SessionJob {
    if (!this.deps.busy(j.sessionId)) this.jobs = this.jobs.filter((x) => x.sessionId !== j.sessionId)
    const issue = j.issue?.trim().toUpperCase() || undefined
    const job: SessionJob = { id: this.newId(), sessionId: j.sessionId, session: j.session, ask: clip(j.ask.trim(), ASK_CHARS), task: j.task.trim(), ...(issue ? { issue } : {}), from: j.from, startedAt: this.now(), steps: [] }
    this.jobs.push(job)
    this.deps.trace?.('follow.tracked', { session: j.session, from: j.from, issue, askChars: job.ask.length, taskChars: job.task.length })
    this.persist(false)
    if (issue && this.deps.issues) void this.deps.issues.started(issue, j.session).catch(() => undefined)
    return job
  }

  /** The brief of a tracked job turned out longer than the short task it was tracked with. */
  setTask(jobId: string, task: string): void {
    const job = this.jobs.find((x) => x.id === jobId)
    if (job && task.trim()) {
      job.task = task.trim()
      this.persist(false)
    }
  }

  /** A session was removed: forget its jobs (its reports stay). */
  forget(sessionId: string): void {
    const before = this.jobs.length
    this.jobs = this.jobs.filter((x) => x.sessionId !== sessionId)
    if (this.jobs.length !== before) this.persist(false)
  }

  /**
   * A session finished a run. Returns the report and the line to say, or null when follow-through is off (the
   * caller then announces it the plain way). `say` is null when the plain announcement is the right one.
   */
  async finished(e: Finished): Promise<{ report: SessionReport; say: string | null } | null> {
    const { mode, maxSteps } = this.deps.settings()
    if (mode === 'off') return null
    const job = this.jobs.find((x) => x.sessionId === e.sessionId)
    const base = { id: this.newId(), at: this.now(), sessionId: e.sessionId, session: e.session, summary: clip(e.summary.trim(), 6000), changedFiles: e.changedFiles ?? null, read: false }
    if (!job) {
      // nobody handed this over (typed into the session directly): report it, check nothing
      return { report: this.add({ ...base, verdict: 'finished', headline: bare(clip(firstSentence(e.summary) || 'Finished', 200)) }), say: null }
    }
    const t0 = this.now()
    let v: Verdict | null = null
    let error: string | undefined
    try {
      v = parseVerdict(await this.deps.review(FOLLOW_SYSTEM, followPrompt({ job, summary: e.summary, changedFiles: e.changedFiles, folder: e.folder })))
      if (!v) error = 'the reviewer did not answer in the expected form'
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    if (!v) {
      this.drop(job)
      this.deps.trace?.('follow.review', { session: e.session, verdict: 'unchecked', error, ms: this.now() - t0 })
      return { report: this.add({ ...base, verdict: 'finished', headline: bare(clip(firstSentence(e.summary) || 'Finished', 200)), ask: job.ask, issue: job.issue, reason: `Not checked: ${error}` }), say: null }
    }

    const common = { ...base, headline: bare(v.headline), ask: job.ask, issue: job.issue, reason: v.reason }
    let report: SessionReport
    let say: string
    if (v.verdict === 'continue' && v.next) {
      // more prompts are already waiting behind this one: a step sent now would land after them, out of order
      const behind = this.deps.busy(e.sessionId)
      const may = mode === 'auto' && job.steps.length < maxSteps && !behind
      const sent = may ? this.deps.send(e.sessionId, followUpPrompt(v.next)) : { ok: false as const, error: undefined }
      if (sent.ok) {
        job.steps.push({ at: this.now(), prompt: v.next })
        report = { ...common, verdict: 'continued', next: v.next }
        say = `${e.session} stopped short: ${common.headline}. I've told it to carry on.`
      } else {
        this.drop(job)
        const why = sent.error ? `It could not be sent (${sent.error}).` : mode !== 'auto' ? '' : behind ? 'It has other work queued, so the step was not sent.' : `It has already been sent on ${job.steps.length} time${job.steps.length === 1 ? '' : 's'}.`
        report = { ...common, verdict: 'suggested', next: v.next, reason: [v.reason, why].filter(Boolean).join(' ') || undefined }
        say = `${e.session} stopped short: ${common.headline}. The next step is ready in your inbox; say the word and I'll send it.`
      }
    } else if (v.verdict === 'ask' && v.question) {
      this.drop(job)
      report = { ...common, verdict: 'needs_you', question: v.question }
      say = `${e.session} needs you. ${common.headline}. ${oneLine(v.question)}`
    } else {
      this.drop(job)
      report = { ...common, verdict: 'done' }
      say = `${e.session} is done. ${common.headline}.`
    }
    if (job.issue && this.deps.issues && report.verdict !== 'continued') {
      const moved = await this.deps.issues.finished(job.issue, e.session, report.verdict, common.headline).catch(() => undefined)
      if (moved) {
        report.moved = moved
        if (report.verdict === 'done') say += ` ${moved}.`
      }
    }
    this.deps.trace?.('follow.review', { session: e.session, verdict: report.verdict, steps: job.steps.length, issue: job.issue, ms: this.now() - t0, headline: clip(common.headline, 160) })
    return { report: this.add(report), say }
  }

  /** A session's run failed: its job cannot go on by itself. */
  failed(sessionId: string, session: string, error: string): SessionReport | null {
    if (this.deps.settings().mode === 'off') return null
    const job = this.jobs.find((x) => x.sessionId === sessionId)
    if (!job) return null
    this.drop(job)
    return this.add({ id: this.newId(), at: this.now(), sessionId, session, verdict: 'needs_you', headline: 'The run failed before the job was finished', summary: clip(error, 2000), ask: job.ask, issue: job.issue, question: 'Shall it try again?', next: 'The last run failed. Pick the job up again where it stopped and finish it.', read: false })
  }

  /**
   * The user dealt with a report. send: the suggested next step (or `text` in its place) goes to the session.
   * reply: `text` answers its question. dismiss: nothing is sent.
   */
  act(reportId: string, action: 'send' | 'reply' | 'dismiss', text = ''): { ok: true; report: SessionReport } | { ok: false; error: string } {
    const r = this.all.find((x) => x.id === reportId)
    if (!r) return { ok: false, error: 'That report is gone.' }
    if (action !== 'dismiss') {
      const prompt = action === 'send' ? text.trim() || r.next || '' : text.trim()
      if (!prompt) return { ok: false, error: action === 'send' ? 'There is no next step to send.' : 'Nothing was written.' }
      const job = this.track({ sessionId: r.sessionId, session: r.session, ask: [r.ask, action === 'reply' && r.question ? `Asked: ${r.question}\nThe user answered: ${prompt}` : ''].filter(Boolean).join('\n\n'), task: prompt, issue: r.issue, from: 'inbox' })
      const sent = this.deps.send(r.sessionId, action === 'reply' && r.question ? `You asked: ${r.question}\n\nThe user's answer: ${prompt}` : prompt)
      if (!sent.ok) {
        this.drop(job)
        return { ok: false, error: sent.error ?? 'It could not be sent.' }
      }
      this.deps.trace?.('follow.act', { session: r.session, action, chars: prompt.length })
    }
    r.handled = true
    r.read = true
    this.persist()
    return { ok: true, report: r }
  }

  /** Mark reports read: the given ones, or all. */
  markRead(ids?: string[]): void {
    const want = ids ? new Set(ids) : null
    let changed = false
    for (const r of this.all) {
      if (!r.read && (!want || want.has(r.id))) {
        r.read = true
        changed = true
      }
    }
    if (changed) this.persist()
  }

  /** Clear reports that no longer want anything (read, and not an open question or suggestion). */
  clearRead(): void {
    const keep = this.all.filter((r) => !r.read || (!r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested')))
    if (keep.length !== this.all.length) {
      this.all = keep
      this.persist()
    }
  }

  private drop(job: SessionJob): void {
    this.jobs = this.jobs.filter((x) => x !== job)
  }

  private add(r: SessionReport): SessionReport {
    this.all.unshift(r)
    if (this.all.length > MAX_REPORTS) this.all.length = MAX_REPORTS
    this.persist()
    return r
  }

  private persist(notify = true): void {
    this.deps.save?.({ jobs: this.jobs, reports: this.all })
    if (notify) this.deps.onChange?.(this.reports())
  }
}

/** A next step as the session sees it: marked as coming from the assistant, not typed by the user. */
export function followUpPrompt(next: string): string {
  return `Follow-up from the user's assistant, which checked your last reply against what the user asked for:\n\n${next.trim()}\n\nIf this needs a decision that is really the user's to make, stop and ask it as one clear question instead.`
}

function firstSentence(text: string): string {
  const t = oneLine(text.replace(/[#*_`>]/g, ''))
  const m = /^(.{12,}?[.!?])(\s|$)/.exec(t)
  return (m?.[1] ?? t).trim()
}

/** The open questions and suggestions as lines for the voice model's prompt, newest first. Empty when none. */
export function waitingBlock(reports: SessionReport[], max = 4): string {
  const open = reports.filter((r) => !r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested')).slice(0, max)
  if (!open.length) return ''
  return open
    .map((r) => (r.verdict === 'needs_you' ? `- ${r.session}: ${r.headline}. It needs the user's answer: ${clip(oneLine(r.question ?? ''), 300)}` : `- ${r.session}: ${r.headline}. Suggested next step, not sent yet: ${clip(oneLine(r.next ?? ''), 300)}`))
    .join('\n')
}
