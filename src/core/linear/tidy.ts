/**
 * Board tidy: compare the open issues with what has actually been done (commit messages, finished-session reports,
 * jobs out with sessions) and propose where each card belongs. It only proposes: the moves are shown, and applied
 * when the user says so, each with a comment giving the reason, so the board stops being a list that never moves.
 * Electron-free: the board, the evidence and the model call are injected.
 */
import { orderStates, type LinearIssue, type LinearState, type TidyApplied, type TidyMove, type TidyResult } from '@shared/linear'
import type { LinearClient } from './client'

export type { TidyApplied, TidyMove, TidyResult }

export const TIDY_SYSTEM = `You keep a Kanban board honest. You get its columns, its open issues, and evidence of what has actually been done: recent commit messages per project folder, reports from finished coding sessions, and jobs that are out with a session right now. Propose moves only where the evidence supports them.

Answer with one JSON object and nothing else:
{"moves":[{"issue":"ABC-1","to":"<column name>","reason":"...","evidence":"...","sure":true,"duplicate_of":""}],"notes":"..."}

Rules:
- "to" must be one of the given column names, and not the column the issue is already in.
- An issue whose work the evidence shows as delivered: move it to the review column when the board has one, so the user can check it; to the done column only when a commit plainly covers the whole issue and nothing in it needs trying out. Put the commit (short hash and subject) or the report in "evidence".
- Two open issues that ask for the same thing: move the thinner or newer one to the duplicate column and put the other issue's id in "duplicate_of". Issues that only overlap are not duplicates.
- An issue that a session is working on right now belongs in the in-progress column.
- Leave everything else alone. No evidence, no move: an old issue is not a finished issue. Never propose a canceled column.
- "sure": true only when the evidence names this work unmistakably; false when it is likely and the user should look first.
- reason: one short sentence the user can take in at a glance.
- notes: at most three sentences on what else you noticed (issues too vague to act on, groups that could be one issue). An empty string when there is nothing.`

const OPEN = new Set(['triage', 'backlog', 'unstarted', 'started'])
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

export function openIssues(issues: LinearIssue[], states: LinearState[]): LinearIssue[] {
  const type = new Map(states.map((s) => [s.id, String(s.type)]))
  return issues.filter((i) => OPEN.has(type.get(i.stateId) ?? ''))
}

export function tidyPrompt(x: { states: LinearState[]; issues: LinearIssue[]; evidence: string }): string {
  const name = new Map(x.states.map((s) => [s.id, s.name]))
  return [
    '# Columns (name: kind)',
    ...orderStates(x.states).map((s) => `- ${s.name}: ${s.type}`),
    '',
    '# Open issues (id | column | priority | last changed | title)',
    ...x.issues.map((i) => `${i.identifier} | ${name.get(i.stateId) ?? '?'} | ${i.priorityLabel} | ${i.updatedAt.slice(0, 10)} | ${clip(i.title, 160)}${i.labels.length ? ` [${i.labels.map((l) => l.name).join(', ')}]` : ''}`),
    '',
    '# Evidence',
    x.evidence.trim() || '(none)',
    '',
    'Answer with the JSON object now.'
  ].join('\n')
}

/** The model's answer as moves that can really be made: unknown issues, unknown columns and no-op moves are dropped. */
export function parseTidy(text: string, issues: LinearIssue[], states: LinearState[]): { moves: TidyMove[]; notes: string } | null {
  const from = text.indexOf('{')
  const to = text.lastIndexOf('}')
  if (from < 0 || to <= from) return null
  let o: { moves?: unknown; notes?: unknown }
  try {
    o = JSON.parse(text.slice(from, to + 1)) as typeof o
  } catch {
    return null
  }
  const byId = new Map(issues.map((i) => [i.identifier.toUpperCase(), i]))
  const stateName = new Map(states.map((s) => [s.id, s.name]))
  const byName = new Map(states.map((s) => [s.name.toLowerCase(), s]))
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const moves: TidyMove[] = []
  for (const raw of Array.isArray(o.moves) ? (o.moves as Array<Record<string, unknown>>) : []) {
    const issue = byId.get(str(raw?.issue).toUpperCase())
    const target = byName.get(str(raw?.to).toLowerCase())
    if (!issue || !target || target.id === issue.stateId || target.type === 'canceled') continue
    if (moves.some((m) => m.issue === issue.identifier)) continue
    const dup = str(raw.duplicate_of).toUpperCase()
    const duplicateOf = target.type === 'duplicate' && byId.has(dup) && dup !== issue.identifier.toUpperCase() ? byId.get(dup)!.identifier : undefined
    // a duplicate without the issue it duplicates cannot be linked: not a move worth making
    if (target.type === 'duplicate' && !duplicateOf) continue
    moves.push({ issue: issue.identifier, title: issue.title, from: stateName.get(issue.stateId) ?? '', to: target.name, reason: str(raw.reason) || 'No reason given.', ...(str(raw.evidence) ? { evidence: str(raw.evidence) } : {}), sure: raw.sure === true, ...(duplicateOf ? { duplicateOf } : {}) })
  }
  return { moves, notes: str(o.notes) }
}

