import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkToolUse } from './fence'
import { ClaudeSessionManager } from './manager'
import type { CcRun, CcRunOpts } from './types'

let base: string
let root: string
let data: string

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-folders-'))
  root = path.join(base, 'ws')
  data = path.join(base, 'projects', 'scraper-data')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(data, { recursive: true })
})
afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

const tick = () => new Promise<void>((r) => setImmediate(r))

function setup() {
  const runs: Array<{ opts: CcRunOpts; closed: boolean }> = []
  const m = new ClaudeSessionManager({
    sdk: (opts) => {
      const r = { opts, closed: false }
      runs.push(r)
      void (async () => { for await (const _ of opts.input as AsyncIterable<unknown>) { /* drain */ } })()
      const run: CcRun = { messages: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }, interrupt: async () => {}, close: () => { r.closed = true } }
      return run
    },
    workspaceRoot: root, scratch: [], defaultMode: 'auto',
  })
  return { m, runs }
}

describe('fence: folders added to a session', () => {
  const opts = () => ({ root: path.join(root, 'a'), also: [data] })
  it('edits there freely, deletes there ask, other folders still ask', () => {
    expect(checkToolUse('Write', { file_path: path.join(data, 'x.json') }, opts()).allow).toBe(true)
    expect(checkToolUse('PowerShell', { command: `New-Item -ItemType Directory "${path.join(data, 'out')}"` }, opts()).allow).toBe(true)
    expect(checkToolUse('PowerShell', { command: `Remove-Item "${path.join(data, 'x.json')}"` }, opts())).toMatchObject({ allow: false, ask: true })
    expect(checkToolUse('Write', { file_path: path.join(base, 'elsewhere.txt') }, opts())).toMatchObject({ allow: false, ask: true })
  })
})

describe('session folders', () => {
  it('starts with extra folders, passes them to Claude Code and to the fence', async () => {
    const { m, runs } = setup()
    const r = m.start('Scraper', 'go', { folders: [data] })
    expect(r).toMatchObject({ ok: true, session: { folders: [data] } })
    await tick()
    expect(runs[0]!.opts.additionalDirectories).toEqual([data])
    expect(runs[0]!.opts.gate('Write', { file_path: path.join(data, 'a.txt') })).toEqual({ allow: true })
  })

  it('rejects folders that are missing, relative, too broad or already its own', () => {
    const { m } = setup()
    expect(m.start('A', '', { folders: ['relative\\x'] })).toMatchObject({ ok: false })
    expect(m.start('A', '', { folders: [path.join(base, 'nope')] })).toMatchObject({ ok: false, error: expect.stringContaining('No such folder') })
    expect(m.start('A', '', { folders: [path.parse(base).root] })).toMatchObject({ ok: false, error: expect.stringContaining('too broad') })
    const id = (m.start('B') as any).session.id
    expect(m.addFolder(id, m.get(id)!.workspace)).toMatchObject({ ok: false })
  })

  it('adding or removing a folder reloads an idle run so Claude Code hears about it', async () => {
    const { m, runs } = setup()
    const id = (m.start('C', 'go') as any).session.id
    await tick()
    ;(m as any).rts.get(id).s.status = 'idle'
    expect(m.addFolder(id, data)).toMatchObject({ ok: true, session: { folders: [data] } })
    expect(m.addFolder(id, data.toUpperCase())).toMatchObject({ ok: true, session: { folders: [data] } }) // no duplicates
    m.send(id, 'next')
    await tick()
    expect(runs[0]!.closed).toBe(true)
    expect(runs[1]!.opts.additionalDirectories).toEqual([data])
    expect(m.removeFolder(id, data)).toMatchObject({ ok: true })
    expect(m.get(id)!.folders).toBeUndefined()
    expect(m.removeFolder(id, data)).toMatchObject({ ok: false })
  })
})
