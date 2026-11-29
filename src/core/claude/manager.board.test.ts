// Standing-helper features of a session: its own model, a brief file read on every run, and compacting by itself.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AUTO_COMPACT_MAX_TOKENS, ClaudeSessionManager, autoCompactLimit } from './manager'
import type { CcRun, CcRunOpts } from './types'

let base: string
let root: string
const tick = () => new Promise<void>((r) => setImmediate(r))

/** A scripted run: records its options and the prompts pushed in; the test feeds messages and the context size. */
class Run implements CcRun {
  prompts: string[] = []
  closed = false
  tokens = 10_000
  max = 200_000
  private buf: any[] = []
  private wake: (() => void) | null = null
  private done = false
  constructor(public opts: CcRunOpts) {
    void (async () => { for await (const m of opts.input as AsyncIterable<any>) this.prompts.push(m.message.content) })()
  }
  emit(m: any) { this.buf.push(m); this.wake?.() }
  init(sid = 'sdk-1') { this.emit({ type: 'system', subtype: 'init', session_id: sid }) }
  result(text = 'ok') { this.emit({ type: 'result', subtype: 'success', result: text, total_cost_usd: 0, num_turns: 1, terminal_reason: 'completed' }) }
  async interrupt() {}
  contextUsage = async () => ({ totalTokens: this.tokens, maxTokens: this.max, percentage: Math.round((this.tokens / this.max) * 100) })
  close() { this.closed = true; this.done = true; this.wake?.() }
  messages: AsyncIterable<any> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        for (;;) {
          if (this.buf.length) return { value: this.buf.shift(), done: false }
          if (this.done) return { value: undefined, done: true }
          await new Promise<void>((r) => { this.wake = r })
        }
      },
    }),
  }
}

function make(config?: () => { model?: string }) {
  const runs: Run[] = []
  const m = new ClaudeSessionManager({ sdk: (o) => { const r = new Run(o); runs.push(r); return r }, workspaceRoot: root, defaultMode: 'auto', config })
  return { m, runs, last: () => runs[runs.length - 1]! }
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-board-'))
  root = path.join(base, 'workspaces')
  fs.mkdirSync(root, { recursive: true })
})
afterEach(() => fs.rmSync(base, { recursive: true, force: true }))

describe('per-session model', () => {
  it('runs on its own model, else the global setting, else the CLI default', async () => {
    const { m, runs } = make(() => ({ model: 'sonnet' }))
    m.start('Board', 'hi', { model: ' haiku ' })
    m.start('Other', 'hi')
    await tick()
    expect(runs.map((r) => r.opts.model)).toEqual(['haiku', 'sonnet'])
    expect(m.list().find((s) => s.name === 'Board')!.model).toBe('haiku')
    expect(m.list().find((s) => s.name === 'Other')!.model).toBeUndefined()
    const none = make()
    none.m.start('Plain', 'hi')
    await tick()
    expect(none.runs[0]!.opts.model).toBeUndefined()
  })
})

