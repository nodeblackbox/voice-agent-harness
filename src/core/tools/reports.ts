import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { VERDICT_LABEL, type SessionReport } from '@shared/followup'
import type { FollowThrough } from '../claude/followup'

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)
const isOpen = (r: SessionReport) => !r.handled && (r.verdict === 'needs_you' || r.verdict === 'suggested')

function line(r: SessionReport) {
  return {
    session: r.session,
    outcome: VERDICT_LABEL[r.verdict],
    what_happened: r.headline,
    ...(r.verdict === 'needs_you' && r.question ? { question_for_user: clip(r.question, 400) } : {}),
    ...(r.verdict === 'suggested' && r.next ? { suggested_next_step: clip(r.next, 400) } : {}),
    ...(r.verdict === 'continued' && r.next ? { sent_on_with: clip(r.next, 300) } : {}),
    ...(r.issue ? { issue: r.issue } : {}),
    ...(r.moved ? { board: r.moved } : {}),
    when: new Date(r.at).toLocaleTimeString()
  }
}

/** The Inbox by voice: what finished, what is waiting on the user, and dealing with one report. */
export function reportTools(f: FollowThrough): ToolSet {
  return {
    claude_reports: tool({
      description:
        'The Inbox: what Claude Code sessions finished, each checked against what the user asked for. Use for "what\'s waiting for me", "what happened while I was away", "any reports", and to act on one. action "list" (default): the unread reports and every open question or suggested next step; they are then marked read. action "send": send a session its suggested next step ("yes, go ahead", "carry on with that"); text replaces the suggestion when the user wants it done differently. action "reply": pass the user\'s answer (in text) to the question a session is stuck on. action "dismiss": close a report without sending anything.',
      inputSchema: z.object({
        action: z.enum(['list', 'send', 'reply', 'dismiss']).default('list'),
        session: z.string().default('').describe('For send, reply and dismiss: the session name (or part of it) whose report is meant. Empty when only one is open.'),
        text: z.string().default('').describe("For reply: the user's answer. For send: a different instruction, only if the user gave one.")
      }),
      execute: async ({ action, session, text }) => {
        const all = f.reports()
        if (action === 'list') {
          const show = all.filter((r) => !r.read || isOpen(r)).slice(0, 12)
          f.markRead(show.map((r) => r.id))
          return show.length ? { reports: show.map(line), waiting_on_user: show.filter(isOpen).length } : { reports: [], note: 'Nothing new, and nothing is waiting on the user.' }
        }
        const want = session.trim().toLowerCase()
        const open = all.filter((r) => isOpen(r) && (!want || r.session.toLowerCase().includes(want)))
        // one report per session counts: the newest
        const perSession = open.filter((r, i) => open.findIndex((x) => x.sessionId === r.sessionId) === i)
        if (!perSession.length) return { status: 'failed', error: want ? `No open report for "${session}".` : 'No report is waiting on the user.' }
        if (perSession.length > 1) return { status: 'failed', error: `Several are open: ${perSession.map((r) => r.session).join(', ')}. Which one?` }
        const r = perSession[0]!
        const done = f.act(r.id, action, text)
        if (!done.ok) return { status: 'failed', error: done.error }
        return { status: action === 'dismiss' ? 'dismissed' : 'sent', session: r.session, ...(action === 'send' ? { sent: clip(text.trim() || r.next || '', 300) } : {}) }
      }
    })
  }
}
