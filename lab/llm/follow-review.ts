// What would the follow-through reviewer say about a session's last reply? Runs the real prompt on a real model.
// VA_USER_DATA=<app data folder> pnpm tsx --tsconfig tsconfig.node.json lab/llm/follow-review.ts "<session name>" "<what the user asked>" [model]
// Prints the verdict only; nothing is sent to any session.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateText } from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { FOLLOW_SYSTEM, followPrompt, parseVerdict } from '../../src/core/claude/followup'

const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]))
const [name = '', ask = '', id = 'claude-sonnet-5-5'] = process.argv.slice(2)
const dir = process.env.VA_USER_DATA
if (!dir || !name || !ask) {
  console.log('usage: VA_USER_DATA=<folder> tsx lab/llm/follow-review.ts "<session name>" "<what the user asked>" [model]')
  process.exit(1)
}
const sessions = JSON.parse(readFileSync(join(dir, 'claude-sessions.json'), 'utf8')) as Array<{ id: string; name: string; lastSummary: string }>
const s = sessions.find((x) => x.name.toLowerCase().includes(name.toLowerCase()))
if (!s) {
  console.log(`no session matching "${name}"`)
  process.exit(1)
}
const headers = env.ANTHROPIC_WORKSPACE_ID ? { 'anthropic-workspace-id': env.ANTHROPIC_WORKSPACE_ID } : undefined
const model = createAnthropic({ apiKey: env.ANTHROPIC_API_KEY, headers })(id)
const prompt = followPrompt({ job: { id: 'lab', sessionId: s.id, session: s.name, ask, task: ask, from: 'assistant', startedAt: 0, steps: [] }, summary: s.lastSummary })
const t0 = performance.now()
const out = await generateText({ model, system: FOLLOW_SYSTEM, prompt, maxOutputTokens: 1500, temperature: 0 })
console.log(`${s.name} · ${id} · ${Math.round(performance.now() - t0)} ms · ${out.usage.inputTokens} in / ${out.usage.outputTokens} out`)
console.log(JSON.stringify(parseVerdict(out.text) ?? { unparsed: out.text.slice(0, 400) }, null, 2))
process.exit(0)
