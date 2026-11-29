// A small Linear GraphQL client for the board. No Electron: the key and fetch are injected.
// Personal API keys go in Authorization WITHOUT "Bearer"; OAuth tokens (lin_oauth_…) need "Bearer".
import type {
  LinearBoard,
  LinearIssue,
  LinearIssueCreate,
  LinearIssueDetail,
  LinearIssuePatch,
  LinearState,
  LinearTeam
} from '@shared/linear'

export const LINEAR_ENDPOINT = 'https://api.linear.app/graphql'
/** Cards per board fetch. Kept well under Linear's 10,000-point query complexity cap. */
export const BOARD_PAGE = 150

export interface LinearDeps {
  key: () => string | undefined
  fetch?: typeof fetch
}

export class LinearError extends Error {
  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message)
  }
}

const TEAMS = `query Teams { teams(first: 50) { nodes { id key name } } }`

const BOARD = `query Board($teamId: String!, $first: Int!) {
  team(id: $teamId) { id key name states { nodes { id name type color position } }
    issues(first: $first, orderBy: updatedAt) {
      nodes { id identifier title priority priorityLabel estimate dueDate updatedAt
        state { id } assignee { name avatarUrl } labels(first: 5) { nodes { name color } }
        parent { identifier } project { name } }
      pageInfo { hasNextPage } } } }`

// Every nested list has first: N; without them this query costs over 10,000 points and Linear rejects it.
const ISSUE = `query Issue($id: String!) { issue(id: $id) {
  id identifier title description url priority priorityLabel estimate dueDate createdAt
  state { id name type color } assignee { name } creator { name } project { name }
  labels(first: 10) { nodes { name color } }
  parent { identifier title } children(first: 20) { nodes { identifier title state { name } } }
  relations(first: 20) { nodes { type relatedIssue { identifier title } } }
  inverseRelations(first: 20) { nodes { type issue { identifier title } } }
  comments(first: 30) { nodes { id body createdAt user { name } } } } }`

const UPDATE = `mutation Update($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { id } } }`

const CREATE = `mutation Create($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier } } }`

const COMMENT = `mutation Comment($input: CommentCreateInput!) {
  commentCreate(input: $input) { success comment { id } } }`

interface Node<T> {
  nodes: T[]
}

interface RawIssue {
  id: string
  identifier: string
  title: string
  priority: number
  priorityLabel: string
  estimate: number | null
  dueDate: string | null
  updatedAt: string
  state: { id: string }
  assignee: { name: string; avatarUrl: string | null } | null
  labels: Node<{ name: string; color: string }>
  parent: { identifier: string } | null
  project: { name: string } | null
}

export class LinearClient {
  private readonly fetch: typeof fetch

  constructor(private readonly deps: LinearDeps) {
    this.fetch = deps.fetch ?? globalThis.fetch.bind(globalThis)
  }

  get configured(): boolean {
    return !!this.deps.key()
  }

