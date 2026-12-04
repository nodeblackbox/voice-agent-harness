/**
 * The explorer module: everything the assistant can do on the user's PC, behind one door.
 *
 *   fs.ts      the fence (approved folders, `..`, symlinks, junctions, secrets) and the four read operations
 *   edit.ts    the only write: replace text inside an existing file, with a backup copy first
 *   shell.ts   the restricted terminal: an allowlist of read-only commands, answered here; git is the only program run
 *   tools.ts   the tools as a model sees them, each call written to the action log
 *   agent.ts   the goal loop: works on a goal until it is done, within a step cap and a time cap
 *   roots.ts   the approved-folder list behind Settings > PC access
 *   approve.ts adding a folder to that list by asking: two calls with the user's yes in between, read-only for good
 *
 * Nothing outside this folder touches the file system for the assistant. The rest of the app uses `ExplorerModule`:
 * `run(goal)` for a goal, `readTools()` for the read-only tools the assistant may call itself.
 */
import type { LanguageModel, ToolSet } from 'ai'
import { PcExplorer, type ApprovedFolder, type ExplorerOptions, type RootNote } from './fs'
import { RestrictedShell, type ShellOptions } from './shell'
import { exploreToolSet, outcomeOf, type ExploreAction } from './tools'
import { runExplorer, type ExplorerResult } from './agent'

export type { ExploreAction } from './tools'
export type { ApprovedFolder } from './fs'
export { FolderApprovals } from './approve'
export type { ExplorerResult, ExplorerStatus } from './agent'
export { EXPLORER_MAX_MS, EXPLORER_MAX_STEPS } from './agent'

export interface ExplorerPermissions {
  /** pc_edit may be offered to a goal that asks for a change. */
  edit: boolean
  /** pc_run (the restricted terminal) may be offered. */
  terminal: boolean
}

export interface ExplorerModuleOptions {
  /** The approved folders, read fresh on every call so a change in Settings applies at once. */
  roots: () => string[]
  /** What an approved folder is and whether it is read-only for good; read fresh like the list. */
  note?: (root: string) => RootNote | undefined
  permissions: () => ExplorerPermissions
  /** Where the copy of a file is kept before an edit. Without it no edit is possible. */
  backupDir?: () => string | undefined
  /** Receives every action taken or refused, by the loop and by the assistant's own tool calls. */
  log?: (a: ExploreAction) => void
  fs?: ExplorerOptions
  shell?: ShellOptions
}

export interface GoalRun {
  goal: string
  /** True only when the user asked for a file to be changed. Even then Settings must allow edits. */
  mayEdit?: boolean
  model: LanguageModel
  context?: string
  maxSteps?: number
  budgetMs?: number
  signal?: AbortSignal
  trace?(ev: string, data?: Record<string, unknown>): void
}

export class ExplorerModule {
  readonly fs: PcExplorer
  readonly shell: RestrictedShell

  constructor(private readonly opts: ExplorerModuleOptions) {
    this.fs = new PcExplorer(opts.roots, { ...opts.fs, note: opts.note ?? opts.fs?.note })
    this.shell = new RestrictedShell(this.fs, opts.shell)
  }

  roots(): string[] {
    return this.fs.roots()
  }

  /** The approved folders with what each one is. */
  folders(): ApprovedFolder[] {
    return this.fs.folders()
  }

  /** Write one line to the action log for something done outside the module's own tools (approving a folder). */
  record(tool: string, input: string, output: unknown, ms = 0): void {
    this.opts.log?.({ t: Date.now() - ms, by: 'assistant', tool, input, ms, ...outcomeOf(output) })
  }

  /** Whether an edit can happen at all right now (Settings allow it and there is a backup folder). */
  canEdit(): boolean {
    return !!this.opts.backupDir?.() && !!this.opts.permissions().edit
  }

  /** The read-only tools the assistant may call itself for a single step. No edit, no terminal. */
  readTools(): ToolSet {
    return exploreToolSet({ fs: this.fs, shell: this.shell, log: this.opts.log, by: 'assistant' })
  }

  /** Work on a goal until it is done or a cap is hit, and return a short answer for the voice. */
  async run(g: GoalRun): Promise<ExplorerResult> {
    const perms = this.opts.permissions()
    const edit = !!g.mayEdit && this.canEdit()
    const tools = exploreToolSet({ fs: this.fs, shell: this.shell, backupDir: this.opts.backupDir?.(), log: this.opts.log, by: 'explorer', goal: g.goal, edit, terminal: !!perms.terminal })
    const result = await runExplorer({ model: g.model, tools, goal: g.goal, roots: this.roots(), context: g.context, maxSteps: g.maxSteps, budgetMs: g.budgetMs, signal: g.signal, trace: g.trace })
    if (g.mayEdit && !edit) return { ...result, note: [result.note, 'Editing files is switched off in Settings > PC access, so nothing was changed.'].filter(Boolean).join(' ') }
    return result
  }
}
