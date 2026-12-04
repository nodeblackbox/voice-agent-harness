/** Claude Code session types shared by core (manager/tools), main (service/IPC) and the renderer. */

/**
 * How much a session may do on its own:
 *  - plan: it looks around and writes a plan; nothing changes until the user approves the plan
 *  - ask: every shell command asks first
 *  - auto: no questions for work inside its folder; stepping outside it, deleting or pushing asks
 *  - bypass: no questions at all (a delete reaching outside its folder still asks; machine-level commands never run)
 */
export type CcMode = 'plan' | 'ask' | 'auto' | 'bypass'
export const CC_MODES: CcMode[] = ['plan', 'ask', 'auto', 'bypass']

/** How hard a session thinks before acting (Claude Code's effort level). Models without effort support ignore it. */
export type CcEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const CC_EFFORTS: CcEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const DEFAULT_CC_EFFORT: CcEffort = 'medium'

/** Models offered in pickers. Any other alias or full model id still works where a model is typed. */
export const CC_MODELS: Array<{ id: string; label: string; blurb: string }> = [
  { id: 'fable', label: 'Fable', blurb: 'Most capable: the hardest builds, design and diagnosis. Slowest, and uses plan limits fastest.' },
  { id: 'opus', label: 'Opus', blurb: 'Strong all-rounder: real builds, design, tricky bugs.' },
  { id: 'sonnet', label: 'Sonnet', blurb: 'Fast and capable: everyday edits and small jobs.' },
  { id: 'haiku', label: 'Haiku', blurb: 'Cheapest and quickest: simple helpers and look-ups.' }
]
/** Short display name for a model alias or id ("claude-opus-5-5" -> "Opus 5.5"). */
export function modelLabel(model: string | undefined): string {
  const m = (model ?? '').trim()
  if (!m) return 'Default'
  const known = CC_MODELS.find((x) => x.id === m.toLowerCase())
  if (known) return known.label
  const id = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(m)
  if (id) return `${id[1]![0]!.toUpperCase()}${id[1]!.slice(1)} ${id[2]}${id[3] && id[3].length < 3 ? `.${id[3]}` : ''}`
  return m
}

export type CcStatus = 'idle' | 'running' | 'needs_input' | 'needs_permission' | 'error' | 'stopped'