  async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const key = this.deps.key()
    if (!key) throw new LinearError('No Linear API key. Add LINEAR_API_KEY to .env.', 'NO_KEY')
    const auth = key.startsWith('lin_oauth_') ? `Bearer ${key}` : key
    const res = await this.fetch(LINEAR_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables })
    })
    let body: { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> }
    try {
      body = (await res.json()) as typeof body
    } catch {
      throw new LinearError(`Linear replied ${res.status} with no JSON`, String(res.status))
    }
    const e = body.errors?.[0]
    if (e) {
      const code = e.extensions?.code
      const msg = code === 'RATELIMITED' ? `Linear rate limit hit; try again in ${res.headers.get('retry-after') ?? 'a minute'}s` : e.message
      throw new LinearError(msg, code)
    }
    if (!res.ok || !body.data) throw new LinearError(`Linear replied ${res.status}`, String(res.status))
    return body.data
  }

  async teams(): Promise<LinearTeam[]> {
    const d = await this.query<{ teams: Node<LinearTeam> }>(TEAMS)
    return d.teams.nodes
  }

  /** The board for one team; the first team when none is given or the given one is gone. */
  async board(teamId?: string): Promise<LinearBoard> {
    const teams = await this.teams()
    const team = teams.find((t) => t.id === teamId || t.key === teamId) ?? teams[0]
    if (!team) throw new LinearError('This Linear workspace has no teams.', 'NO_TEAMS')
    const d = await this.query<{
      team: LinearTeam & { states: Node<LinearState>; issues: Node<RawIssue> & { pageInfo: { hasNextPage: boolean } } }
    }>(BOARD, { teamId: team.id, first: BOARD_PAGE })
    return {
      team: { id: d.team.id, key: d.team.key, name: d.team.name },
      teams,
      states: d.team.states.nodes,
      issues: d.team.issues.nodes.map(toIssue),
      truncated: d.team.issues.pageInfo.hasNextPage,
      fetchedAt: Date.now()
    }
  }

  async issue(id: string): Promise<LinearIssueDetail> {
    const d = await this.query<{ issue: RawDetail }>(ISSUE, { id })
    return toDetail(d.issue)
  }

  async update(id: string, patch: LinearIssuePatch): Promise<void> {
    const input: Record<string, unknown> = {}
    if (patch.stateId) input.stateId = patch.stateId
    if (typeof patch.priority === 'number') input.priority = clampPriority(patch.priority)
    if (typeof patch.title === 'string' && patch.title.trim()) input.title = patch.title.trim()
    if (typeof patch.description === 'string') input.description = patch.description
    if (!Object.keys(input).length) return
    const d = await this.query<{ issueUpdate: { success: boolean } }>(UPDATE, { id, input })
    if (!d.issueUpdate.success) throw new LinearError(`Linear did not update ${id}`)
  }

  async create(c: LinearIssueCreate): Promise<{ id: string; identifier: string }> {
    const title = c.title.trim()
    if (!title) throw new LinearError('An issue needs a title.')
    const input: Record<string, unknown> = { teamId: c.teamId, title }
    if (c.description?.trim()) input.description = c.description.trim()
    if (typeof c.priority === 'number') input.priority = clampPriority(c.priority)
    if (c.stateId) input.stateId = c.stateId
    const d = await this.query<{ issueCreate: { success: boolean; issue: { id: string; identifier: string } } }>(CREATE, { input })
    if (!d.issueCreate.success) throw new LinearError('Linear did not create the issue')
    return d.issueCreate.issue
  }

  async comment(issueId: string, body: string): Promise<void> {
    if (!body.trim()) return
    const d = await this.query<{ commentCreate: { success: boolean } }>(COMMENT, { input: { issueId, body: body.trim() } })
    if (!d.commentCreate.success) throw new LinearError('Linear did not add the comment')
  }
}

const clampPriority = (p: number): number => Math.max(0, Math.min(4, Math.round(p)))

function toIssue(r: RawIssue): LinearIssue {
  return {
    id: r.id,
    identifier: r.identifier,
    title: r.title,
    priority: r.priority,
    priorityLabel: r.priorityLabel,
    estimate: r.estimate,
    dueDate: r.dueDate,
    updatedAt: r.updatedAt,
    stateId: r.state.id,
    assignee: r.assignee,
    labels: r.labels.nodes,
    parent: r.parent?.identifier ?? null,
    project: r.project?.name ?? null
  }
}

interface RawDetail {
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
  assignee: { name: string } | null
  creator: { name: string } | null
  project: { name: string } | null
  labels: Node<{ name: string; color: string }>
  parent: { identifier: string; title: string } | null
  children: Node<{ identifier: string; title: string; state: { name: string } }>
  relations: Node<{ type: string; relatedIssue: { identifier: string; title: string } }>
  inverseRelations: Node<{ type: string; issue: { identifier: string; title: string } }>
  comments: Node<{ id: string; body: string; createdAt: string; user: { name: string } | null }>
}

function toDetail(r: RawDetail): LinearIssueDetail {
  return {
    id: r.id,
    identifier: r.identifier,
    title: r.title,
    description: r.description,
    url: r.url,
    priority: r.priority,
    priorityLabel: r.priorityLabel,
    estimate: r.estimate,
    dueDate: r.dueDate,
    createdAt: r.createdAt,
    state: r.state,
    assignee: r.assignee?.name ?? null,
    creator: r.creator?.name ?? null,
    project: r.project?.name ?? null,
    labels: r.labels.nodes,
    parent: r.parent,
    children: r.children.nodes.map((c) => ({ identifier: c.identifier, title: c.title, state: c.state.name })),
    relations: [
      ...r.relations.nodes.map((x) => ({ type: x.type, identifier: x.relatedIssue.identifier, title: x.relatedIssue.title, inverse: false })),
      ...r.inverseRelations.nodes.map((x) => ({ type: x.type, identifier: x.issue.identifier, title: x.issue.title, inverse: true }))
    ],
    // oldest first, like a conversation
    comments: r.comments.nodes
      .map((c) => ({ id: c.id, body: c.body, createdAt: c.createdAt, user: c.user?.name ?? null }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
}
