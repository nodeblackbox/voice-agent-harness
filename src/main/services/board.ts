import { execFile } from 'node:child_process'
import type { ToolSet } from 'ai'
import type { CcResult, CcSession } from '@shared/claude'
import type { LinearJob, LinearSend } from '@shared/linear'
import type { ClaudeSessionManager } from '@core/claude/manager'
import type { FollowThrough } from '@core/claude/followup'
import type { LinearClient } from '@core/linear/client'
import { issuePrompt } from '@core/linear/jobs'
import { BoardKeeper } from '@core/linear/tidy'

const COMMITS_PER_FOLDER = 60
const MAX_FOLDERS = 8

/** Recent commit subjects of a folder ("abc1234 2026-12-01 Subject"), or '' when it is not a git repository. */
function recentCommits(folder: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['-C', folder, 'log', '-n', String(COMMITS_PER_FOLDER), '--since=120.days', '--date=short', '--pretty=format:%h %ad %s'], { windowsHide: true, timeout: 6000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim()))
  })
}

export interface BoardDeps {
  linear: LinearClient
  /** The Linear voice tools: the duplicate link goes through the same code. */
  tools: ToolSet
  manager: ClaudeSessionManager
  follow: FollowThrough
  /** Folders whose commit history counts as evidence: the app's own source and the registered projects. */
  folders: () => string[]
  model: (system: string, prompt: string) => Promise<string>
  trace: (ev: string, data: Record<string, unknown>) => void
}

/** The board's link to the sessions: hand a card to one, see who is on what, and the tidy check. */
export class BoardService {
  readonly keeper: BoardKeeper

  constructor(private readonly d: BoardDeps) {
    this.keeper = new BoardKeeper({
      client: d.linear,
      link: async (issue, other) => {
        const t = d.tools.linear_link_issues as unknown as { execute: (a: unknown, c: unknown) => Promise<{ error?: string }> }
        const r = await t.execute({ id: issue, other, relation: 'duplicate' }, { toolCallId: 'board-tidy', messages: [] })
        if (r?.error) throw new Error(r.error)
      },
      evidence: () => this.evidence(),
      model: d.model,
      trace: d.trace
    })
  }

  /** Issues that are out with a session right now. */
  jobs(): LinearJob[] {
    return this.d.follow.open().filter((j) => j.issue).map((j) => ({ issue: j.issue!, sessionId: j.sessionId, session: j.session, startedAt: j.startedAt }))
  }

  /** Hand an issue to a session as a full task. The card then moves by itself (see core/linear/jobs). */
  async send(x: LinearSend): Promise<CcResult<{ session: CcSession; queued: boolean }>> {
    const detail = await this.d.linear.issue(String(x.issue))
    let session: CcSession | undefined
    if (x.start) {
      const r = this.d.manager.start(x.start.name.trim() || detail.identifier, undefined, { folder: x.start.folder?.trim() || undefined })
      if (!r.ok) return r
      session = r.session
    } else session = x.sessionId ? this.d.manager.get(x.sessionId) : undefined
    if (!session) return { ok: false, error: 'That session is gone.' }
    const prompt = issuePrompt(detail, x.note)
    this.d.follow.track({ sessionId: session.id, session: session.name, ask: [`${detail.identifier}: ${detail.title}`, x.note?.trim()].filter(Boolean).join('\n\n'), task: prompt, issue: detail.identifier, from: 'board' })
    const sent = this.d.manager.send(session.id, prompt)
    if (!sent.ok) {
      this.d.follow.forget(session.id)
      return sent
    }
    this.d.trace('linear.sent', { issue: detail.identifier, session: session.name, queued: !!sent.queued, chars: prompt.length })
    return { ok: true, session: this.d.manager.get(session.id) ?? session, queued: !!sent.queued }
  }

  private async evidence(): Promise<string> {
    const folders = [...new Set(this.d.folders().filter(Boolean))].slice(0, MAX_FOLDERS)
    const commits = await Promise.all(folders.map(async (f) => ({ f, log: await recentCommits(f) })))
    const reports = this.d.follow.reports().slice(0, 30)
    const parts = [
      ...commits.filter((c) => c.log).map((c) => `## Commits in ${c.f} (newest first)\n${c.log}`),
      reports.length ? `## Reports from finished sessions (newest first)\n${reports.map((r) => `- ${new Date(r.at).toISOString().slice(0, 10)} ${r.session}${r.issue ? ` [${r.issue}]` : ''}: ${r.verdict}: ${r.headline}`).join('\n')}` : '',
      this.jobs().length ? `## Out with a session right now\n${this.jobs().map((j) => `- ${j.issue}: ${j.session}`).join('\n')}` : ''
    ]
    return parts.filter(Boolean).join('\n\n')
  }
}
