import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, dialog, net, shell } from 'electron'
import type { CcAccount, CcResult, CcSession, CcUsage } from '@shared/claude'
import type { Settings } from '@shared/types'
import { resolveInside } from '@core/claude/files'
import { parseProjectFilePath } from '@shared/projects'
import { ClaudeSessionManager } from '@core/claude/manager'
import { realAccount, realHistory, realPlanRaw, realSdk } from '@core/claude/sdk'
import { DEFAULT_EVERY_MIN, HttpError, PlanTracker, USAGE_URL, parseUsage, type PlanState } from '@core/claude/planUsage'
import { dailyUsage } from '@core/claude/usage'
import { homedir } from 'node:os'
import { parseEvents, serializeEvents } from '@core/claude/persist'
import { log, logError } from './log'
import { parseRange } from './range'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.ogv': 'video/ogg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.pdf': 'application/pdf', '.avif': 'image/avif', '.bmp': 'image/bmp',
}

/**
 * Owns the Claude Code session manager: wires the real SDK and live settings, restores the session
 * registry on launch (nothing runs until the next send, which resumes by SDK session id), saves it on
 * change, and stops every session on quit. Pattern: McpService.
 */
export class ClaudeService {
  readonly manager: ClaudeSessionManager
  private readonly file: string
  /** Timelines live next to the session list, in their own file, so the list's format never changes. */
  private readonly eventsFile: string
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private latest: CcSession[] = []
  private who: Promise<CcAccount> | null = null
  private today: { at: number; p: Promise<CcUsage['today']> } | null = null
  private readonly plan: PlanTracker
  private readonly planFile: string

