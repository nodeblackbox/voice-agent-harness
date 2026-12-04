import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { BoardKeeper } from '../linear/tidy'

/** Board tidy by voice: propose where cards belong from what has actually been done, then make the moves. */
export function tidyTools(keeper: BoardKeeper): ToolSet {
  return {
    linear_tidy: tool({
      description:
        'Check the Linear board against what has actually been done (commits, finished session reports, jobs under way) and propose moves: shipped work to review or done, duplicates merged, work in hand to in progress. It only proposes. Use for "tidy the board", "what on the board is already done", "sort out Linear", "reorganise the tasks". Read the proposals back in short (how many, the sure ones first) and ask before applying, unless the user already said to just do it. Takes up to a minute.',
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const r = await keeper.propose()
          return {
            looked_at: r.looked,
            proposed: r.moves.length,
            moves: r.moves.map((m) => ({ issue: m.issue, title: m.title, from: m.from, to: m.to, why: m.reason, sure: m.sure, ...(m.duplicateOf ? { duplicate_of: m.duplicateOf } : {}) })),
            ...(r.notes ? { notes: r.notes } : {}),
            next: 'linear_tidy_apply makes the sure moves, or the ones named.'
          }
        } catch (e) {
          return { error: (e as Error).message }
        }
      }
    }),
    linear_tidy_apply: tool({
      description: 'Make the moves the last linear_tidy proposed: the sure ones by default, or the issues named ("all of them" = every proposed issue id). Each moved card gets a comment with the reason. Only after the user agreed.',
      inputSchema: z.object({ issues: z.array(z.string()).default([]).describe('Issue ids to move, e.g. ["EVI-34"]. Empty = every move marked sure.') }),
      execute: async ({ issues }) => {
        if (!keeper.last) return { error: 'Nothing has been proposed yet: run linear_tidy first.' }
        const r = await keeper.apply(issues.length ? issues : undefined)
        return { moved: r.applied, ...(r.failed.length ? { failed: r.failed } : {}), still_proposed: keeper.last?.moves.length ?? 0 }
      }
    })
  }
}
