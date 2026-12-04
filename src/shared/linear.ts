// Linear board types, shared by the main-process client and the Linear view.

/** Linear's fixed state types; names are free text, so the board is built on these. */
export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'duplicate'

export interface LinearTeam {
  id: string
  key: string
  name: string
}

export interface LinearState {
  id: string
  name: string
  type: LinearStateType | string
  color: string
  position: number
}

export interface LinearLabel {
  name: string
  color: string
}

export interface LinearIssue {
  id: string
  identifier: string
  title: string
  priority: number
  priorityLabel: string
  estimate: number | null
  dueDate: string | null
  updatedAt: string
  stateId: string
  assignee: { name: string; avatarUrl: string | null } | null
  labels: LinearLabel[]
  parent: string | null
  project: string | null
}

export interface LinearBoard {
  team: LinearTeam
  teams: LinearTeam[]
  states: LinearState[]
  issues: LinearIssue[]
  /** More issues exist than the board fetched. */
  truncated: boolean
  fetchedAt: number
}

export interface LinearComment {
  id: string
  body: string
  createdAt: string
  user: string | null
}

export interface LinearIssueDetail {
  id: string
  identifier: string
  title: string
  description: string | null
  url: string
  priority: number
  priorityLabel: string
  estimate: number | null
  dueDate: string | null
  createdAt: string
  state: { id: string; name: string; type: string; color: string }
  assignee: string | null
  creator: string | null
  project: string | null
  labels: LinearLabel[]
  parent: { identifier: string; title: string } | null
  children: Array<{ identifier: string; title: string; state: string }>
  relations: Array<{ type: string; identifier: string; title: string; inverse: boolean }>
  comments: LinearComment[]
}

export interface LinearIssueCreate {
  teamId: string
  title: string
  description?: string
  priority?: number
  stateId?: string
}

export interface LinearIssuePatch {
  stateId?: string
  priority?: number
  title?: string
  description?: string
}

export interface TidyMove {
  issue: string
  title: string
  from: string
  to: string
  reason: string
  /** The commit or report that shows it. */
  evidence?: string
  /** The evidence names this work unmistakably (false: likely, worth a look first). */
  sure: boolean
  duplicateOf?: string
}

export interface TidyResult {
  at: number
  team: string
  /** Open issues looked at. */
  looked: number
  moves: TidyMove[]
  notes: string
}

export interface TidyApplied {
  applied: Array<{ issue: string; to: string }>
  failed: Array<{ issue: string; error: string }>
}

/** Hand an issue to a Claude Code session: an existing one, or a new one started for it. */
export interface LinearSend {
  issue: string
  sessionId?: string
  /** Start a new session with this name instead; `folder`: a project path or workspace folder name (empty: a sandbox). */
  start?: { name: string; folder?: string }
  /** Anything to add to the issue's own text. */
  note?: string
}

/** An issue a session is working on right now, for the chip on its card. */
export interface LinearJob {
  issue: string
  sessionId: string
  session: string
  startedAt: number
}

/** 0 is "no priority"; 1 is the most urgent. */
export const PRIORITIES: Array<{ value: number; label: string }> = [
  { value: 1, label: 'Urgent' },
  { value: 2, label: 'High' },
  { value: 3, label: 'Medium' },
  { value: 4, label: 'Low' },
  { value: 0, label: 'No priority' }
]

const TYPE_ORDER: Record<string, number> = { triage: 0, backlog: 1, unstarted: 2, started: 3, completed: 4, canceled: 5, duplicate: 6 }

/** Board column order: by state type, then Linear's position (position alone mixes types). */
export function orderStates(states: LinearState[]): LinearState[] {
  return [...states].sort((a, b) => (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) || a.position - b.position)
}

/** Sort order inside a column: priority (urgent first, none last), then most recently updated. */
export function orderIssues(issues: LinearIssue[]): LinearIssue[] {
  const rank = (p: number): number => (p === 0 ? 5 : p)
  return [...issues].sort((a, b) => rank(a.priority) - rank(b.priority) || b.updatedAt.localeCompare(a.updatedAt))
}

export function priorityLabel(p: number): string {
  return PRIORITIES.find((x) => x.value === p)?.label ?? 'No priority'
}