export interface CcQuestion {
  question: string
  header: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

/** Something the session is blocked on, waiting for the user's voice (or typed) answer. */
export type CcPending =
  | { id: string; kind: 'question'; toolName: 'AskUserQuestion'; questions: CcQuestion[]; summary: string }
  | { id: string; kind: 'permission'; toolName: string; summary: string; /** why the fence asked (outside its folder, deletes files…) */ reason?: string }
  /** Plan mode finished planning: the user approves (and picks the mode to build in) or sends it back with feedback. */
  | { id: string; kind: 'plan'; toolName: 'ExitPlanMode'; plan: string; summary: string }

export interface CcEvent {
  t: number
  kind: 'user' | 'text' | 'tool' | 'tool_result' | 'denied' | 'result' | 'error' | 'status' | 'interrupt'
  text: string
  /** tool / tool_result: the SDK tool_use id that pairs a call with its output. */
  toolId?: string
  /** tool: the tool name and its input (long strings clipped), for rich rendering. */
  tool?: string
  input?: Record<string, unknown>
  /** tool_result: the tool reported a failure. */
  isError?: boolean
  /** result: how the turn went. */
  durationMs?: number
  costUsd?: number
  turns?: number
  /** result: tokens the run read (cached ones included) and wrote. */
  tokensIn?: number
  tokensOut?: number
}

/** A saved Claude Code session elsewhere on this machine (CLI, IDE, other apps). */
export interface CcExternal {
  sessionId: string
  title: string
  cwd: string
  branch?: string
  lastModified: number
  createdAt?: number
  size?: number
}

/** One entry of a session's workspace listing; `path` is relative with forward slashes. */
export interface CcFile {
  path: string
  dir: boolean
  size: number
  mtime: number
  /** A folder that is not listed (node_modules, .git, …) or the listing hit its cap. */
  skipped?: boolean
}

/** A save from the in-app editor. `conflict`: the file changed on disk since it was read (nothing was written). */
export type CcFileSaved = { ok: true; mtime: number; size: number } | { ok: false; error: string; conflict?: boolean }

export type CcFileContent =
  /** `mtime`: the file's change time when read, sent back with a save so an edit made meanwhile is never overwritten unseen. */
  | { kind: 'text'; text: string; size: number; truncated: boolean; mtime: number }
  | { kind: 'binary'; size: number }

/** Serializable snapshot, safe to send over IPC. */
/** 'subscription' = the user's Claude login (plan usage); 'api-key' = billed per token to an API key. */
export type CcBilling = 'subscription' | 'api-key' | 'other'

/** Who Claude Code sessions run as, asked of the CLI itself. */
export interface CcAccount {
  billing: CcBilling | 'unknown'
  email?: string
  organization?: string
  /** e.g. "Claude Max" */
  plan?: string
  /** Where an API key came from, when one is in use (e.g. "ANTHROPIC_API_KEY", "apiKeyHelper"). */
  keySource?: string
  /** e.g. "bedrock", when not Anthropic directly */
  provider?: string
  error?: string
}

export interface CcSession {
  id: string
  name: string
  workspace: string
  status: CcStatus
  /** Its permission mode (older saved sessions have none: the default mode applies). */
  mode?: CcMode
  /** SDK session id, used to resume after a restart or disconnect. */
  sdkSessionId?: string
  /** Attached from a saved Claude Code session: works in that real project folder, not a sandbox. */
  external?: boolean
  /** The next run forks the conversation (attached sessions leave the original transcript untouched). */
  forkOnResume?: boolean
  /** The Claude Code model this session runs on (an alias such as "haiku", or a model id). Empty: the global setting. */
  model?: string
  /** How hard it thinks. Empty: the global setting. */
  effort?: CcEffort
  /** More folders it works in as its own, besides `workspace` (edits free, deletes ask). */
  folders?: string[]
  /** The model and effort its live run actually uses right now (after the global and Plan-mode settings). */
  running?: { model: string; effort: CcEffort }
  /** Name of its standing brief file inside its folder. Read on every run and appended to the system prompt. */
  brief?: string
  /** Compact its conversation by itself once the context passes AUTO_COMPACT_PERCENT / AUTO_COMPACT_MAX_TOKENS. */
  autoCompact?: boolean
  /** What the last run billed, from the CLI's own report: the user's Claude login, or an API key. */
  billing?: CcBilling
  pending?: CcPending
  queued: string[]
  lastSummary: string
  /** What the runs so far would cost at API prices (on a subscription this is plan usage, not a bill). */
  costUsd: number
  /** Tokens read (cached ones included) and written across the session's runs. */
  tokensIn?: number
  tokensOut?: number
  /** How full its context window is, from the last turn (the CLI's own count when it gives one). */
  context?: CcContext
  /** How many times its conversation was compacted (by the CLI near the limit, or when asked). */
  compactions?: number
  turns: number
  createdAt: number
  updatedAt: number
}

/** A session's context window: tokens in use of the most it can hold. */
export interface CcContext {
  tokens: number
  max: number
  /** 0 to 100, rounded */
  percent: number
  at: number
}

export type CcManagerEvent =
  | { type: 'session'; session: CcSession }
  | { type: 'event'; id: string; event: CcEvent }
  | { type: 'needs-input'; id: string; name: string; pending: CcPending }
  | { type: 'finished'; id: string; name: string; summary: string }
  | { type: 'removed'; id: string }
  | { type: 'started'; id: string; name: string; task: string }
  /** The context passed another tenth of the window on its way up (`previous` is the percent before). */
  | { type: 'context'; id: string; name: string; percent: number; previous: number; tokens: number; max: number }
  | { type: 'compacted'; id: string; name: string; before: number; after?: number; how: 'auto' | 'manual' }
  | { type: 'error'; id: string; name: string; error: string }

export type CcAnswer =
  | { kind: 'choice'; choices: number[]; text?: undefined } // 1-based option numbers
  | { kind: 'text'; text: string }
  /** `mode`: switch the session to this mode too (a plan: the mode to build in; an approval: e.g. auto = stop asking) */
  | { kind: 'allow'; mode?: CcMode }
  /** For a plan, `reason` is the feedback it revises the plan with. */
  | { kind: 'deny'; reason?: string }

export type CcResult<T = object> = ({ ok: true } & T) | { ok: false; error: string }

/** One plan rate-limit window: how much is used (0-100) and when it resets. */
export interface CcPlanWindow {
  used: number
  resetsAt?: string
}

/** What Claude Code (every session on this computer, not only this app's) used today. */
export interface CcDayUsage {
  /** Local day, YYYY-MM-DD. */
  day: string
  /** Model replies (API responses). */
  replies: number
  sessions: number
  /** Tokens the models wrote. */
  output: number
  /** Tokens the models read: new input, cache writes and cache reads. */
  input: number
  cacheRead: number
  byModel: Array<{ model: string; replies: number; output: number; input: number }>
  byProject: Array<{ project: string; replies: number; output: number; input: number }>
  /** Replies per local hour, 0-23. */
  hours: number[]
  /** Tokens written per 15 minutes of the local day (96 slots). */
  quarters: number[]
}

/** One plan limit as the usage endpoint reports it. */
export interface CcLimit {
  /** 'session' (5-hour), 'weekly', or 'weekly:<model>' such as 'weekly:fable'. */
  key: string
  label: string
  /** Percent of the limit used, 0-100. */
  used: number
  resetsAt?: string
  /** The limit that would stop you first right now. */
  binding?: boolean
  severity?: string
}

export interface CcProductShare {
  name: string
  /** Share of this week's use. */
  percent: number
}

/** One reading of every limit, for the history. */
export interface CcPlanSample {
  at: number
  used: Record<string, number>
  resets: Record<string, string>
}

export interface CcUsage {
  /** The plan's limits at the last reading (subscription only); empty with an API key or before the first reading. */
  limits: CcLimit[]
  /** This week's use by product (Claude Code, chats, ...). */
  products: CcProductShare[]
  /** Readings over the last day, oldest first. */
  history: CcPlanSample[]
  /** When the plan was last read, and when it will be read next (ms). */
  checkedAt?: number
  nextCheckAt?: number
  /** Minutes between plan readings. */
  everyMin: number
  today: CcDayUsage
  /** When this answer was put together (ms). */
  at: number
  error?: string
}
