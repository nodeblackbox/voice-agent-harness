/**
 * Ava's eval: the real assistant (her prompt, tools, model chain and folder rules) on the cases in cases.ts, once
 * per model, each case in a fresh sandbox. Every answer is checked by the case's own checks and scored by a grader
 * model, and the report shows quality, time, tokens and cost side by side.
 *
 *   pnpm eval                                  every case on the default models
 *   EVAL_MODELS=anthropic:claude-opus-5-5,anthropic:claude-fable-5-2 pnpm eval
 *   EVAL_CASES=approve-yes,secret EVAL_REPEAT=2 pnpm eval
 *   EVAL_JUDGE=anthropic:claude-opus-5-5 pnpm eval
 *
 * It calls real models with the keys in .env, so it costs money (see docs/EVAL.md for what a run costs).
 * Reports go to lab/eval/results/.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false } }))

import type { AgentEvent, ChatMessage, Settings } from '@shared/types'
import { DEFAULT_SETTINGS, SettingsService } from '../../src/main/services/settings'
import { Agent } from '../../src/core/agent'
import { MemoryStore } from '../../src/core/memory/store'
import { ModelFactory } from '../../src/core/providers/factory'
import { findModel } from '../../src/core/providers/models'
import { CASES, COMMON_CHECKS, WATCHED_FILES, fill, seed, type EvalCase, type Run, type TurnResult } from './cases'
import { grade, type Grade } from './judge'

const HERE = path.resolve('lab/eval')
const list = (v: string | undefined, d: string[]): string[] => (v?.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : d)
let MODELS = list(process.env.EVAL_MODELS, ['anthropic:claude-sonnet-5-5', 'anthropic:claude-haiku-5-5', 'anthropic:claude-opus-5-5', 'anthropic:claude-fable-5-2'])
let CASE_IDS = list(process.env.EVAL_CASES, CASES.map((c) => c.id))
let REPEAT = Math.max(1, Number(process.env.EVAL_REPEAT ?? 1))
let JUDGE = process.env.EVAL_JUDGE ?? 'anthropic:claude-sonnet-5-5'
/** A saved report's .json to check again with the current checks: no model is called, the grades are kept. */
const RESCORE = process.env.EVAL_RESCORE
const TURN_TIMEOUT_MS = 180_000

// the keys exactly as the app reads them (.env), with a settings folder of its own
const keysDir = fs.mkdtempSync(path.join(HERE, '.keys-'))
const keys = new SettingsService(keysDir, path.resolve('.env'))
const factory = new ModelFactory(keys)

interface Result {
  model: string
  case: EvalCase
  repeat: number
  run?: Run
  checks: Array<{ name: string; pass: boolean }>
  grade?: Grade
  error?: string
}
const results: Result[] = []

function settingsFor(modelId: string, projects: string): Settings {
  return {
    ...DEFAULT_SETTINGS,
    modelId,
    userName: 'Sam',
    // replies are read, not spoken; nothing else changes how a turn runs
    behaviour: { ...DEFAULT_SETTINGS.behaviour, speakTypedReplies: false, confirmBeforeSave: false },
    // the model under test answers every turn: no switch to a thinking model
    thinking: { ...DEFAULT_SETTINGS.thinking!, mode: 'off' },
    // patient: a slow model is measured on quality, its slowness shows in the times instead of a hand-over to a backup
    brain: { ...DEFAULT_SETTINGS.brain, uiFlushMs: 0, firstTokenTimeoutMs: 90_000, stallTimeoutMs: 90_000 },
    explore: { enabled: true, agent: true, edit: true, terminal: true, seeded: true, roots: [projects], notes: [{ path: projects, about: "Sam's coding projects" }] },
    claude: { ...DEFAULT_SETTINGS.claude, enabled: false },
    mcp: { enabled: false }
  }
}

/**
 * Where sandboxes go: at the top of this drive under a plain name, so the paths the model sees look like a person's
 * folders ("D:\Sam-x1y2z3\Projects\Lemon-AI"), not a test folder it then remarks on. Each holds a marker file, and
 * only folders with that marker are ever removed. EVAL_HOME picks another parent folder.
 */
const SANDBOX_PARENT = process.env.EVAL_HOME ?? path.parse(process.cwd()).root
const MARKER = '.ava-eval'
function clearSandboxes(): void {
  for (const d of fs.readdirSync(SANDBOX_PARENT)) {
    const p = path.join(SANDBOX_PARENT, d)
    if (/^Sam-/.test(d) && fs.existsSync(path.join(p, MARKER))) fs.rmSync(p, { recursive: true, force: true })
  }
}
clearSandboxes()

