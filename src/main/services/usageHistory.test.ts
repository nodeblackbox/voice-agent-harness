import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { usageHistory } from './usageHistory'

let dir: string
const line = (t: string, input: number): string =>
  JSON.stringify({ t, ev: 'turn.end', sid: 's', metrics: { model: 'anthropic:claude-haiku-5-5', inputTokens: input, cacheReadTokens: 0, outputTokens: 10, costUsd: 0.001 } }) + '\n'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'va-usage-'))
  mkdirSync(join(dir, 'sessions'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('usageHistory', () => {
  it('adds up each session file, skips ones without replies, and notices new lines', () => {
    writeFileSync(join(dir, 'sessions', 'b.jsonl'), line('2026-11-29T10:00:00Z', 20_000) + '{"t":"x","ev":"turn.end", broken\n')
    writeFileSync(join(dir, 'sessions', 'a.jsonl'), line('2026-11-28T10:00:00Z', 10_000))
    writeFileSync(join(dir, 'sessions', 'quiet.jsonl'), JSON.stringify({ t: '2026-11-29T11:00:00Z', ev: 'session.start' }) + '\n')
    expect(usageHistory(dir).map((s) => [s.sid, s.turns, s.inputTokens])).toEqual([
      ['a', 1, 10_000],
      ['b', 1, 20_000]
    ])
    appendFileSync(join(dir, 'sessions', 'a.jsonl'), line('2026-11-28T10:05:00Z', 12_000))
    expect(usageHistory(dir)[0]).toMatchObject({ sid: 'a', turns: 2, inputTokens: 22_000 })
  })

  it('is empty when there is no logs folder', () => {
    expect(usageHistory(join(dir, 'missing'))).toEqual([])
    expect(usageHistory('')).toEqual([])
  })
})