describe('standing brief', () => {
  it('saves brief text as BRIEF.md in the folder and appends it to the system prompt', async () => {
    const { m, runs } = make()
    const s = (m.start('Board', 'hi', { brief: 'You manage the board.' }) as any).session
    expect(s.brief).toBe('BRIEF.md')
    expect(fs.readFileSync(path.join(s.workspace, 'BRIEF.md'), 'utf8')).toContain('You manage the board.')
    await tick()
    expect(runs[0]!.opts.appendSystemPrompt).toContain('You manage the board.')
  })

  it('reads the file on every run, so an edit applies: an idle live run is replaced by a resumed one', async () => {
    const { m, runs, last } = make()
    const s = (m.start('Board', 'one', { brief: 'Version one.' }) as any).session
    await tick()
    last().init('sdk-9'); last().result('done'); await tick()
    fs.writeFileSync(path.join(s.workspace, 'BRIEF.md'), 'Version two.')
    m.send(s.id, 'two')
    await tick()
    expect(runs).toHaveLength(2)
    expect(runs[0]!.closed).toBe(true)
    expect(runs[1]!.opts.appendSystemPrompt).toContain('Version two.')
    expect(runs[1]!.opts.resume).toBe('sdk-9')
    expect(runs[1]!.prompts).toEqual(['two'])
  })

  it('keeps the live run when the brief did not change', async () => {
    const { m, runs, last } = make()
    const s = (m.start('Board', 'one', { brief: 'Same.' }) as any).session
    await tick(); last().init(); last().result(); await tick()
    m.send(s.id, 'two'); await tick()
    expect(runs).toHaveLength(1)
  })

  it('works from a brief file that already exists, and a missing file adds nothing', async () => {
    const { m, runs } = make()
    fs.mkdirSync(path.join(root, 'helper'), { recursive: true })
    fs.writeFileSync(path.join(root, 'helper', 'RULES.md'), 'Existing rules.')
    m.start('Helper', 'hi', { folder: 'helper', briefFile: 'RULES.md' })
    m.start('Empty', 'hi', { briefFile: 'MISSING.md' })
    await tick()
    expect(runs[0]!.opts.appendSystemPrompt).toContain('Existing rules.')
    expect(runs[1]!.opts.appendSystemPrompt).toBeUndefined()
  })

  it('refuses a brief file name that is a path or not a text file', () => {
    const { m } = make()
    for (const bad of ['..\\x.md', '../x.md', 'sub/x.md', 'C:\\x.md', 'notes.exe']) {
      expect(m.start('Bad', undefined, { briefFile: bad }).ok).toBe(false)
    }
  })

  it('never writes into a project folder outside the workspace root', () => {
    const { m } = make()
    const project = path.join(base, 'code', 'my-app')
    fs.mkdirSync(project, { recursive: true })
    const r = m.start('Proj', undefined, { folder: project, brief: 'Do not save me.' })
    expect(r.ok).toBe(true)
    expect(fs.existsSync(path.join(project, 'BRIEF.md'))).toBe(false)
  })
})

describe('auto-compact', () => {
  it('limit is 70% of the window, at most 150k tokens', () => {
    expect(autoCompactLimit(200_000)).toBe(140_000)
    expect(autoCompactLimit(1_000_000)).toBe(AUTO_COMPACT_MAX_TOKENS)
  })

  async function bigTurn(autoCompact: boolean, tokens: number, max = 200_000) {
    const { m, runs, last } = make()
    const s = (m.start('Board', 'work', { autoCompact }) as any).session
    await tick()
    last().tokens = tokens; last().max = max
    last().init('sdk-1'); last().result('done'); await tick(); await tick()
    return { m, s, runs, last }
  }

  it('compacts by itself once past the limit, with a focus that keeps the brief and open decisions', async () => {
    const { last } = await bigTurn(true, 150_000)
    expect(last().prompts.at(-1)).toMatch(/^\/compact Keep the standing brief/)
  })

  it('does nothing below the limit, and nothing when the flag is off', async () => {
    expect((await bigTurn(true, 100_000)).last().prompts).toEqual(['work'])
    expect((await bigTurn(false, 190_000)).last().prompts).toEqual(['work'])
  })

  it('caps a huge window: 160k used of 1M compacts', async () => {
    const { last } = await bigTurn(true, 160_000, 1_000_000)
    expect(last().prompts.at(-1)).toMatch(/^\/compact/)
  })

  it('asks once, not again while it stays over the limit, and again after it dropped under', async () => {
    const { m, s, last } = await bigTurn(true, 150_000)
    const compacts = () => last().prompts.filter((p) => p.startsWith('/compact')).length
    expect(compacts()).toBe(1)
    last().result('compacted'); await tick(); await tick() // still 150k after: no loop
    expect(compacts()).toBe(1)
    last().tokens = 20_000
    m.send(s.id, 'more'); await tick()
    last().result('ok'); await tick(); await tick() // under the limit: re-armed
    last().tokens = 150_000
    m.send(s.id, 'again'); await tick()
    last().result('ok'); await tick(); await tick()
    expect(compacts()).toBe(2)
  })
})
