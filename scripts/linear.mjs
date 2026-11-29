#!/usr/bin/env node
// Talk to the running Voice Agent app's Linear bridge (src/core/linear/bridge.ts). The Linear key stays in the app;
// this script only holds the bridge's per-launch token, read from the app's data folder.
//
//   node scripts/linear.mjs --health
//   node scripts/linear.mjs board_overview
//   node scripts/linear.mjs find_issues '{"priority":["urgent","high"],"limit":10}'
//   node scripts/linear.mjs linear_update_issue '{"id":"EVI-12","status":"in progress"}'
//
// The tool name may leave out the "linear_" prefix. Data folder: $VA_USER_DATA, else %APPDATA%\Voice Agent
// (or voice-agent-harness). Prints the tool's result as JSON; on any problem prints the exact error and exits 1.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FILE = 'linear-bridge.json'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function findInfo() {
  const base = process.env.APPDATA || path.join(os.homedir(), '.config')
  const dirs = [process.env.VA_USER_DATA, path.join(base, 'Voice Agent'), path.join(base, 'voice-agent-harness')].filter(Boolean)
  for (const d of dirs) {
    const f = path.join(d, FILE)
    if (fs.existsSync(f)) return { file: f, info: JSON.parse(fs.readFileSync(f, 'utf8')) }
  }
  fail(`No ${FILE} in ${dirs.join(' or ')}. The Voice Agent app is not running (or has no bridge). Start it, or set VA_USER_DATA.`)
}

async function call(info, method, route, body) {
  let res
  try {
    res = await fetch(`http://127.0.0.1:${info.port}${route}`, {
      method,
      headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (e) {
    fail(`Could not reach the bridge on port ${info.port}: ${e.message}. The app may have closed; start it again.`)
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) fail(`Bridge said ${res.status}: ${json.error ?? 'no message'}`)
  return json
}

const [, , first, rawArgs] = process.argv
if (!first) fail('Usage: node scripts/linear.mjs <tool> [\'{"json":"args"}\']   |   --health')
const { info } = findInfo()

if (first === '--health' || first === '--list') {
  console.log(JSON.stringify(await call(info, 'GET', '/health'), null, 2))
} else {
  let args = {}
  if (rawArgs) {
    try {
      args = JSON.parse(rawArgs)
    } catch (e) {
      fail(`The arguments are not valid JSON: ${e.message}`)
    }
  }
  const tool = first.startsWith('linear_') ? first : `linear_${first}`
  const out = await call(info, 'POST', '/call', { tool, args })
  console.log(JSON.stringify(out.result, null, 2))
  if (out.result && typeof out.result === 'object' && 'error' in out.result) process.exit(1)
}