  constructor(userData: string, private settings: () => Settings, private projectRoot?: (id: string) => string | undefined) {
    this.file = join(userData, 'claude-sessions.json')
    this.eventsFile = join(userData, 'claude-events.json')
    this.planFile = join(userData, 'claude-usage.json')
    this.plan = new PlanTracker(this.loadPlan(), {
      token: () => {
        try {
          return (JSON.parse(readFileSync(join(homedir(), '.claude', '.credentials.json'), 'utf8')) as { claudeAiOauth?: { accessToken?: string } }).claudeAiOauth?.accessToken ?? null
        } catch { return null }
      },
      fetchJson: async (token) => {
        const r = await net.fetch(USAGE_URL, { headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'voice-agent-usage-monitor' } })
        if (!r.ok) {
          const ra = Number(r.headers.get('retry-after'))
          throw new HttpError(r.status, Number.isFinite(ra) ? ra : undefined)
        }
        return r.json()
      },
      fallback: async () => {
        const root = this.settings().claude.workspaceRoot
        mkdirSync(root, { recursive: true })
        const raw = await realPlanRaw(root)
        return raw ? parseUsage(raw, Date.now()) : null
      },
      save: (s) => { try { writeFileSync(this.planFile, JSON.stringify(s)) } catch (e) { logError('claude', 'save usage history', e) } }
    })
    // the plan is read on its own schedule, whether or not anyone is looking; a check each minute sees if one is due
    const tick = () => { if (this.settings().claude.enabled) void this.plan.sample(this.everyMs()).then((s) => { if (s.lastError) log('claude', `plan usage: ${s.lastError}`) }) }
    setTimeout(tick, 20_000).unref?.()
    setInterval(tick, 60_000).unref?.()
    const s = () => this.settings().claude
    this.manager = new ClaudeSessionManager({
      sdk: realSdk,
      history: realHistory,
      workspaceRoot: s().workspaceRoot,
      config: () => ({ workspaceRoot: s().workspaceRoot, model: s().model, effort: s().effort, planModel: s().planModel, planEffort: s().planEffort, maxSessions: s().maxSessions, defaultMode: s().defaultMode }),
      persist: (sessions) => this.scheduleSave(sessions)
    })
    this.load()
    // every timeline event lands on disk through the same debounced save as the session list
    this.manager.on((e) => {
      if (e.type === 'event') this.scheduleSave(this.manager.list())
    })
  }

  enabled(): boolean {
    return this.settings().claude.enabled
  }

  /** Absolute path of a file in a session's workspace ('' = the workspace itself), fenced. */
  private pathOf(id: string, rel: string): string | null {
    const s = this.manager.get(id)
    if (!s) return null
    return rel ? resolveInside(s.workspace, rel) : s.workspace
  }

  /** Who sessions run as. Cached: it starts a CLI process (no prompt, so no usage) and takes a few seconds. */
  account(fresh = false): Promise<CcAccount> {
    if (!this.who || fresh) {
      const root = this.settings().claude.workspaceRoot
      mkdirSync(root, { recursive: true })
      this.who = realAccount(root).then((a) => {
        log('claude', `account: ${a.billing}${a.plan ? ` (${a.plan})` : ''}${a.keySource ? ` key=${a.keySource}` : ''}${a.error ? ` error=${a.error}` : ''}`)
        if (a.error) this.who = null
        return a
      })
    }
    return this.who
  }

  /**
   * Today's Claude Code usage on this computer (all sessions, from their transcripts) and the plan's limit windows.
   * Kept for a minute unless asked fresh: the plan check starts a CLI process.
   */
  async usage(fresh = false): Promise<CcUsage> {
    // today's tokens are local (transcripts): re-read at most every 30 s. The plan is read on its schedule; a manual
    // refresh may read it early, but never within two minutes of the last reading or while backing off.
    if (!this.today || fresh || Date.now() - this.today.at > 30_000) {
      const p = dailyUsage(join(homedir(), '.claude', 'projects'))
      this.today = { at: Date.now(), p }
      p.catch(() => { this.today = null })
    }
    const every = this.everyMs()
    const [today, s] = await Promise.all([this.today.p, this.plan.sample(every, fresh)])
    const dayAgo = Date.now() - 24 * 3600_000
    return {
      limits: s.last?.limits ?? [],
      products: s.last?.products ?? [],
      history: s.history.filter((h) => h.at >= dayAgo),
      checkedAt: s.last?.at,
      nextCheckAt: Math.max(s.backoffUntil ?? 0, (s.fetchedAt ?? Date.now()) + every),
      everyMin: every / 60_000,
      today,
      at: Date.now(),
      error: s.lastError
    }
  }

  private everyMs(): number {
    const m = Number(this.settings().claude.usageEveryMin) || DEFAULT_EVERY_MIN
    return Math.min(240, Math.max(5, m)) * 60_000
  }

  private loadPlan(): PlanState {
    try {
      const s = JSON.parse(readFileSync(this.planFile, 'utf8')) as PlanState
      return { ...s, history: Array.isArray(s.history) ? s.history : [] }
    } catch { return { history: [] } }
  }

  /** Native folder picker for "work in this folder", starting in the workspace root. */
  async pickFolder(): Promise<string | null> {
    const win = BrowserWindow.getFocusedWindow()
    const opts = { title: 'Choose the folder this session works in', defaultPath: this.settings().claude.workspaceRoot, properties: ['openDirectory' as const, 'createDirectory' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  }

  async open(id: string, rel: string, how: 'default' | 'reveal' | 'code'): Promise<CcResult> {
    const p = this.pathOf(id, rel)
    if (!p || !existsSync(p)) return { ok: false, error: 'Not found in the workspace.' }
    if (how === 'reveal') {
      shell.showItemInFolder(p)
      return { ok: true }
    }
    if (how === 'code') {
      if (p.includes('"')) return { ok: false, error: 'Unsupported path.' }
      return new Promise((done) => {
        const child = spawn(`code "${p}"`, { shell: true, detached: true, stdio: 'ignore', windowsHide: true })
        child.on('error', (e) => done({ ok: false, error: `Could not start VS Code: ${e.message}` }))
        child.on('spawn', () => { child.unref(); done({ ok: true }) })
      })
    }
    const err = await shell.openPath(p)
    return err ? { ok: false, error: err } : { ok: true }
  }

  /**
   * `ccws://<session id>/<path>` serves a session's workspace to the renderer, so the live preview can
   * load the page's own CSS, scripts and images. Read-only and fenced to that one workspace.
   */
  async serve(req: Request): Promise<Response> {
    const url = new URL(req.url)
    let p: string | null
    if (url.hostname === 'projects') {
      // `ccws://projects/<project id>/<path>`: a registered project's own folder, same fence, read-only
      const f = parseProjectFilePath(url.pathname)
      const root = f ? this.projectRoot?.(f.id) : undefined
      p = f && root ? resolveInside(root, f.rel) : null
    } else {
      p = this.pathOf(url.hostname, decodeURIComponent(url.pathname.replace(/^\/+/, '')) || 'index.html')
    }
    if (!p || !existsSync(p) || !statSync(p).isFile()) return new Response('Not found', { status: 404 })
    const type = MIME[extname(p).toLowerCase()]
    const base = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' }
    // video and audio: answer byte ranges so the player can start fast and seek (a 120 MB render would otherwise load whole)
    if (type && /^(video|audio)\//.test(type)) {
      const size = statSync(p).size
      const range = parseRange(req.headers.get('range'), size)
      if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } })
      const { start, end } = range ?? { start: 0, end: size - 1 }
      const body = Readable.toWeb(createReadStream(p, { start, end })) as ReadableStream
      const headers = { ...base, 'Content-Type': type, 'Content-Length': String(end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) }
      return new Response(body, { status: range ? 206 : 200, headers })
    }
    const res = await net.fetch(pathToFileURL(p).toString())
    const headers = new Headers(res.headers)
    headers.set('Content-Type', type ?? res.headers.get('Content-Type') ?? 'application/octet-stream')
    for (const [k, v] of Object.entries(base)) headers.set(k, v)
    return new Response(res.body, { status: 200, headers })
  }

  private load(): void {
    if (!existsSync(this.file)) return
    try {
      const list = JSON.parse(readFileSync(this.file, 'utf8')) as CcSession[]
      const events = existsSync(this.eventsFile) ? parseEvents(readFileSync(this.eventsFile, 'utf8')) : {}
      if (Array.isArray(list)) this.manager.restore(list.filter((x) => x && typeof x.id === 'string' && typeof x.workspace === 'string'), events)
      log('claude', `restored ${this.manager.list().length} session(s), ${Object.keys(events).length} with a saved timeline`)
    } catch (e) {
      logError('claude', 'could not read claude-sessions.json', e)
    }
  }

  private scheduleSave(sessions: CcSession[]): void {
    this.latest = sessions
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.flush()
    }, 400)
    this.saveTimer.unref?.()
  }

  private flush(): void {
    try {
      mkdirSync(join(this.file, '..'), { recursive: true })
      writeFileSync(this.file, JSON.stringify(this.latest.map((s) => ({ ...s, pending: undefined })), null, 2))
      writeFileSync(this.eventsFile, serializeEvents(this.latest, (id) => this.manager.events(id, 200)))
    } catch (e) {
      logError('claude', 'could not save claude-sessions.json', e)
    }
  }

  async stop(): Promise<void> {
    await this.manager.stopAll()
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.latest = this.manager.list()
    this.flush()
  }
}
