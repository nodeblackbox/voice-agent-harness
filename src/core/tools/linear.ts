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
}

const FIND = `query Find($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first, orderBy: updatedAt) {
    nodes { identifier title priority state { name type } assignee { name } team { key } dueDate } } }`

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

const line = (i: FoundIssue): string =>
  [i.identifier, i.title, i.state.name, priorityLabel(i.priority), i.assignee?.name ?? 'unassigned', i.dueDate ? `due ${i.dueDate}` : null].filter(Boolean).join(' | ')

const errorOf = (e: unknown): { error: string } => ({ error: (e as Error)?.message ?? String(e) })

const normId = (id: string): string => {
  const m = /^\s*([a-z]+)[\s_-]*(\d+)\s*$/i.exec(id)
  return m ? `${m[1]!.toUpperCase()}-${m[2]}` : id.trim()
}

export function linearTools(client: LinearClient): ToolSet {
  const teams = async (): Promise<TeamStates[]> => (await client.query<{ teams: { nodes: TeamStates[] } }>(TEAMS)).teams.nodes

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
          const limit = a.limit ?? 10
          const d = await client.query<{ issues: { nodes: FoundIssue[] } }>(FIND, { filter: and.length ? { and } : undefined, first: limit })
          const found = d.issues.nodes
          return found.length ? { count: found.length, issues: found.map(line).join('\n') } : { count: 0, issues: 'No matching issues.' }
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
                    ...i.inverseRelations.nodes.map((r) => `${r.type === 'blocks' ? 'blocked by' : r.type} ${r.issue.identifier} ${r.issue.title}`)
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
        description: z.string().optional().describe('Markdown details, if the user gave any'),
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
    })
  }
}