export interface TidyDeps {
  client: Pick<LinearClient, 'board' | 'update' | 'comment'>
  /** Mark `issue` as a duplicate of `other` (Linear then moves it to its duplicate column). */
  link(issue: string, other: string): Promise<void>
  /** What has been done lately, as text: commits per folder, session reports, jobs under way. */
  evidence(): Promise<string>
  model(system: string, prompt: string): Promise<string>
  trace?(ev: string, data: Record<string, unknown>): void
  now?(): number
}

export class BoardKeeper {
  /** The latest proposal, kept so the view and the voice tools act on the same list. */
  last: TidyResult | null = null
  private ids = new Map<string, { id: string; states: LinearState[] }>()

  constructor(private readonly deps: TidyDeps) {}

  async propose(teamId?: string): Promise<TidyResult> {
    const t0 = Date.now()
    const board = await this.deps.client.board(teamId)
    const issues = openIssues(board.issues, board.states)
    const out = await this.deps.model(TIDY_SYSTEM, tidyPrompt({ states: board.states, issues, evidence: await this.deps.evidence() }))
    const parsed = parseTidy(out, issues, board.states)
    if (!parsed) throw new Error('The board check did not come back in a form that can be used. Try again.')
    this.ids = new Map(issues.map((i) => [i.identifier, { id: i.id, states: board.states }]))
    this.last = { at: (this.deps.now ?? Date.now)(), team: board.team.key, looked: issues.length, moves: parsed.moves, notes: parsed.notes }
    this.deps.trace?.('linear.tidy', { looked: issues.length, moves: parsed.moves.length, sure: parsed.moves.filter((m) => m.sure).length, ms: Date.now() - t0 })
    return this.last
  }

  /** Make the proposed moves for these issues (all the sure ones when none are named). Applied moves leave the proposal. */
  async apply(issues?: string[]): Promise<TidyApplied> {
    const last = this.last
    if (!last) return { applied: [], failed: [] }
    const want = issues?.length ? new Set(issues.map((i) => i.trim().toUpperCase())) : null
    const todo = last.moves.filter((m) => (want ? want.has(m.issue.toUpperCase()) : m.sure))
    const result: TidyApplied = { applied: [], failed: [] }
    for (const m of todo) {
      try {
        const known = this.ids.get(m.issue)
        if (!known) throw new Error('not on the board any more')
        if (m.duplicateOf) await this.deps.link(m.issue, m.duplicateOf)
        else {
          const target = known.states.find((s) => s.name === m.to)
          if (!target) throw new Error(`no column called ${m.to}`)
          await this.deps.client.update(known.id, { stateId: target.id })
        }
        await this.deps.client.comment(known.id, `Board tidy: ${m.reason}${m.evidence ? ` (${m.evidence})` : ''}`).catch(() => undefined)
        result.applied.push({ issue: m.issue, to: m.to })
      } catch (e) {
        result.failed.push({ issue: m.issue, error: (e as Error).message })
      }
    }
    const done = new Set(result.applied.map((a) => a.issue))
    this.last = { ...last, moves: last.moves.filter((m) => !done.has(m.issue)) }
    this.deps.trace?.('linear.tidy_applied', { applied: result.applied.length, failed: result.failed.length })
    return result
  }
}
