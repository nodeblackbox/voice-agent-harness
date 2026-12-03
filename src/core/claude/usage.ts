/**
 * Today's Claude Code usage, read from the transcripts every Claude Code session on this computer writes
 * (~/.claude/projects/<project>/<session>.jsonl, subagents included). Only files changed today are read.
 * A reply streamed in several blocks is written once per block with the same message id: counted once.
 */
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { CcDayUsage } from '@shared/claude'

export interface UsageRecord {
  id: string
  at: number
  model: string
  sessionId: string
  project: string
  input: number
  output: number
  cacheRead: number
}

const localDay = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const startOfDay = (now: number): number => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime() }

/** One transcript line, as a usage record when it is a model reply with usage; else null. */
export function parseLine(line: string): UsageRecord | null {
  if (!line.includes('"assistant"') || !line.includes('"usage"')) return null
  let r: Record<string, unknown>
  try { r = JSON.parse(line) as Record<string, unknown> } catch { return null }
  if (r.type !== 'assistant') return null
  const m = r.message as { id?: string; model?: string; usage?: Record<string, number> } | undefined
  const u = m?.usage
  const at = Date.parse(String(r.timestamp))
  if (!m || !u || !Number.isFinite(at)) return null
  // the CLI's own placeholders for errors and interrupted turns
  if (!m.model || m.model === '<synthetic>') return null
  const n = (k: string) => (typeof u[k] === 'number' ? u[k]! : 0)
  return {
    id: m.id ?? String(r.requestId ?? r.uuid),
    at,
    model: m.model,
    sessionId: String(r.sessionId ?? ''),
    // either slash: transcripts from Windows and from WSL or a Mac read the same
    project: (typeof r.cwd === 'string' && r.cwd.split(/[\\/]/).filter(Boolean).pop()) || 'unknown',
    input: n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens'),
    output: n('output_tokens'),
    cacheRead: n('cache_read_input_tokens')
  }
}

/** Fold records into the day's totals (records outside the day and repeats of a message are skipped). Pure. */
export function summarise(records: Iterable<UsageRecord>, now: number): CcDayUsage {
  const day = localDay(now)
  const seen = new Set<string>()
  const sessions = new Set<string>()
  const models = new Map<string, { replies: number; output: number; input: number }>()
  const projects = new Map<string, { replies: number; output: number; input: number }>()
  const hours = Array.from({ length: 24 }, () => 0)
  const quarters = Array.from({ length: 96 }, () => 0)
  let replies = 0, output = 0, input = 0, cacheRead = 0
  const add = (m: Map<string, { replies: number; output: number; input: number }>, k: string, r: UsageRecord) => {
    const v = m.get(k) ?? { replies: 0, output: 0, input: 0 }
    v.replies++
    v.output += r.output
    v.input += r.input
    m.set(k, v)
  }
  for (const r of records) {
    if (localDay(r.at) !== day || seen.has(r.id)) continue
    seen.add(r.id)
    replies++
    output += r.output
    input += r.input
    cacheRead += r.cacheRead
    if (r.sessionId) sessions.add(r.sessionId)
    const d = new Date(r.at)
    hours[d.getHours()]!++
    quarters[d.getHours() * 4 + Math.floor(d.getMinutes() / 15)]! += r.output
    add(models, r.model, r)
    add(projects, r.project, r)
  }
  const sorted = <K extends string>(m: Map<string, { replies: number; output: number; input: number }>, key: K) =>
    [...m].map(([k, v]) => ({ [key]: k, ...v }) as { [P in K]: string } & { replies: number; output: number; input: number }).sort((a, b) => b.output - a.output)
  return { day, replies, sessions: sessions.size, output, input, cacheRead, byModel: sorted(models, 'model'), byProject: sorted(projects, 'project'), hours, quarters }
}

/** Transcript files under `root` changed since `since` (two levels: project folders, then subagent folders). */
async function recentFiles(dir: string, since: number, depth = 0): Promise<string[]> {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return [] }
  const out: string[] = []
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory() && depth < 3) out.push(...(await recentFiles(p, since, depth + 1)))
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try { if ((await stat(p)).mtimeMs >= since) out.push(p) } catch { /* gone */ }
    }
  }
  return out
}

/** Today's usage across every Claude Code transcript under `projectsDir`. */
export async function dailyUsage(projectsDir: string, now = Date.now()): Promise<CcDayUsage> {
  const files = await recentFiles(projectsDir, startOfDay(now))
  const records: UsageRecord[] = []
  for (const f of files) {
    const rl = createInterface({ input: createReadStream(f, { encoding: 'utf8' }), crlfDelay: Infinity })
    try {
      for await (const line of rl) {
        const r = parseLine(line)
        if (r) records.push(r)
      }
    } catch { /* unreadable: skip */ }
  }
  return summarise(records, now)
}
