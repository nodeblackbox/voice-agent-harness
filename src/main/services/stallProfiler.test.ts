import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROFILE_STALL_MS, startStallProfiler } from './stallProfiler'

function spin(ms: number): number {
  let x = 0
  const end = Date.now() + ms
  while (Date.now() < end) x += Math.sqrt(x + 1)
  return x
}

describe('startStallProfiler', () => {
  it('saves a CPU profile covering a stall, and nothing for a quiet second', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'va-prof-'))
    const logs: string[] = []
    const p = startStallProfiler(dir, (m) => logs.push(m))
    await new Promise((r) => setTimeout(r, 50))
    p.onSecond(40)
    spin(PROFILE_STALL_MS + 100)
    p.onSecond(PROFILE_STALL_MS + 100)
    await new Promise((r) => setTimeout(r, 300))
    p.stop()
    const files = readdirSync(dir).filter((f) => f.endsWith('.cpuprofile'))
    expect(files).toHaveLength(1)
    const prof = JSON.parse(readFileSync(join(dir, files[0] ?? ''), 'utf8')) as { nodes: { callFrame: { functionName: string } }[] }
    expect(prof.nodes.some((n) => n.callFrame.functionName === 'spin')).toBe(true)
    expect(logs[0]).toMatch(/CPU profile saved/)
  }, 10_000)
})
