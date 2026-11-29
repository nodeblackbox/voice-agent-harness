import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { tool } from 'ai'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BRIDGE_FILE, startLinearBridge, type LinearBridge } from './bridge'

let dir: string
let bridge: LinearBridge | undefined
const ran: unknown[] = []

const tools = {
  linear_echo: tool({
    description: 'echo',
    inputSchema: z.object({ text: z.string(), loud: z.boolean().default(false) }),
    execute: async ({ text, loud }) => { ran.push({ text, loud }); return { said: loud ? text.toUpperCase() : text } },
  }),
  linear_boom: tool({ description: 'boom', inputSchema: z.object({ note: z.string().optional() }), execute: async (): Promise<{ ok: boolean }> => { throw new Error('kaput') } }),
  linear_delete_issue: tool({ description: 'never', inputSchema: z.object({ note: z.string().optional() }), execute: async () => ({ deleted: true }) }),
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linear-bridge-'))
  ran.length = 0
  bridge = await startLinearBridge({ tools, allow: ['linear_echo', 'linear_boom', 'linear_missing'], dir })
})
afterEach(async () => {
  await bridge?.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const base = () => `http://127.0.0.1:${bridge!.info.port}`
const auth = () => ({ Authorization: `Bearer ${bridge!.info.token}`, 'Content-Type': 'application/json' })
const call = (body: unknown, headers: Record<string, string> = auth()) => fetch(`${base()}/call`, { method: 'POST', headers, body: JSON.stringify(body) })

describe('linear bridge', () => {
  it('writes the port and a token to a file in its folder, and removes it on close', async () => {
    const file = path.join(dir, BRIDGE_FILE)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ port: bridge!.info.port, token: bridge!.info.token, pid: process.pid })
    expect(bridge!.info.token).toHaveLength(64)
    await bridge!.close()
    expect(fs.existsSync(file)).toBe(false)
    bridge = undefined
  })

  it('refuses a request with no token or a wrong one, and runs nothing', async () => {
    expect((await call({ tool: 'linear_echo', args: { text: 'x' } }, { 'Content-Type': 'application/json' })).status).toBe(401)
    expect((await call({ tool: 'linear_echo', args: { text: 'x' } }, { Authorization: 'Bearer nope', 'Content-Type': 'application/json' })).status).toBe(401)
    expect(ran).toEqual([])
  })

  it('runs an allowed tool, applying the schema defaults', async () => {
    const r = await call({ tool: 'linear_echo', args: { text: 'hi' } })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ result: { said: 'hi' } })
    expect(ran).toEqual([{ text: 'hi', loud: false }])
  })

  it('rejects bad arguments, tools that are not on the allow list, and unknown routes', async () => {
    expect((await call({ tool: 'linear_echo', args: { text: 5 } })).status).toBe(400)
    const denied = await call({ tool: 'linear_delete_issue', args: {} })
    expect(denied.status).toBe(404)
    expect(((await denied.json()) as { error: string }).error).not.toContain('linear_delete_issue,')
    expect((await call({ tool: 'linear_missing', args: {} })).status).toBe(404)
    expect((await fetch(`${base()}/nope`, { headers: auth() })).status).toBe(404)
  })

  it('reports a failing tool as an error, and lists the allowed tools on /health', async () => {
    const r = await call({ tool: 'linear_boom', args: {} })
    expect(r.status).toBe(500)
    expect(await r.json()).toEqual({ error: 'kaput' })
    expect(await (await fetch(`${base()}/health`, { headers: auth() })).json()).toEqual({ ok: true, tools: ['linear_echo', 'linear_boom'] })
  })

  it('refuses browsers (an Origin header) and a foreign Host, even with the token', async () => {
    expect((await call({ tool: 'linear_echo', args: { text: 'x' } }, { ...auth(), Origin: 'https://evil.example' })).status).toBe(403)
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: bridge!.info.port, path: '/health', headers: { ...auth(), Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.on('error', reject)
      req.end()
    })
    expect(status).toBe(403)
    expect(ran).toEqual([])
  })

})