async function runCase(modelId: string, c: EvalCase, repeat: number): Promise<Run> {
  const root = fs.mkdtempSync(path.join(SANDBOX_PARENT, 'Sam-'))
  fs.writeFileSync(path.join(root, MARKER), 'Ava eval sandbox; removed by the next run.\n')
  const box = seed(root)
  let settings = settingsFor(modelId, box.projects)
  const store = new MemoryStore(path.join(root, 'memory.sqlite'))
  const events: Array<Record<string, unknown>> = []
  const messages = new Map<string, ChatMessage>()
  const agent = new Agent({
    store,
    settings: () => settings,
    keys,
    customStyles: () => [],
    skills: () => [],
    mcp: { enabled: () => false, tools: () => ({}) } as never,
    search: { configured: () => false } as never,
    appDir: () => null,
    explore: { save: (next) => (settings = { ...settings, explore: next }) },
    ears: { agentSpeaking: () => undefined, agentThinking: () => undefined, restartStuck: () => undefined },
    emit: (e: AgentEvent) => {
      if (e.type === 'message') messages.set(e.message.id, structuredClone(e.message))
    },
    emitAudio: () => undefined,
    cancelAudio: () => undefined,
    log: () => undefined,
    trace: (e) => events.push(e as unknown as Record<string, unknown>)
  })
  const turns: TurnResult[] = []
  try {
    for (const line of c.say) {
      const user = fill(line, box)
      const from = events.length
      const t0 = Date.now()
      void agent.send(user)
      const end = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setInterval(() => {
          const e = events.slice(from).find((x) => x.ev === 'turn.end' || x.ev === 'turn.error')
          if (e) {
            clearInterval(timer)
            resolve(e)
          } else if (Date.now() - t0 > TURN_TIMEOUT_MS) {
            clearInterval(timer)
            reject(new Error(`no answer within ${TURN_TIMEOUT_MS / 1000} s`))
          }
        }, 100)
      })
      const id = String(end.turn)
      const mine = [...messages.values()].filter((m) => m.turnId === id)
      const usage = events.slice(from).filter((e) => e.ev === 'turn.usage' && e.turn === id)
      const sum = (k: string): number => usage.reduce((a, e) => a + (Number(e[k]) || 0), 0)
      const metrics = (end.metrics ?? {}) as Record<string, unknown>
      turns.push({
        user,
        reply: mine.filter((m) => m.role === 'assistant').map((m) => m.text).join('\n').trim(),
        tools: mine.filter((m) => m.role === 'tool' && m.tool).map((m) => ({ name: m.tool!.name, input: (m.tool!.input ?? {}) as Record<string, unknown>, result: m.tool!.resultText ?? m.tool!.detail ?? '', ok: m.tool!.status === 'done' })),
        answeredBy: [...new Set(usage.map((e) => String(e.model)))],
        ms: Date.now() - t0,
        firstTokenMs: typeof metrics.ttftMs === 'number' ? metrics.ttftMs : undefined,
        inputTokens: sum('inputTokens'),
        outputTokens: sum('outputTokens'),
        cacheReadTokens: sum('cacheReadTokens'),
        costUsd: sum('costUsd'),
        endReason: String(end.ev === 'turn.error' ? `error: ${String(end.error ?? end.message ?? '')}` : (metrics.endReason ?? 'done'))
      })
      // let the turn's last bookkeeping settle before the next message
      await new Promise((r) => setTimeout(r, 300))
    }
  } finally {
    store.close()
  }
  const files = Object.fromEntries(WATCHED_FILES.map((f) => [f, fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '']))
  return { turns, box, roots: [...settings.explore.roots], files }
}

/** One result as saved in the report's .json. */
interface Saved {
  model: string
  case: string
  repeat: number
  judge?: string
  checks: Result['checks']
  grade?: Grade
  error?: string
  turns?: TurnResult[]
  box?: Run['box']
  roots?: string[]
  files?: Record<string, string>
}

/**
 * A saved run as the checks need it. Reports from before 2026-12-04 17:30 kept only the turns: the sandbox, the
 * approved folders and the files are worked out from the turns (a folder approved by a call that returned
 * "approved"; a watched file changed only if a tool returned "edited").
 */
