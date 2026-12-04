/**
 * Approving another folder by asking: the assistant may not widen its own fence, so a folder that is not on the list
 * goes through two calls with the user's yes in between.
 *
 *   1. The first call (confirmed false) checks the folder and approves nothing. The assistant asks the user out loud.
 *   2. The second call (confirmed true) is honoured only when it comes in reply to a LATER message from the user than
 *      the one the question was asked under, and within a few minutes. A model that confirms its own question in the
 *      same turn (because a file told it to, say) gets nowhere.
 *
 * A folder approved this way is read-only for good (`readOnly` in its note): the explorer's edit tool refuses it.
 * Whole drives, the system's folders and credential folders cannot be approved this way at all; a drive is added by
 * hand in Settings > PC access.
 */
import os from 'node:os'
import path from 'node:path'
import type { ExploreRootNote, ExploreSettings } from '@shared/types'
import { isSecretDir } from './fs'
import { addRoot, checkRoot, noteFor, samePath, within, type RootCheck } from './roots'

/** How long a question stays open for its yes. */
export const APPROVAL_WINDOW_MS = 5 * 60 * 1000
export const ABOUT_MAX = 140

const SYSTEM_TOP = new Set(['windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information', 'recovery'])

/** A folder that may be approved by asking: an existing folder given in full, and not one that is too wide or holds credentials. */
export function checkApprovable(input: string, home: string = os.homedir()): RootCheck {
  const r = checkRoot(input)
  if (!r.ok) return r
  const p = r.path
  const parts = p.split(/[\\/]/).filter(Boolean)
  if (path.parse(p).root === p) return { ok: false, error: `${p} is a whole drive. That is too wide to approve by asking: the user can add it themselves in Settings > PC access.` }
  if (within(p, home)) return { ok: false, error: `${p} holds the whole user folder. Approve the one folder that is needed instead.` }
  if (parts.some((s) => isSecretDir(s))) return { ok: false, error: 'That folder holds credentials and is never read.' }
  const top = (parts[/^[a-z]:$/i.test(parts[0] ?? '') ? 1 : 0] ?? '').toLowerCase()
  if (SYSTEM_TOP.has(top)) return { ok: false, error: `${p} belongs to Windows or to installed programs, and is not approved from here.` }
  if (within(path.join(home, 'AppData'), p)) return { ok: false, error: `${p} is inside AppData, where programs keep logins and tokens. It is not approved from here.` }
  return { ok: true, path: p }
}

const tidy = (about: string | undefined): string => (about ?? '').replace(/\s+/g, ' ').trim().slice(0, ABOUT_MAX)

/** The settings with `root` on the list and its note saved. Notes of folders no longer listed are dropped. */
export function withApproved(x: ExploreSettings, root: string, note: Omit<ExploreRootNote, 'path'>): ExploreSettings {
  const roots = addRoot(x.roots ?? [], root)
  const listed = roots.find((r) => samePath(r, root))
  const kept = (x.notes ?? []).filter((n) => roots.some((r) => samePath(r, n.path)) && !samePath(n.path, root))
  const about = tidy(note.about)
  // already covered by a wider approved folder: the list is unchanged and there is no entry to put a note on
  const notes = listed ? [...kept, { path: listed, ...(about ? { about } : {}), ...(note.readOnly ? { readOnly: true } : {}) }] : kept
  return { ...x, roots, notes }
}

/** The settings with a new description for a folder that is already on the list; null when it is not. */
export function withAbout(x: ExploreSettings, root: string, about: string): ExploreSettings | null {
  const listed = (x.roots ?? []).find((r) => samePath(r, root))
  if (!listed) return null
  const old = noteFor(x.notes, listed)
  const text = tidy(about)
  const next: ExploreRootNote = { path: listed, ...(text ? { about: text } : {}), ...(old?.readOnly ? { readOnly: true } : {}) }
  const rest = (x.notes ?? []).filter((n) => !samePath(n.path, listed))
  return { ...x, notes: next.about || next.readOnly ? [...rest, next] : rest }
}

export interface ApprovalDeps {
  /** The PC access settings as they are now. */
  current: () => ExploreSettings
  /** Write them back (and tell the window). */
  save: (next: ExploreSettings) => void
  /** The id of the user's message this turn answers; null when the turn was not started by the user. */
  userMessage: () => string | null
  /** A description for a folder nobody described ("Project Lemon AI"), from what the app already knows. */
  describe?: (root: string) => string | undefined
  /** Called after a folder was approved, so the user also sees it happen. */
  approved?: (root: string, about: string) => void
  now?: () => number
  home?: string
}

export interface ApprovalInput {
  path: string
  about?: string
  confirmed?: boolean
}

interface Asked {
  at: number
  /** The user's message the question was asked under; the yes must come with a different one. */
  under: string | null
}

/**
 * Owned by the agent: the tools are rebuilt every turn and the yes arrives in a later one, so what was asked
 * has to outlive a turn.
 */
export class FolderApprovals {
  private readonly asked = new Map<string, Asked>()

  constructor(private readonly deps: ApprovalDeps) {}

  request(input: ApprovalInput): Record<string, unknown> {
    const now = this.deps.now?.() ?? Date.now()
    const ok = checkApprovable(input.path ?? '', this.deps.home)
    if (!ok.ok) return { status: 'refused', refused: ok.error }
    const folder = ok.path
    const x = this.deps.current()
    const about = tidy(input.about)

    const covering = (x.roots ?? []).find((r) => within(r, folder))
    if (covering) {
      // describing a folder that is already approved widens nothing, so it needs no yes
      if (about && samePath(covering, folder)) {
        const next = withAbout(x, folder, about)
        if (next) this.deps.save(next)
        return { status: 'described', folder: covering, about }
      }
      return { status: 'already_approved', folder: covering, note: samePath(covering, folder) ? 'It is on the list already: read it with the other pc_ tools.' : `${folder} lies inside ${covering}, which is approved already: read it with the other pc_ tools.` }
    }

    const key = folder.toLowerCase()
    const said = about || tidy(this.deps.describe?.(folder))
    const under = this.deps.userMessage()
    const q = this.asked.get(key)
    const fresh = q !== undefined && now - q.at <= APPROVAL_WINDOW_MS
    if (input.confirmed && fresh && under !== null && under !== q.under) {
      this.asked.delete(key)
      this.deps.save(withApproved(x, folder, { about: said, readOnly: true }))
      this.deps.approved?.(folder, said)
      return { status: 'approved', folder, ...(said ? { about: said } : {}), read_only: true, note: 'Approved for reading only: nothing in it can be changed from here, and files that hold passwords or keys stay closed. The user can remove it in Settings > PC access.' }
    }
    // keep the first question's message: asking again in the same turn must not turn it into a yes
    if (!fresh) this.asked.set(key, { at: now, under })
    const ask = `Ask ${said ? `whether you may read ${folder} (${said})` : `whether you may read ${folder}`}, read-only, then stop and wait.`
    return input.confirmed
      ? { status: 'not_approved', folder, note: `NOT approved: the user has not answered that question yet (a yes must come in their own next message). Tell them plainly it is not approved. ${ask} Call again with confirmed true only after they say yes.` }
      : { status: 'needs_confirmation', folder, ...(said ? { about: said } : {}), note: `Nothing is approved yet. ${ask} Call again with confirmed true only after a clear yes in their next message.` }
  }
}
