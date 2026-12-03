/**
 * Lab 10: what the CLI's /usage data holds for this login (plan windows, today's cost), without sending a prompt.
 * Run: npx tsx lab/claude-sdk/10-usage.ts
 */
import { query } from '@anthropic-ai/claude-agent-sdk'
import { sessionEnv } from '../../src/core/claude/sdk'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const WORKSPACE = path.join(os.tmpdir(), 'voice-agent-lab')

async function main() {
  fs.mkdirSync(WORKSPACE, { recursive: true })
  const idle = { async *[Symbol.asyncIterator]() { await new Promise(() => {}) } }
  const q = query({ prompt: idle as never, options: { cwd: WORKSPACE, env: sessionEnv(), settingSources: [] } })
  try {
    const t0 = Date.now()
    const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
    console.log(`${Date.now() - t0} ms`)
    const { session, ...rest } = u as unknown as Record<string, unknown>
    console.log(JSON.stringify({ ...rest, session: session && Object.keys(session as object) }, null, 2))
  } finally {
    q.close()
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
