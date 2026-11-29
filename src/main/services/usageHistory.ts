/**
 * What past conversations spent, from the session trace files (`logs/sessions/*.jsonl`), so the console can
 * compare days. Only the reply lines are parsed, and each file is re-read only when it changed.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { summarizeTraceRows, type SessionUsage } from '@shared/usage'
import { logDir } from './log'

const cache = new Map<string, { stamp: string; usage: SessionUsage | undefined }>()

function readSession(path: string): SessionUsage | undefined {
  const rows: Array<Record<string, unknown>> = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.includes('"turn.end"') && !line.includes('"turn.cancel"')) continue
    try {
      rows.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      // a partially written line at the tail is fine
    }
  }
  return summarizeTraceRows(basename(path, '.jsonl'), rows)
}

/** Every kept session that reached a model, oldest first. `dir` defaults to the app's logs folder. */
export function usageHistory(dir: string = logDir()): SessionUsage[] {
  const sessions = dir ? join(dir, 'sessions') : ''
  if (!sessions || !existsSync(sessions)) return []
  const out: SessionUsage[] = []
  const seen = new Set<string>()
  for (const f of readdirSync(sessions)) {
    if (!f.endsWith('.jsonl')) continue
    const path = join(sessions, f)
    seen.add(path)
    try {
      const st = statSync(path)
      const stamp = `${st.size}:${st.mtimeMs}`
      let hit = cache.get(path)
      if (hit?.stamp !== stamp) {
        hit = { stamp, usage: readSession(path) }
        cache.set(path, hit)
      }
      if (hit.usage) out.push(hit.usage)
    } catch {
      // a file pruned while we read: skip it
    }
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k)
  return out.sort((a, b) => a.startedAt - b.startedAt)
}
