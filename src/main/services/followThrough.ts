import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { FollowThrough, type FollowDeps, type FollowState } from '@core/claude/followup'
import { logError } from './log'

export const REPORTS_FILE = 'session-reports.json'

/** Follow-through with its jobs and reports kept in the app's data folder, so the Inbox survives a restart. */
export function createFollowThrough(userData: string, deps: Omit<FollowDeps, 'load' | 'save'>): FollowThrough {
  const file = join(userData, REPORTS_FILE)
  return new FollowThrough({
    ...deps,
    load: () => {
      if (!existsSync(file)) return null
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as FollowState
      } catch (e) {
        logError('follow', `could not read ${REPORTS_FILE}`, e)
        return null
      }
    },
    save: (state) => {
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(state))
      } catch (e) {
        logError('follow', `could not save ${REPORTS_FILE}`, e)
      }
    }
  })
}
