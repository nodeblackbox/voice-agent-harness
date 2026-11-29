# Linear: API and MCP research

Researched 2026-11-29 from Linear's own docs, plus one third-party tool catalog (marked). Nothing here was run against a live workspace yet; field names in the sample queries are composed, not copied from the docs, so check them with introspection before relying on them.

## Two ways in

| | GraphQL API | MCP server |
|---|---|---|
| Good for | Our own code: a Kanban board, bulk pulls, webhooks, exact fields | Letting AI clients (Claude Code, Cursor, other chatbots, this app's MCP layer) read and edit Linear |
| Endpoint | `https://api.linear.app/graphql` | `https://mcp.linear.app/mcp` (Streamable HTTP) |
| Auth | Personal API key or OAuth | OAuth 2.1 (interactive), or `Authorization: Bearer <OAuth token or API key>` |
| Control | Everything in the schema | Whatever tools the server exposes |

## GraphQL API

- POST JSON to `https://api.linear.app/graphql`. Introspection is on, so the whole schema can be pulled and explored (Apollo Studio, GraphiQL, or `@graphql-codegen`).
- Personal API key (Settings > Security & access): `Authorization: <KEY>` with **no** `Bearer` prefix.
- OAuth token: `Authorization: Bearer <TOKEN>`.
  - Authorize at `linear.app/oauth/authorize`, exchange at `api.linear.app/oauth/token`.
  - Access tokens last 24 hours, refresh tokens 30 days.
  - Scopes: `read`, `write`, `issues:create`, `comments:create`, `admin`, and more.
  - `actor=app` installs the app as its own user (agents; see below).
- Official TypeScript SDK: `@linear/sdk`, `new LinearClient({ apiKey })`. The docs only show reads (`client.viewer`, `me.assignedIssues()`); for writes use the generated types.

### Reading tasks

```graphql
query Board {
  issues(first: 50, orderBy: updatedAt) {
    nodes {
      id identifier title description priority
      state { id name type }
      assignee { id name }
      labels { nodes { id name } }
      project { id name }
      cycle { id number }
    }
    pageInfo { hasNextPage endCursor }
  }
}
```

- `issue(id: "BLA-123")` takes the short identifier as well as the UUID.
- Other roots: `viewer`, `team(id:) { issues }`, `user(id:) { assignedIssues }`, `workflowStates`.
- Pagination is Relay cursors: `first/after`, `pageInfo { hasNextPage endCursor }`. Default page is 50. Archived items are hidden unless `includeArchived: true`.
- Filtering (official page): `field: { comparator: value }`, ANDed, `or: [...]` for OR. Comparators `eq neq in nin lt lte gt gte contains startsWith eqIgnoreCase`; relative dates use ISO durations (`"P2W"`).

```graphql
issues(filter: { assignee: { email: { eq: "me@example.com" } } })
issues(filter: { state: { type: { eq: "started" } } })
issues(filter: { priority: { lte: 2, neq: 0 } })   # urgent or high, not "no priority"
```

### Moving cards and changing priority (own Kanban)

A Kanban column is a **workflow state**; moving a card is changing `stateId`.

```graphql
query States { workflowStates { nodes { id name type team { id key } } } }

mutation Move {
  issueUpdate(id: "BLA-123", input: { stateId: "<STATE-UUID>", priority: 2 }) {
    success
    issue { identifier state { name } priority }
  }
}
```

- State IDs belong to a team, so look them up per team.
- Priority is an integer: 0 none, 1 urgent, 2 high, 4 low are implied by the official filter examples. 3 = medium is the standard reading but isn't stated on the pages read. Putting `priority` in `issueUpdate` input follows the same pattern as `stateId`; confirm via introspection.
- Linear has no free-form card ordering across columns beyond `sortOrder`; check `IssueUpdateInput` for it if drag-order within a column matters.

### Limits

Standard (Free/Basic) plan, per the official rate-limit page; Business is 2x, Enterprise 5x:

- API key: **2,500 requests/hour** and 3,000,000 complexity points/hour per user (all of a user's keys share it).
- OAuth app: 5,000 requests/hour and 2,000,000 points/hour.
- A single query may not exceed **10,000 complexity points**. Each field is 0.1, each object 1, and a connection multiplies its children by `first`. So ask for fewer fields and smaller pages rather than `first: 250` with deep nesting.
- Every response carries `X-RateLimit-*` and `X-Complexity` headers. Going over gives HTTP 429, error code `RATELIMITED`, and a `Retry-After`.
- Linear says to use webhooks instead of polling.

### Webhooks (live updates for the board)

- Create in Settings > API or with `webhookCreate` (`url`, `teamId` or `allPublicTeams`, `resourceTypes`).
- Resources include Issues, Comments, Labels, Projects, Project updates, Documents, Initiatives, Cycles, Customers, Users.
- Headers: `Linear-Delivery`, `Linear-Event`, `Linear-Signature`, `Linear-Timestamp`. Verify `Linear-Signature` as hex HMAC-SHA256 of the **raw** body with the signing secret, compared with `timingSafeEqual`, and reject timestamps more than 60 s old.
- Respond 200 within 5 seconds. Failures retry at 1 minute, 1 hour and 6 hours, after which the webhook can be disabled.
- It needs a public URL, so for a desktop app that means a tunnel or a small relay. Polling `issues(orderBy: updatedAt)` with a recent `updatedAt` filter is the simple local fallback and fits well inside the 2,500/hour limit at, say, one call a minute.

### Linear Agents

Agents are OAuth apps installed with `actor=app` (admin only). They can be @mentioned (`app:mentionable`) or delegated issues (`app:assignable`; they become `delegate`, not `assignee`), and they get `AgentSessionEvent` webhooks and must post a `thought` within 10 seconds. This is the route if a chatbot should appear in Linear as its own teammate. Reference: `linear/weather-bot` on GitHub. Details on `linear.app/developers/agent-interaction` were not read.

## Linear MCP server

- Endpoints: `https://mcp.linear.app/mcp` (read and write), `https://mcp.linear.app/mcp/readonly` (read tools only), `https://mcp.linear.app/sse` (deprecated fallback).
- Auth: OAuth 2.1 with dynamic client registration. The consent screen lets you pick team scope and read-only. For headless clients, send `Authorization: Bearer <token>` using an OAuth token or a personal API key. A key created with only the Read permission gives a read-only connection.
- OAuth connections need a reconnect if the refresh window (about 25 days) lapses; a 401 `invalid_token` means reconnect.
- Comment creation is limited to 200/minute/issue.

### Connecting

```powershell
claude mcp add --transport http linear-server https://mcp.linear.app/mcp
```

Then run `/mcp` in the session to sign in. For clients without remote-URL support (VS Code, Windsurf, Zed, generic): `npx -y mcp-remote https://mcp.linear.app/mcp`. Several workspaces need a separate `MCP_REMOTE_CONFIG_DIR` each. If auth gets stuck, delete `~/.mcp-auth` and reconnect.

### Tools

Linear does **not** publish a tool list; its docs say the server can find, create and update issues, projects and comments, and clients get the list from the live server. The list below is from Speakeasy's gateway catalog (third-party, undated, 31 tools), cross-checked only against tool names that appear in Linear's changelog (`list_issues`, `list_teams`, `get_team`, `list_cycles`, `list_users`, `list_customer_needs`). Treat it as likely but possibly out of date.

| Area | Tools |
|---|---|
| Issues | `get_issue`, `list_issues`, `save_issue` (create or update) |
| Statuses | `list_issue_statuses`, `get_issue_status` |
| Labels | `list_issue_labels`, `create_issue_label`, `list_project_labels` |
| Comments | `list_comments`, `save_comment`, `delete_comment` |
| Attachments | `get_attachment`, `create_attachment`, `delete_attachment` |
| Projects | `list_projects`, `get_project`, `save_project` |
| Milestones | `list_milestones`, `get_milestone`, `save_milestone` |
| Cycles | `list_cycles` |
| Documents | `list_documents`, `get_document`, `create_document`, `update_document` |
| Teams / users | `list_teams`, `get_team`, `list_users`, `get_user` |
| Misc | `extract_images`, `search_documentation` |

Also exist but not in that list: `list_customer_needs`, and initiative and customer tools that only appear when the workspace uses those features. No issue-relation tools were listed.

**The exact list is one command away once you're signed in:** connect the server, then `/mcp` in Claude Code shows each tool, or call `tools/list` from any MCP client. That is the version to trust.

## What this means for the app

- **Research and chat clients (other chatbots, Claude Code):** use the MCP server. Start with `/mcp/readonly` while exploring, so nothing can be edited by accident.
- **Own Kanban / dashboards:** use GraphQL with a personal key. Pull `workflowStates` once per team to build the columns, `issues` for cards, `issueUpdate` to move or reprioritise.
- **This project's MCP layer:** the project already supports MCP, so adding Linear is a config entry (URL plus a bearer header), not new code. Not tested here.
- **Secrets:** keep the Linear key in `.env` / the app's key store like the OpenRouter key, never in docs or chat.

## Open questions to settle with a live key

1. Exact `IssueUpdateInput` fields (priority, `sortOrder`) and the `issues` field names. One introspection query settles both.
2. Whether `list_issues` over MCP can filter by state and priority, and what `save_issue` accepts.
3. Whether the bearer-token route works with a personal API key in our MCP client.
4. Max `first` page size.

## Sources

Official: [GraphQL](https://linear.app/developers/graphql), [rate limiting](https://linear.app/developers/rate-limiting), [filtering](https://linear.app/developers/filtering), [pagination](https://linear.app/developers/pagination), [webhooks](https://linear.app/developers/webhooks), [OAuth 2.0](https://linear.app/developers/oauth-2-0-authentication), [SDK](https://linear.app/developers/sdk), [agents](https://linear.app/developers/agents), [MCP docs](https://linear.app/docs/mcp), [changelog](https://linear.app/changelog), [GitHub org](https://github.com/linear).
Third-party: [Speakeasy Linear MCP catalog](https://www.speakeasy.com/product/mcp-gateway/catalog/linear) (tool list).

## Board manager bridge (a Claude Code session managing the board)

The Linear key lives only in the app's main process. For a Claude Code session to manage the board anyway, the app runs a small loopback bridge (`src/core/linear/bridge.ts`, started in `main/index.ts`):

- It listens on `127.0.0.1` on a random port and writes `linear-bridge.json` (port, a random per-launch token, pid) into the app's data folder. The token is not the Linear key, and the file is removed when the app quits.
- Every request needs the token. Requests with an `Origin` header or a foreign `Host` are refused, so a web page cannot reach it.
- It runs the same tools the voice agent has (find, get, create, update, comment, description, link, merge, labels and project, archive, board overview, full comments), and not `linear_delete_issue`. Archive keeps its two-call guard.
- `LINEAR_BRIDGE=off` in `.env` turns it off.
- Client: `node scripts/linear.mjs <tool> '<json args>'` (the `linear_` prefix is optional), for example `node scripts/linear.mjs board_overview`. It needs the app to be running.

New tools for managing a whole board: `linear_board_overview` (counts every open issue by column and priority, how many are untouched for 30 days, the urgent and high ones), `linear_merge_issues` (marks the duplicate, copies its description into the issue to keep, comments on both), and a `stale_days` filter on `linear_find_issues`.
