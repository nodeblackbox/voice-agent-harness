import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type { ExplorerModule, FolderApprovals } from '../explore'

export interface ExploreDeps {
  module: ExplorerModule
  /**
   * Hands a goal to the explorer module's loop (Settings > PC access > Explorer). When absent, pc_explore is not
   * offered and the assistant chains the read-only tools itself.
   */
  run?: (goal: string, mayEdit: boolean, signal?: AbortSignal) => Promise<unknown>
  /** Adding a folder to the approved list by asking the user. When absent, pc_approve_folder is not offered. */
  approvals?: FolderApprovals
  /** False when no folder is approved yet: then only pc_approve_folder is offered. */
  read?: boolean
}

/**
 * The PC tools the voice model gets: the module's four read-only tools for a single step, and pc_explore, which
 * hands a whole goal to the module. Editing and the restricted terminal exist only inside the module's loop.
 */
export function exploreTools(deps: ExploreDeps): ToolSet {
  const tools = deps.read === false ? {} : deps.module.readTools()
  const run = deps.read === false ? undefined : deps.run
  const approvals = deps.approvals
  if (approvals) {
    tools.pc_approve_folder = tool({
      description:
        'Get a folder added to the folders you may read, or say what an approved folder is. Use it when the user asks you to give yourself access to a folder ("get access to the job scraper folder"), or when a path was refused as outside the approved folders and they want you to read it. Two calls, like every approval: first WITHOUT confirmed: nothing is approved, and you ask the user out loud whether you may read that folder. Only after a clear yes in their next message, call again with confirmed true. The folder is then readable but never editable, and files that hold passwords or keys stay closed. A whole drive cannot be approved this way. On a folder that is already approved, passing about just saves the description (no question needed). To see the list, call pc_list with no path.',
      inputSchema: z.object({
        path: z.string().min(1).describe('Full path of the folder, e.g. "D:\\Downloads\\job-scraper"'),
        about: z.string().max(140).default('').describe('One short line on what the folder is, in plain words ("the job scraper project"). Take it from what the user said; leave empty when you do not know.'),
        confirmed: z.boolean().default(false).describe('true only after the user said yes to this folder in their latest message')
      }),
      execute: async (i) => {
        const out = approvals.request(i)
        deps.module.record('pc_approve_folder', `${i.path}${i.confirmed ? '  (confirmed)' : ''}`, out)
        return out
      }
    })
  }
  if (run) {
    const canEdit = deps.module.canEdit()
    tools.pc_explore = tool({
      description:
        `Hand a goal on the PC to the explorer, which works on it by itself until it is done (it searches by name, retries with other spellings and folders, searches inside files, lists and reads, and can run harmless commands such as git status and git log) and comes back with one short answer. Prefer it whenever the answer needs more than one step: "find my lemon AI project on the D drive", "what is in my thesis folder", "which of my projects uses FastAPI", "what changed last in the lemon repo".${canEdit ? ' It can also make a small change to a text file ("change the port in its config to 4200"): set may_edit for that.' : ''} It can never delete, move, create or run anything. For one known path, call pc_list or pc_read directly instead.`,
      inputSchema: z.object({
        goal: z.string().min(3).describe('What to get done, self-contained: the names the user said, the drive or folder if they gave one, and what you need back (the path, what it is, what it contains). For a change: which file or project, and exactly what to change to what.'),
        may_edit: z.boolean().default(false).describe('true only when the user asked for a file to be changed. Leave false for anything that only looks.')
      }),
      execute: ({ goal, may_edit }, { abortSignal }) => run(goal, may_edit, abortSignal)
    })
  }
  return tools
}
