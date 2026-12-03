/**
 * Lab 08: does a session honour `effort` at start, and do setModel / applyFlagSettings({ effortLevel }) switch a
 * live run? A Bash call each turn exposes CLAUDE_EFFORT; modelUsage on each result says which model answered.
 * Run: pnpm tsx lab/claude-sdk/08-model-effort.ts
 */
import { query } from '@anthropic-ai/claude-agent-sdk'
import { freshWorkspace, inputStream } from './_common'

const cwd = freshWorkspace('08-model-effort')
const input = inputStream()
const q = query({
  prompt: input as never,
  options: { cwd, model: 'haiku', effort: 'low', settingSources: [], permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true } as never,
})

const ask = 'Run exactly this shell command and reply with only its output: echo effort=$CLAUDE_EFFORT'
input.push(ask)
let turn = 0
for await (const m of q as AsyncIterable<any>) {
  if (m.type === 'system' && m.subtype === 'init') console.log('init model:', m.model)
  if (m.type === 'result') {
    turn++
    console.log(`turn ${turn}: models=${Object.keys(m.modelUsage ?? {}).join(',')} reply=${JSON.stringify(String(m.result).trim().slice(0, 80))}`)
    if (turn === 1) {
      await q.setModel('sonnet')
      await q.applyFlagSettings({ effortLevel: 'high' })
      input.push(ask)
    } else {
      input.close()
      q.close()
      break
    }
  }
}
