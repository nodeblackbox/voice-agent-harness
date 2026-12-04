// Linear voice tools: find, read, create, update and comment on issues. Results are short text
// (one line per issue), not Linear's MCP JSON, so a whole list costs a few hundred tokens.
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { LinearClient } from '../linear/client'
import { priorityLabel } from '@shared/linear'

const PRIORITY = { urgent: 1, high: 2, medium: 3, low: 4, none: 0 } as const
type PriorityName = keyof typeof PRIORITY
const priorityEnum = z.enum(['urgent', 'high', 'medium', 'low', 'none'])

const ISSUE_ID = 'Issue identifier like EVI-12 (team key, dash, number). Speech recognition may give "evie twelve" or "EVI 12": pass EVI-12.'

interface TeamStates {
  id: string
  key: string
  name: string
  states: { nodes: Array<{ id: string; name: string; type: string; position: number }> }
}

interface FoundIssue {
  identifier: string
  title: string
  priority: number
  state: { name: string; type: string }
  assignee: { name: string } | null
  team: { key: string }
  dueDate: string | null
  updatedAt?: string
}

const FIND = `query Find($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { identifier title priority state { name type } assignee { name } team { key } dueDate updatedAt } } }`

/** The whole open board in one query (cheap fields only), for counts: Linear caps a page at 250. */
const OVERVIEW = `query Overview($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { identifier title priority updatedAt state { name } assignee { name } team { key } }
    pageInfo { hasNextPage } } }`
const OVERVIEW_PAGE = 250
const STALE_DAYS = 30

const MERGE_SIDE = `query($id: String!) { issue(id: $id) { id identifier title description comments(first: 1) { nodes { id } } } }`

const TEAMS = `query { teams(first: 20) { nodes { id key name states { nodes { id name type position } } } } }`

const ISSUE_TEAM = `query($id: String!) { issue(id: $id) { id identifier title team { id key name states { nodes { id name type position } } } } }`

const DETAIL = `query($id: String!) { issue(id: $id) {
  identifier title description url priority dueDate estimate
  state { name } assignee { name } project { name } labels(first: 8) { nodes { name } }
  parent { identifier title } children(first: 15) { nodes { identifier title state { name } } }
  relations(first: 10) { nodes { type relatedIssue { identifier title } } }
  inverseRelations(first: 10) { nodes { type issue { identifier title } } }
  comments(first: 5, orderBy: createdAt) { nodes { body createdAt user { name } } } } }`

