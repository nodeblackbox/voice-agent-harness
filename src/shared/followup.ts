// Follow-through on Claude Code sessions: the jobs handed to them, and the report written when one finishes.
// Shared by the main process (which reviews and keeps them) and the Inbox view.

/** off: nothing is reviewed. report: every finished job is reviewed and reported, nothing is sent. auto: the obvious next step is sent too. */
export type FollowMode = 'off' | 'report' | 'auto'

export interface FollowSettings {
  mode: FollowMode
  /** Model that reviews a finished job; empty = the chat model. */
  model: string
}

export const DEFAULT_FOLLOW: FollowSettings = { mode: 'auto', model: '' }

export const FOLLOW_MODES: Array<{ id: FollowMode; label: string; blurb: string }> = [
  { id: 'off', label: 'Off', blurb: 'A finished session is read out and nothing else happens.' },
  { id: 'report', label: 'Report', blurb: 'Each finished job is checked against what you asked for and reported in the Inbox. Next steps wait for your say.' },
  { id: 'auto', label: 'Carry on', blurb: 'As Report, and when the session stopped short and the next step is clear, it is sent for you (a few times per job at most).' }
]

/** A task handed to a session, remembered until that session finishes it. */
export interface SessionJob {
  id: string
  sessionId: string
  session: string
  /** What the user said, word for word (clipped). */
  ask: string
  /** What the session was sent. */
  task: string
  /** A Linear issue this job works on, e.g. EVI-12. */
  issue?: string
  from: 'assistant' | 'board' | 'runbook' | 'inbox'
  startedAt: number
  /** Next steps sent on the user's behalf so far, oldest first. */
  steps: Array<{ at: number; prompt: string }>
}

/**
 * done: the job is finished. continued: it stopped short and the next step was sent. suggested: it stopped short,
 * and the next step waits for the user's say. needs_you: only the user can decide. finished: a session finished
 * something nobody was tracking (typed into it directly), so nothing was checked.
 */
export type ReportVerdict = 'done' | 'continued' | 'suggested' | 'needs_you' | 'finished'

export interface SessionReport {
  id: string
  at: number
  sessionId: string
  session: string
  verdict: ReportVerdict
  /** One line: what happened. */
  headline: string
  /** The session's own final reply (clipped). */
  summary: string
  /** What the user had asked for (clipped), when the job was tracked. */
  ask?: string
  /** The next step: sent (continued) or proposed (suggested). */
  next?: string
  /** What the user has to decide (needs_you). */
  question?: string
  /** Why the reviewer decided so. */
  reason?: string
  issue?: string
  /** What was done about the Linear issue, e.g. "EVI-12 moved to In Review". */
  moved?: string
  changedFiles?: number | null
  read: boolean
  /** The user dealt with it (sent the suggestion, answered, or dismissed it). */
  handled?: boolean
}

export const VERDICT_LABEL: Record<ReportVerdict, string> = {
  done: 'Done',
  continued: 'Carried on',
  suggested: 'Next step ready',
  needs_you: 'Needs you',
  finished: 'Finished'
}

/** Reports that still want the user: unread, or an open question / suggestion not yet dealt with. */
export function waitingReports(reports: SessionReport[]): SessionReport[] {
  return reports.filter((r) => !r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested'))
}

export function unreadCount(reports: SessionReport[]): number {
  return reports.filter((r) => !r.read).length
}