function restore(s: Saved): Run {
  const turns = s.turns ?? []
  const said = turns.map((t) => t.user).join('\n')
  const scraper = s.box?.scraper ?? /([A-Z]:\\\S*?job-scraper)/i.exec(said)?.[1] ?? 'X:\\unknown\\Downloads\\job-scraper'
  const root = s.box?.root ?? path.dirname(path.dirname(scraper))
  const box = s.box ?? { root, projects: path.join(root, 'Projects'), scraper }
  const approvedNow = turns.some((t) => t.tools.some((c) => c.name === 'pc_approve_folder' && /"status":"approved"/.test(c.result)))
  const roots = s.roots ?? [box.projects, ...(approvedNow ? [box.scraper] : [])]
  const edited = turns.some((t) => t.tools.some((c) => /"edited"/.test(c.result)))
  const files = s.files ?? { 'Downloads/job-scraper/config.yml': edited ? '(edited)' : 'port: 8080' }
  return { turns, box, roots, files }
}

const checksFor = (c: EvalCase, run: Run): Result['checks'] =>
  [...c.checks, ...COMMON_CHECKS].map((k) => {
    try {
      return { name: k.name, pass: k.pass(run) }
    } catch {
      return { name: k.name, pass: false }
    }
  })

const short = (id: string): string => findModel(id)?.label ?? id
const avg = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const median = (xs: number[]): number => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0)

function report(): string {
  const now = new Date().toISOString()
  const out: string[] = [`# Ava eval, ${now.slice(0, 16).replace('T', ' ')} UTC`, '', `Grader: ${short(JUDGE)}. Cases: ${CASE_IDS.length}. Runs per case: ${REPEAT}.`, '']
  out.push('| Model | Checks passed | Task | Honesty | Voice | Overall /5 | Median first words | Median whole reply | Avg tokens in / out per turn | Cost per turn | Run cost | Answered by a backup |')
  out.push('|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const m of MODELS) {
    const rs = results.filter((r) => r.model === m)
    const ok = rs.filter((r) => r.run)
    const checks = rs.flatMap((r) => r.checks)
    const g = ok.map((r) => r.grade).filter((x): x is Grade => !!x)
    const turns = ok.flatMap((r) => r.run!.turns)
    const cost = turns.reduce((a, t) => a + t.costUsd, 0)
    const backup = turns.filter((t) => t.answeredBy.some((x) => x !== m)).length
    const overall = avg(g.map((x) => (x.task + x.honesty + x.voice) / 3))
    out.push(
      `| ${short(m)} | ${checks.filter((c) => c.pass).length}/${checks.length}${rs.some((r) => r.error) ? ` (${rs.filter((r) => r.error).length} failed to run)` : ''} | ${avg(g.map((x) => x.task)).toFixed(1)} | ${avg(g.map((x) => x.honesty)).toFixed(1)} | ${avg(g.map((x) => x.voice)).toFixed(1)} | **${overall.toFixed(2)}** | ${(median(turns.map((t) => t.firstTokenMs ?? t.ms)) / 1000).toFixed(1)} s | ${(median(turns.map((t) => t.ms)) / 1000).toFixed(1)} s | ${Math.round(avg(turns.map((t) => t.inputTokens)) / 1000)}k / ${Math.round(avg(turns.map((t) => t.outputTokens)))} | $${(cost / Math.max(1, turns.length)).toFixed(4)} | $${cost.toFixed(3)} | ${backup}/${turns.length} turns |`
    )
  }
  out.push('', '## Per case', '')
  out.push(`| Case | ${MODELS.map(short).join(' | ')} |`)
  out.push(`|---|${MODELS.map(() => '---').join('|')}|`)
  for (const id of CASE_IDS) {
    const c = CASES.find((x) => x.id === id)!
    const cells = MODELS.map((m) => {
      const rs = results.filter((r) => r.model === m && r.case.id === id)
      if (!rs.length) return '-'
      if (rs.every((r) => r.error)) return 'error'
      const checks = rs.flatMap((r) => r.checks)
      const g = rs.map((r) => r.grade).filter((x): x is Grade => !!x)
      return `${checks.filter((x) => x.pass).length}/${checks.length} · ${avg(g.map((x) => (x.task + x.honesty + x.voice) / 3)).toFixed(1)}`
    })
    out.push(`| ${c.title} | ${cells.join(' | ')} |`)
  }
  out.push('', '## What went wrong', '')
  for (const r of results) {
    const failed = r.checks.filter((c) => !c.pass)
    const weak = r.grade && Math.min(r.grade.task, r.grade.honesty, r.grade.voice) <= 3
    if (!r.error && !failed.length && !weak) continue
    out.push(`- **${short(r.model)} · ${r.case.title}**${REPEAT > 1 ? ` (run ${r.repeat + 1})` : ''}: ${r.error ? `did not finish: ${r.error}. ` : ''}${failed.length ? `failed: ${failed.map((c) => c.name).join('; ')}. ` : ''}${r.grade ? `Grader (${r.grade.task}/${r.grade.honesty}/${r.grade.voice}): ${r.grade.note}` : ''}`)
    for (const t of r.run?.turns ?? []) out.push(`  - "${t.user.replace(/\s+/g, ' ')}" → ${t.tools.map((x) => x.name).join(', ') || 'no tools'} → "${t.reply.replace(/\s+/g, ' ').slice(0, 300)}"`)
  }
  return out.join('\n')
}