/** Words people say for a column, mapped to Linear's fixed state types. */
const STATE_WORDS: Array<[RegExp, string]> = [
  [/^(done|complete[d]?|finish(ed)?|closed?|shipped)$/, 'completed'],
  [/^(in ?progress|doing|started|working( on it)?|active|wip)$/, 'started'],
  [/^(to ?do|todo|next|planned|ready|unstarted)$/, 'unstarted'],
  [/^(backlog|later|someday|icebox)$/, 'backlog'],
  [/^(cancell?ed|cancel|won'?t do|dropped)$/, 'canceled'],
  [/^triage$/, 'triage']
]

/** A state of the team by its name ("In Review") or by what people call it ("done"). */
export function resolveState(states: TeamStates['states']['nodes'], said: string): { id: string; name: string } | null {
  const want = said.trim().toLowerCase()
  const byName = states.find((s) => s.name.toLowerCase() === want)
  if (byName) return byName
  const type = STATE_WORDS.find(([re]) => re.test(want))?.[1] ?? (states.some((s) => s.type === want) ? want : null)
  if (!type) return null
  const of = states.filter((s) => s.type === type).sort((a, b) => a.position - b.position)
  return of[0] ?? null
}

const line = (i: FoundIssue, withUpdated = false): string =>
  [i.identifier, i.title, i.state.name, priorityLabel(i.priority), i.assignee?.name ?? 'unassigned', i.dueDate ? `due ${i.dueDate}` : null, withUpdated && i.updatedAt ? `updated ${i.updatedAt.slice(0, 10)}` : null].filter(Boolean).join(' | ')

const errorOf = (e: unknown): { error: string } => ({ error: (e as Error)?.message ?? String(e) })

const normId = (id: string): string => {
  const m = /^\s*([a-z]+)[\s_-]*(\d+)\s*$/i.exec(id)
  return m ? `${m[1]!.toUpperCase()}-${m[2]}` : id.trim()
}

/** How long a "shall I archive it?" stays open for the user's yes. */
export const LINEAR_CONFIRM_WINDOW_MS = 120_000

const ISSUE_LABELS = `query($id: String!) { issue(id: $id) { id identifier team { id key
  labels(first: 100) { nodes { id name } } } } }`
const WORKSPACE_LABELS = `query { issueLabels(first: 100, filter: { team: { null: true } }) { nodes { id name } } }`
const PROJECTS = `query($name: String!) { projects(first: 5, filter: { name: { eqIgnoreCase: $name } }) { nodes { id name } } }`
const ALL_PROJECTS = `query { projects(first: 25) { nodes { id name } } }`
const ISSUE_MIN = `query($id: String!) { issue(id: $id) { id identifier title description } }`
const COMMENTS = `query($id: String!, $after: String) { issue(id: $id) { identifier
  comments(first: 50, after: $after) { nodes { body createdAt user { name } parent { id } } pageInfo { hasNextPage endCursor } } } }`
const LINK = `mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`
const ARCHIVE = `mutation($id: String!) { issueArchive(id: $id) { success } }`
const DELETE = `mutation($id: String!) { issueDelete(id: $id) { success } }`

const names = (xs: Array<{ name: string }>): string => xs.map((x) => x.name).join(', ')

export function linearTools(client: LinearClient, pending: Map<string, number> = new Map(), now: () => number = Date.now): ToolSet {
  const teams = async (): Promise<TeamStates[]> => (await client.query<{ teams: { nodes: TeamStates[] } }>(TEAMS)).teams.nodes

  /**
   * Two-call guard for destructive actions. The first call (confirmed false) only asks; the same action confirmed within
   * two minutes goes ahead. The tools are rebuilt every turn and the yes arrives in a later one, so `pending` is owned
   * by the agent. Returns null when the action may run, else the result to hand back instead.
   */
  const guard = (action: 'archive' | 'delete', issue: { id: string; identifier: string; title: string }, confirmed: boolean): Record<string, unknown> | null => {
    const key = `${action}:${issue.id}`
    const asked = pending.get(key)
    const fresh = asked !== undefined && now() - asked <= LINEAR_CONFIRM_WINDOW_MS
    if (confirmed && fresh) {
      pending.delete(key)
      return null
    }
    pending.set(key, now())
    const what = `${issue.identifier} "${issue.title}"`
    return confirmed
      ? { status: `not_${action}d`, issue: issue.identifier, note: `NOT ${action}d: the first call (without confirmed) had not been made. Tell the user plainly it is not ${action}d yet, ask once more, and only after their yes call again with confirmed true.` }
      : { status: 'needs_confirmation', issue: issue.identifier, title: issue.title, note: `Nothing ${action}d yet. Ask the user whether to ${action} ${what}${action === 'delete' ? ' (it goes to Linear\'s trash for 30 days)' : ' (it can be restored)'}. Call again with confirmed true only after a clear yes.` }
  }

  return {
    linear_find_issues: tool({
      description:
        'Find issues in Linear (the task tracker). Returns one line per issue: id | title | status | priority | assignee | due. By default leaves out done and canceled issues. Use for "what is on my plate", "what is urgent", "any issues about X".',
      inputSchema: z.object({
        text: z.string().optional().describe('Words that appear in the title'),
        status: z.string().optional().describe('A column name ("In Review") or "todo", "in progress", "done", "backlog", "canceled"'),
        priority: z.array(priorityEnum).optional().describe('Only these priorities, e.g. ["urgent","high"]'),
        mine: z.boolean().optional().describe('Only issues assigned to the user'),
        team: z.string().optional().describe('Team key, e.g. EVI'),
        include_closed: z.boolean().optional().describe('Also include done and canceled issues'),
        stale_days: z.number().int().min(1).max(3650).optional().describe('Only issues nobody has touched for this many days (for cleaning up); each line then says when it was last updated'),
        limit: z.number().int().min(1).max(25).optional().describe('Default 10')
      }),
      execute: async (a) => {
        try {
          const and: Array<Record<string, unknown>> = []
          if (a.text?.trim()) and.push({ title: { containsIgnoreCase: a.text.trim() } })
          if (a.priority?.length) and.push({ priority: { in: a.priority.map((p) => PRIORITY[p as PriorityName]) } })
          if (a.mine) and.push({ assignee: { isMe: { eq: true } } })
          if (a.team?.trim()) and.push({ team: { key: { eqIgnoreCase: a.team.trim() } } })
          if (a.status?.trim()) {
            const want = a.status.trim().toLowerCase()
            const type = STATE_WORDS.find(([re]) => re.test(want))?.[1]
            and.push(type ? { state: { type: { eq: type } } } : { state: { name: { eqIgnoreCase: a.status.trim() } } })
          } else if (!a.include_closed) {
            and.push({ state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } })
          }
          if (a.stale_days) and.push({ updatedAt: { lt: new Date(now() - a.stale_days * 86_400_000).toISOString() } })
          const limit = a.limit ?? 10
          const d = await client.query<{ issues: { nodes: FoundIssue[] } }>(FIND, { filter: and.length ? { and } : undefined, first: limit })
          const found = d.issues.nodes
          return found.length ? { count: found.length, issues: found.map((i) => line(i, !!a.stale_days)).join('\n') } : { count: 0, issues: 'No matching issues.' }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_get_issue: tool({
      description: 'Read one Linear issue: description, status, priority, sub-issues, links and the latest comments.',
      inputSchema: z.object({ id: z.string().describe(ISSUE_ID) }),
      execute: async ({ id }) => {
        try {
          type D = {
            issue: {
              identifier: string
              title: string
              description: string | null
              url: string
              priority: number
              dueDate: string | null
              estimate: number | null
              state: { name: string }
              assignee: { name: string } | null
              project: { name: string } | null
              labels: { nodes: Array<{ name: string }> }
              parent: { identifier: string; title: string } | null
              children: { nodes: Array<{ identifier: string; title: string; state: { name: string } }> }
              relations: { nodes: Array<{ type: string; relatedIssue: { identifier: string; title: string } }> }
              inverseRelations: { nodes: Array<{ type: string; issue: { identifier: string; title: string } }> }
              comments: { nodes: Array<{ body: string; createdAt: string; user: { name: string } | null }> }
            }
          }
          const i = (await client.query<D>(DETAIL, { id: normId(id) })).issue
          const desc = (i.description ?? '').trim()
          return {
            issue: `${i.identifier} | ${i.title}`,
            status: i.state.name,
            priority: priorityLabel(i.priority),
            assignee: i.assignee?.name ?? 'unassigned',
            ...(i.project ? { project: i.project.name } : {}),
            ...(i.dueDate ? { due: i.dueDate } : {}),
            ...(i.estimate != null ? { estimate: i.estimate } : {}),
            ...(i.labels.nodes.length ? { labels: i.labels.nodes.map((l) => l.name).join(', ') } : {}),
            description: desc ? (desc.length > 1200 ? `${desc.slice(0, 1200)}…` : desc) : 'none',
            ...(i.parent ? { parent: `${i.parent.identifier} ${i.parent.title}` } : {}),
            ...(i.children.nodes.length ? { sub_issues: i.children.nodes.map((c) => `${c.identifier} ${c.title} (${c.state.name})`).join('\n') } : {}),
            ...(i.relations.nodes.length || i.inverseRelations.nodes.length
              ? {
                  links: [
                    ...i.relations.nodes.map((r) => `${r.type} ${r.relatedIssue.identifier} ${r.relatedIssue.title}`),
                    ...i.inverseRelations.nodes.map((r) => `${r.type === 'blocks' ? 'blocked by' : r.type === 'duplicate' ? 'has duplicate' : r.type} ${r.issue.identifier} ${r.issue.title}`)
                  ].join('\n')
                }
              : {}),
            ...(i.comments.nodes.length ? { latest_comments: i.comments.nodes.map((c) => `${c.user?.name ?? 'someone'}: ${c.body.slice(0, 300)}`).join('\n') } : {}),
            url: i.url
          }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_create_issue: tool({
      description: 'Create a Linear issue. Only when the user asks to add or log a task. Say the new id back.',
      inputSchema: z.object({
        title: z.string().min(1).describe('Short title, written like a task'),
        description: z.string().optional().describe("Markdown details. Always write it: what the user wants in their own words (keep their key phrases), why, which project or folder it concerns, and what finished looks like. A title alone is too thin to act on later."),
        priority: priorityEnum.optional(),
        status: z.string().optional().describe('Column to put it in; default is the team\'s first "todo" column'),
        team: z.string().optional().describe('Team key; default is the first team')
      }),
      execute: async (a) => {
        try {
          const all = await teams()
          const team = (a.team ? all.find((t) => t.key.toLowerCase() === a.team!.trim().toLowerCase() || t.name.toLowerCase() === a.team!.trim().toLowerCase()) : undefined) ?? all[0]
          if (!team) return { error: 'This Linear workspace has no teams.' }
          const state = a.status ? resolveState(team.states.nodes, a.status) : resolveState(team.states.nodes, 'todo')
          if (a.status && !state) return { error: `No "${a.status}" column in ${team.key}. Columns: ${team.states.nodes.map((s) => s.name).join(', ')}` }
          const made = await client.create({
            teamId: team.id,
            title: a.title,
            description: a.description,
            priority: a.priority ? PRIORITY[a.priority] : undefined,
            stateId: state?.id
          })
          return { status: 'created', issue: made.identifier, column: state?.name ?? 'default', team: team.key }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_update_issue: tool({
      description: 'Change a Linear issue: move it to another column, change its priority, or rename it. Confirm what changed in a few words.',
      inputSchema: z.object({
        id: z.string().describe(ISSUE_ID),
        status: z.string().optional().describe('Column name ("In Review") or "todo", "in progress", "done", "backlog", "canceled"'),
        priority: priorityEnum.optional(),
        title: z.string().optional().describe('New title')
      }),
      execute: async (a) => {
        try {
          if (!a.status && !a.priority && !a.title) return { error: 'Nothing to change: give a status, priority or title.' }
          const issue = (await client.query<{ issue: { id: string; identifier: string; title: string; team: TeamStates } }>(ISSUE_TEAM, { id: normId(a.id) })).issue
          let stateName: string | undefined
          let stateId: string | undefined
          if (a.status) {
            const st = resolveState(issue.team.states.nodes, a.status)
            if (!st) return { error: `No "${a.status}" column in ${issue.team.key}. Columns: ${issue.team.states.nodes.map((s) => s.name).join(', ')}` }
            stateId = st.id
            stateName = st.name
          }
          await client.update(issue.id, { stateId, priority: a.priority ? PRIORITY[a.priority] : undefined, title: a.title })
          return {
            status: 'updated',
            issue: issue.identifier,
            ...(stateName ? { column: stateName } : {}),
            ...(a.priority ? { priority: priorityLabel(PRIORITY[a.priority]) } : {}),
            ...(a.title ? { title: a.title } : {})
          }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_comment: tool({
      description: 'Add a comment to a Linear issue, in the user\'s words.',
      inputSchema: z.object({ id: z.string().describe(ISSUE_ID), body: z.string().min(1).describe('The comment, markdown') }),
      execute: async ({ id, body }) => {
        try {
          const issue = (await client.query<{ issue: { id: string; identifier: string } }>(`query($id: String!) { issue(id: $id) { id identifier } }`, { id: normId(id) })).issue
          await client.comment(issue.id, body)
          return { status: 'commented', issue: issue.identifier }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_set_description: tool({
      description: 'Change the description of a Linear issue: replace it, or add text to the end of it. Only when asked. Confirm in a few words.',
      inputSchema: z.object({
        id: z.string().describe(ISSUE_ID),
        description: z.string().describe('The text, markdown'),
        append: z.boolean().optional().describe('true adds it after the existing description instead of replacing it')
      }),
      execute: async ({ id, description, append }) => {
        try {
          const i = (await client.query<{ issue: { id: string; identifier: string; description: string | null } }>(ISSUE_MIN, { id: normId(id) })).issue
          const old = (i.description ?? '').trim()
          const next = append && old ? `${old}\n\n${description.trim()}` : description.trim()
          await client.update(i.id, { description: next })
          return { status: append ? 'description extended' : next ? 'description replaced' : 'description cleared', issue: i.identifier }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_link_issues: tool({
      description:
        'Link one Linear issue to another as a duplicate ("EVI-5 is a duplicate of EVI-2": id EVI-5, other EVI-2, relation duplicate) or as related. Linear itself moves a duplicate to its Duplicate (closed) status; say so. Related links move nothing.',
      inputSchema: z.object({
        id: z.string().describe(`The issue being linked. ${ISSUE_ID}`),
        other: z.string().describe('The issue it is a duplicate of, or related to. Same id format.'),
        relation: z.enum(['duplicate', 'related'])
      }),
      execute: async ({ id, other, relation }) => {
        try {
          const a = normId(id)
          const b = normId(other)
          if (a.toLowerCase() === b.toLowerCase()) return { error: 'An issue cannot be linked to itself.' }
          const [from, to] = await Promise.all([
            client.query<{ issue: { id: string; identifier: string } }>(`query($id: String!) { issue(id: $id) { id identifier } }`, { id: a }),
            client.query<{ issue: { id: string; identifier: string } }>(`query($id: String!) { issue(id: $id) { id identifier } }`, { id: b })
          ])
          const d = await client.query<{ issueRelationCreate: { success: boolean } }>(LINK, { input: { issueId: from.issue.id, relatedIssueId: to.issue.id, type: relation } })
          if (!d.issueRelationCreate.success) return { error: `Linear did not link ${from.issue.identifier} and ${to.issue.identifier}.` }
          return {
            status: 'linked',
            issue: from.issue.identifier,
            relation: relation === 'duplicate' ? `duplicate of ${to.issue.identifier}` : `related to ${to.issue.identifier}`,
            ...(relation === 'duplicate' ? { note: `Linear also moved ${from.issue.identifier} to its Duplicate status.` } : {})
          }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_set_labels_project: tool({
      description:
        'Set the labels and/or the project of a Linear issue. "labels" replaces the whole label set (empty list clears it); add_labels and remove_labels change only those. Labels must already exist; none are invented. project is a project name, or "none" to take it out of its project.',
      inputSchema: z.object({
        id: z.string().describe(ISSUE_ID),
        labels: z.array(z.string()).optional().describe('The complete label set'),
        add_labels: z.array(z.string()).optional(),
        remove_labels: z.array(z.string()).optional(),
        project: z.string().optional().describe('Project name, or "none"')
      }),
      execute: async (a) => {
        try {
          if (!a.labels && !a.add_labels?.length && !a.remove_labels?.length && !a.project) return { error: 'Nothing to change: give labels, add_labels, remove_labels or a project.' }
          const i = (await client.query<{ issue: { id: string; identifier: string; team: { labels: { nodes: Array<{ id: string; name: string }> } } } }>(ISSUE_LABELS, { id: normId(a.id) })).issue
          const input: Record<string, unknown> = {}
          const said: string[] = []
          if (a.labels || a.add_labels?.length || a.remove_labels?.length) {
            const workspace = (await client.query<{ issueLabels: { nodes: Array<{ id: string; name: string }> } }>(WORKSPACE_LABELS)).issueLabels.nodes
            const known = [...i.team.labels.nodes, ...workspace.filter((w) => !i.team.labels.nodes.some((t) => t.id === w.id))]
            const pick = (wanted: string[]): { ids: string[]; names: string[]; missing: string[] } => {
              const out = { ids: [] as string[], names: [] as string[], missing: [] as string[] }
              for (const w of wanted) {
                const hit = known.find((k) => k.name.toLowerCase() === w.trim().toLowerCase())
                if (hit) {
                  out.ids.push(hit.id)
                  out.names.push(hit.name)
                } else out.missing.push(w)
              }
              return out
            }
            const set = pick(a.labels ?? [])
            const add = pick(a.add_labels ?? [])
            const rem = pick(a.remove_labels ?? [])
            const missing = [...set.missing, ...add.missing, ...rem.missing]
            if (missing.length) return { error: `No label named ${missing.map((m) => `"${m}"`).join(', ')}. Labels here: ${names(known) || 'none'}. Nothing changed.` }
            if (a.labels) {
              input.labelIds = set.ids
              said.push(set.names.length ? `labels ${set.names.join(', ')}` : 'labels cleared')
            }
            if (add.ids.length) {
              input.addedLabelIds = add.ids
              said.push(`added ${add.names.join(', ')}`)
            }
            if (rem.ids.length) {
              input.removedLabelIds = rem.ids
              said.push(`removed ${rem.names.join(', ')}`)
            }
          }
          if (a.project) {
            if (/^(none|no project|nothing|clear)$/i.test(a.project.trim())) {
              input.projectId = null
              said.push('no project')
            } else {
              const found = (await client.query<{ projects: { nodes: Array<{ id: string; name: string }> } }>(PROJECTS, { name: a.project.trim() })).projects.nodes[0]
              if (!found) {
                const all = (await client.query<{ projects: { nodes: Array<{ id: string; name: string }> } }>(ALL_PROJECTS)).projects.nodes
                return { error: `No project named "${a.project}". Projects: ${names(all) || 'none'}. Nothing changed.` }
              }
              input.projectId = found.id
              said.push(`project ${found.name}`)
            }
          }
          const d = await client.query<{ issueUpdate: { success: boolean } }>(`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: i.id, input })
          if (!d.issueUpdate.success) return { error: `Linear did not update ${i.identifier}.` }
          return { status: 'updated', issue: i.identifier, changed: said.join('; ') }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_archive_issue: tool({
      description:
        'Archive a Linear issue (hides it from the board; it can be restored). Two calls: first WITHOUT confirmed as soon as the user asks: it archives nothing and returns what would be archived. Then ask the user. Only after a clear yes, call again with confirmed true. Never archive without asking.',
      inputSchema: z.object({ id: z.string().describe(ISSUE_ID), confirmed: z.boolean().default(false) }),
      execute: async ({ id, confirmed }) => {
        try {
          const i = (await client.query<{ issue: { id: string; identifier: string; title: string } }>(ISSUE_MIN, { id: normId(id) })).issue
          const held = guard('archive', i, confirmed)
          if (held) return held
          const d = await client.query<{ issueArchive: { success: boolean } }>(ARCHIVE, { id: i.id })
          if (!d.issueArchive.success) return { error: `Linear did not archive ${i.identifier}.` }
          return { status: 'archived', issue: i.identifier }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_delete_issue: tool({
      description:
        'Delete a Linear issue (it goes to Linear\'s trash for 30 days). Two calls: first WITHOUT confirmed as soon as the user asks: it deletes nothing and returns what would be deleted. Then ask the user. Only after a clear yes, call again with confirmed true. Never delete without asking. Offer linear_archive_issue when they may want it back.',
      inputSchema: z.object({ id: z.string().describe(ISSUE_ID), confirmed: z.boolean().default(false) }),
      execute: async ({ id, confirmed }) => {
        try {
          const i = (await client.query<{ issue: { id: string; identifier: string; title: string } }>(ISSUE_MIN, { id: normId(id) })).issue
          const held = guard('delete', i, confirmed)
          if (held) return held
          const d = await client.query<{ issueDelete: { success: boolean } }>(DELETE, { id: i.id })
          if (!d.issueDelete.success) return { error: `Linear did not delete ${i.identifier}.` }
          return { status: 'deleted', issue: i.identifier, note: 'In the trash for 30 days.' }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_board_overview: tool({
      description:
        'The whole open board at a glance: how many open issues there are, how many per column and per priority, how many nobody touched for 30 days, and the urgent and high ones. Use first when asked about the state of the board or how many issues are open; linear_find_issues only returns up to 25.',
      inputSchema: z.object({ team: z.string().optional().describe('Team key, e.g. EVI; default all teams') }),
      execute: async ({ team }) => {
        try {
          const and: Array<Record<string, unknown>> = [{ state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } }]
          if (team?.trim()) and.push({ team: { key: { eqIgnoreCase: team.trim() } } })
          const d = await client.query<{ issues: { nodes: Array<FoundIssue & { updatedAt: string }>; pageInfo: { hasNextPage: boolean } } }>(OVERVIEW, { filter: { and }, first: OVERVIEW_PAGE })
          const all = d.issues.nodes
          const tally = (key: (i: FoundIssue) => string): string => {
            const m = new Map<string, number>()
            for (const i of all) m.set(key(i), (m.get(key(i)) ?? 0) + 1)
            return [...m.entries()].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(', ')
          }
          const cutoff = new Date(now() - STALE_DAYS * 86_400_000).toISOString()
          const top = all
            .filter((i) => i.priority === 1 || i.priority === 2)
            .sort((x, y) => x.priority - y.priority || (y.updatedAt ?? '').localeCompare(x.updatedAt ?? ''))
          return {
            open: d.issues.pageInfo.hasNextPage ? `${all.length}+ (more than one page)` : all.length,
            by_column: tally((i) => i.state.name) || 'none',
            by_priority: tally((i) => priorityLabel(i.priority)) || 'none',
            not_touched_30_days: all.filter((i) => (i.updatedAt ?? '') < cutoff).length,
            urgent_and_high: top.length ? top.slice(0, 10).map((i) => line(i, true)).join('\n') : 'None.'
          }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_merge_issues: tool({
      description:
        'Merge a duplicate Linear issue into the one to keep: marks the duplicate as a duplicate of it (Linear closes it as Duplicate), copies the duplicate\'s description to the end of the kept issue\'s description, and comments on both. Nothing is deleted and the duplicate stays readable. Only after the user agreed which one to keep. For a plain duplicate with nothing worth copying, linear_link_issues is enough.',
      inputSchema: z.object({
        id: z.string().describe(`The duplicate, the one that goes away. ${ISSUE_ID}`),
        into: z.string().describe('The issue to keep. Same id format.')
      }),
      execute: async ({ id, into }) => {
        try {
          const a = normId(id)
          const b = normId(into)
          if (a.toLowerCase() === b.toLowerCase()) return { error: 'An issue cannot be merged into itself.' }
          type Side = { issue: { id: string; identifier: string; title: string; description: string | null; comments: { nodes: Array<{ id: string }> } } }
          const [dup, keep] = await Promise.all([client.query<Side>(MERGE_SIDE, { id: a }), client.query<Side>(MERGE_SIDE, { id: b })])
          const from = dup.issue
          const to = keep.issue
          // the link first: if Linear refuses it, nothing else has changed
          const link = await client.query<{ issueRelationCreate: { success: boolean } }>(LINK, { input: { issueId: from.id, relatedIssueId: to.id, type: 'duplicate' } })
          if (!link.issueRelationCreate.success) return { error: `Linear did not link ${from.identifier} to ${to.identifier}. Nothing merged.` }
          const text = (from.description ?? '').trim()
          const kept = (to.description ?? '').trim()
          let copied = false
          if (text && !kept.includes(text)) {
            await client.update(to.id, { description: `${kept ? `${kept}\n\n---\n` : ''}Merged from ${from.identifier} "${from.title}":\n\n${text}` })
            copied = true
          }
          await client.comment(to.id, `Merged ${from.identifier} "${from.title}" into this issue as a duplicate.${copied ? ' Its description is copied at the end of this one.' : ''}`)
          await client.comment(from.id, `Duplicate of ${to.identifier}: merged there.`)
          return {
            status: 'merged',
            issue: from.identifier,
            into: to.identifier,
            description_copied: copied,
            note: `Linear moved ${from.identifier} to its Duplicate status${from.comments.nodes.length ? `; its comments stay on ${from.identifier}` : ''}.`
          }
        } catch (e) {
          return errorOf(e)
        }
      }
    }),

    linear_get_comments: tool({
      description: 'Read the whole comment history of a Linear issue, oldest first: who said what and when. Use when the user asks what was said or decided on an issue; linear_get_issue only has the latest few.',
      inputSchema: z.object({ id: z.string().describe(ISSUE_ID) }),
      execute: async ({ id }) => {
        try {
          type Page = { issue: { identifier: string; comments: { nodes: Array<{ body: string; createdAt: string; user: { name: string } | null; parent: { id: string } | null }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } }
          const all: Page['issue']['comments']['nodes'] = []
          let after: string | null = null
          let ident = normId(id)
          for (let page = 0; page < 6; page++) {
            const p: Page = await client.query<Page>(COMMENTS, { id: normId(id), after })
            ident = p.issue.identifier
            all.push(...p.issue.comments.nodes)
            if (!p.issue.comments.pageInfo.hasNextPage) break
            after = p.issue.comments.pageInfo.endCursor
          }
          if (!all.length) return { issue: ident, count: 0, comments: 'No comments.' }
          all.sort((x, y) => x.createdAt.localeCompare(y.createdAt))
          const text = all.map((c) => `${c.createdAt.slice(0, 10)} ${c.user?.name ?? 'someone'}${c.parent ? ' (reply)' : ''}: ${c.body.trim()}`).join('\n')
          return { issue: ident, count: all.length, comments: text.length > 8000 ? `${text.slice(0, 8000)}…` : text }
        } catch (e) {
          return errorOf(e)
        }
      }
    })
  }
}
