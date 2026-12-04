/**
 * What the board does when a Claude Code session works on an issue: the card moves to the first "started" column
 * when the job is handed over, and to the review column when the job is checked and done, each with a comment
 * saying who did what. Nothing is ever moved to Done: that stays the user's call.
 */
import type { ReportVerdict } from '@shared/followup'
import type { LinearIssueDetail, LinearState } from '@shared/linear'
import type { IssueHooks } from '../claude/followup'
import type { LinearClient } from './client'

type Board = Pick<LinearClient, 'issue' | 'board' | 'update' | 'comment'>

const isReview = (s: LinearState): boolean => /review|test|verify|qa/i.test(s.name)

/** The column a job in progress belongs in, and the one for work waiting to be checked (null when the team has none). */
export function jobColumns(states: LinearState[]): { working: LinearState | null; review: LinearState | null } {
  const started = states.filter((s) => s.type === 'started').sort((a, b) => a.position - b.position)
  return { working: started.find((s) => !isReview(s)) ?? started[0] ?? null, review: started.find(isReview) ?? null }
}

export function issueHooks(client: Board, log: (m: string) => void = () => undefined): IssueHooks {
  const load = async (issue: string) => {
    const detail = await client.issue(issue)
    const board = await client.board(issue.split('-')[0])
    return { detail, ...jobColumns(board.states) }
  }
  const guard = async (what: string, fn: () => Promise<string | undefined>): Promise<string | undefined> => {
    try {
      return await fn()
    } catch (e) {
      log(`${what}: ${(e as Error).message}`)
      return undefined
    }
  }
  return {
    started: (issue, session) =>
      guard(`${issue} started`, async () => {
        const { detail, working } = await load(issue)
        const waiting = ['triage', 'backlog', 'unstarted'].includes(detail.state.type)
        if (waiting && working) await client.update(detail.id, { stateId: working.id })
        await client.comment(detail.id, `Handed to the Claude Code session "${session}".`)
        return waiting && working ? `${detail.identifier} moved to ${working.name}` : undefined
      }),
    finished: (issue, session, verdict: ReportVerdict, headline) =>
      guard(`${issue} finished`, async () => {
        if (verdict === 'finished' || verdict === 'continued') return undefined
        const { detail, review } = await load(issue)
        if (verdict !== 'done') {
          await client.comment(detail.id, `"${session}" stopped before this was finished: ${headline}. It is waiting on a decision.`)
          return undefined
        }
        const closed = ['completed', 'canceled', 'duplicate'].includes(detail.state.type)
        const move = !closed && review && detail.state.id !== review.id
        if (move) await client.update(detail.id, { stateId: review.id })
        await client.comment(detail.id, `"${session}" reports this done: ${headline}.${move ? ` Moved to ${review.name} to be checked.` : ''}`)
        return move ? `${detail.identifier} moved to ${review.name}` : `${detail.identifier} is ready to be checked`
      })
  }
}

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/**
 * An issue as a task for a Claude Code session: everything the card says (description, sub-issues, the latest
 * comments), what the user added when sending it, and what to report back so the result can be checked.
 */
export function issuePrompt(d: LinearIssueDetail, note = ''): string {
  const comments = d.comments.slice(-6).map((c) => `- ${c.user ?? 'someone'} (${c.createdAt.slice(0, 10)}): ${cut(c.body.replace(/\s+/g, ' ').trim(), 500)}`)
  const tags = [d.state.name, d.priorityLabel, ...d.labels.map((l) => l.name), ...(d.project ? [`project ${d.project}`] : [])].join(', ')
  return [
    `# ${d.identifier}: ${d.title}`,
    `From the user's Linear board (${tags}). Do the work this issue describes.`,
    note.trim() ? `## The user added\n${note.trim()}` : '',
    `## Description\n${d.description?.trim() ? cut(d.description.trim(), 6000) : 'The issue has no description: the title is all there is. If that is not enough to do it well, ask one clear question before building.'}`,
    d.parent ? `## Part of\n${d.parent.identifier}: ${d.parent.title}` : '',
    d.children.length ? `## Sub-issues\n${d.children.map((c) => `- ${c.identifier} (${c.state}): ${c.title}`).join('\n')}` : '',
    comments.length ? `## Latest comments\n${comments.join('\n')}` : '',
    '## When you finish\nSay plainly what you changed, how you checked it, and anything left open. The card is moved for you: do not change the issue yourself.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