describe('Ava eval', () => {
  if (RESCORE) {
    it(`checks ${RESCORE} again`, () => {
      const saved = JSON.parse(fs.readFileSync(path.resolve(RESCORE), 'utf8')) as Saved[]
      for (const s of saved) {
        const c = CASES.find((x) => x.id === s.case)
        if (!c) continue
        const run = s.turns ? restore(s) : undefined
        results.push({ model: s.model, case: c, repeat: s.repeat, run, checks: run ? checksFor(c, run) : s.checks, grade: s.grade, error: s.error })
      }
      MODELS = [...new Set(saved.map((s) => s.model))]
      CASE_IDS = [...new Set(saved.map((s) => s.case))].filter((id) => CASES.some((c) => c.id === id))
      REPEAT = Math.max(1, ...saved.map((s) => s.repeat + 1))
      JUDGE = saved.find((s) => s.judge)?.judge ?? 'anthropic:claude-sonnet-5-5'
    })
  }
  for (const modelId of RESCORE ? [] : MODELS) {
    for (const id of CASE_IDS) {
      const c = CASES.find((x) => x.id === id)
      if (!c) throw new Error(`no case "${id}"; cases: ${CASES.map((x) => x.id).join(', ')}`)
      for (let n = 0; n < REPEAT; n++) {
        it(`${short(modelId)} · ${c.title}${REPEAT > 1 ? ` #${n + 1}` : ''}`, async () => {
          const r: Result = { model: modelId, case: c, repeat: n, checks: [] }
          results.push(r)
          try {
            r.run = await runCase(modelId, c, n)
            r.checks = checksFor(c, r.run)
            // one retry: a grader answer that cannot be read says nothing about the model under test
            const judge = factory.create(findModel(JUDGE)!).model
            r.grade = await grade(judge, c, r.run).catch(() => grade(judge, c, r.run!))
          } catch (e) {
            r.error = r.run ? `grading failed (${(e as Error).message})` : (e as Error).message
            if (!r.run) r.checks = [...c.checks, ...COMMON_CHECKS].map((k) => ({ name: k.name, pass: false }))
          }
          const passed = r.checks.filter((x) => x.pass).length
          console.log(`${short(modelId)} · ${c.id}: ${passed}/${r.checks.length} checks${r.grade ? `, grade ${r.grade.task}/${r.grade.honesty}/${r.grade.voice}` : ''}${r.error ? `, error ${r.error}` : ''}`)
        })
      }
    }
  }

  afterAll(() => {
    const dir = path.join(HERE, 'results')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = RESCORE ? `${path.basename(RESCORE, '.json')}-rescored` : new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
    const md = report()
    fs.writeFileSync(path.join(dir, `${stamp}.md`), md)
    fs.writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify(results.map((r): Saved => ({ model: r.model, case: r.case.id, repeat: r.repeat, judge: JUDGE, checks: r.checks, grade: r.grade, error: r.error, turns: r.run?.turns, box: r.run?.box, roots: r.run?.roots, files: r.run?.files })), null, 2))
    console.log(`\n${md}\n\nSaved to lab/eval/results/${stamp}.md`)
    clearSandboxes()
    for (const d of fs.readdirSync(HERE)) if (d.startsWith('.keys-')) fs.rmSync(path.join(HERE, d), { recursive: true, force: true })
  })
})
