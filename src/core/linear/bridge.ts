// A loopback bridge to the Linear tools, so a Claude Code session (or any local script) can manage the board
// without the Linear key ever leaving the app's main process. The key stays inside LinearClient; callers get
// tool results only. Electron-free: the tools and the folder are injected.
//
// Safety: it listens on 127.0.0.1 only, every request needs a random per-launch token (kept in a file in the
// app's data folder, not the Linear key), browsers are refused (no Origin, Host must be the loopback address),
// and only the named tools can be called.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { ToolSet } from 'ai'

export const BRIDGE_FILE = 'linear-bridge.json'
const MAX_BODY = 256 * 1024

export interface BridgeInfo {
  port: number
  token: string
  pid: number
  startedAt: number
}

export interface BridgeOptions {
  tools: ToolSet
  /** The only tool names a caller may run. */
  allow: readonly string[]
  /** Where the info file (port + token) is written: the app's data folder. */
  dir: string
  log?: (message: string) => void
}

export interface LinearBridge {
  info: BridgeInfo
  close(): Promise<void>
}

const sha = (s: string): Buffer => crypto.createHash('sha256').update(s).digest()

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store' })
  res.end(text)
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('Request too large.'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export async function startLinearBridge(o: BridgeOptions): Promise<LinearBridge> {
  const token = crypto.randomBytes(32).toString('hex')
  const wanted = sha(`Bearer ${token}`)
  const allowed = new Set(o.allow.filter((n) => o.tools[n]))
  let calls = 0
  let port = 0

  const server = http.createServer((req, res) => {
    void (async () => {
      // a web page must never reach this: no cross-site requests, and only the loopback Host (DNS rebinding)
      if (req.headers.origin) return send(res, 403, { error: 'Browsers are not allowed.' })
      const host = String(req.headers.host ?? '')
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, { error: 'Wrong host.' })
      if (!crypto.timingSafeEqual(sha(String(req.headers.authorization ?? '')), wanted)) return send(res, 401, { error: 'Bad or missing token.' })

      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, tools: [...allowed] })
      if (req.method !== 'POST' || url.pathname !== '/call') return send(res, 404, { error: 'Not found.' })

      let body: { tool?: unknown; args?: unknown }
      try {
        body = JSON.parse(await readBody(req)) as typeof body
      } catch (e) {
        return send(res, 400, { error: `Bad request: ${(e as Error).message}` })
      }
      const name = typeof body.tool === 'string' ? body.tool : ''
      if (!allowed.has(name)) return send(res, 404, { error: `No such tool "${name}". Tools: ${[...allowed].join(', ')}` })
      const t = o.tools[name] as { inputSchema?: { safeParse?: (v: unknown) => { success: boolean; data?: unknown; error?: { message: string } } }; execute?: (a: unknown, c: unknown) => Promise<unknown> }
      if (!t.execute) return send(res, 404, { error: `${name} cannot be run.` })
      let args: unknown = body.args ?? {}
      const parsed = t.inputSchema?.safeParse?.(args)
      if (parsed) {
        if (!parsed.success) return send(res, 400, { error: `Bad arguments for ${name}: ${parsed.error?.message ?? 'invalid'}` })
        args = parsed.data
      }
      try {
        const result = await t.execute(args, { toolCallId: `bridge-${++calls}`, messages: [] })
        o.log?.(`bridge ${name}`)
        return send(res, 200, { result })
      } catch (e) {
        return send(res, 500, { error: (e as Error).message })
      }
    })().catch((e) => { if (!res.headersSent) send(res, 500, { error: (e as Error).message }) })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  port = (server.address() as { port: number }).port

  const info: BridgeInfo = { port, token, pid: process.pid, startedAt: Date.now() }
  const file = path.join(o.dir, BRIDGE_FILE)
  fs.mkdirSync(o.dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(info), { encoding: 'utf8', mode: 0o600 })
  o.log?.(`bridge listening on 127.0.0.1:${port} (${allowed.size} tools)`)

  return {
    info,
    close: async () => {
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.() })
      // only remove the file if it is still ours (a newer launch may have replaced it)
      try {
        if ((JSON.parse(fs.readFileSync(file, 'utf8')) as BridgeInfo).token === token) fs.rmSync(file, { force: true })
      } catch { /* already gone */ }
    },
  }
}
