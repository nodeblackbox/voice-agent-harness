import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dailyUsage, parseLine, summarise } from './usage'

const NOW = new Date(2026, 11, 3, 15, 30).getTime()
const at = (h: number, day = 3) => new Date(2026, 11, day, h, 10).toISOString()
const line = (o: { id: string; ts: string; model?: string; out?: number; inp?: number; read?: number; session?: string; cwd?: string }) =>
  JSON.stringify({
    type: 'assistant', timestamp: o.ts, sessionId: o.session ?? 's1', cwd: o.cwd ?? 'D:\\Downloads\\VoiceAiChatBot',
    message: { id: o.id, model: o.model ?? 'claude-opus-5-5', usage: { input_tokens: o.inp ?? 2, cache_creation_input_tokens: 100, cache_read_input_tokens: o.read ?? 1000, output_tokens: o.out ?? 50 } }
  })

describe('parseLine', () => {
  it('reads a model reply with its tokens and project', () => {
    expect(parseLine(line({ id: 'm1', ts: at(14), out: 557, inp: 2, read: 29310 }))).toMatchObject({
      id: 'm1', model: 'claude-opus-5-5', project: 'VoiceAiChatBot', output: 557, input: 2 + 100 + 29310, cacheRead: 29310
    })
  })
  it('skips user lines, broken JSON and the CLI placeholder replies', () => {
    expect(parseLine(JSON.stringify({ type: 'user', message: { content: 'hi' } }))).toBeNull()
    expect(parseLine('{"type":"assistant","usage":')).toBeNull()
    expect(parseLine(line({ id: 'x', ts: at(14), model: '<synthetic>' }))).toBeNull()
  })
})

describe('summarise', () => {
  it('counts each reply once, only today, by model, project and hour', () => {
    const recs = [
      line({ id: 'a', ts: at(9), out: 100 }),
      line({ id: 'a', ts: at(9), out: 100 }), // the same reply, a second content block
      line({ id: 'b', ts: at(14), out: 300, model: 'claude-sonnet-5-5', session: 's2', cwd: '/home/me/job-scraper' }),
      line({ id: 'c', ts: at(14, 2), out: 999 }) // yesterday
    ].map(parseLine).filter((r) => r !== null)
    const u = summarise(recs, NOW)
    expect(u).toMatchObject({ day: '2026-12-03', replies: 2, sessions: 2, output: 400 })
    expect(u.byModel.map((m) => m.model)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5'])
    expect(u.byProject.map((p) => p.project)).toEqual(['job-scraper', 'VoiceAiChatBot'])
    expect(u.hours[9]).toBe(1)
    expect(u.hours[14]).toBe(1)
  })
})

describe('dailyUsage', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  it('reads today\'s transcripts, subagents included, and leaves older files alone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'va-usage-'))
    mkdirSync(join(dir, 'proj', 'sess', 'subagents'), { recursive: true })
    writeFileSync(join(dir, 'proj', 'a.jsonl'), [line({ id: '1', ts: at(10) }), '{"type":"user"}'].join('\n'))
    writeFileSync(join(dir, 'proj', 'sess', 'subagents', 'agent-1.jsonl'), line({ id: '2', ts: at(11) }))
    const old = join(dir, 'proj', 'old.jsonl')
    writeFileSync(old, line({ id: '3', ts: at(12) }))
    const yesterday = new Date(2026, 11, 2, 12).getTime() / 1000
    utimesSync(old, yesterday, yesterday)
    const touch = NOW / 1000
    utimesSync(join(dir, 'proj', 'a.jsonl'), touch, touch)
    utimesSync(join(dir, 'proj', 'sess', 'subagents', 'agent-1.jsonl'), touch, touch)
    expect(await dailyUsage(dir, NOW)).toMatchObject({ replies: 2 })
  })
})
