import { stepCountIs, streamText, type LanguageModel, type ModelMessage, type SystemModelMessage, type ToolSet } from 'ai'
import type { BrainSettings, ModelInfo, SpeechSettings, StyleFormat, TurnMetrics } from '@shared/types'
import { MissingKeyError, type ModelFactory } from '../providers/factory'
import { estimateTokens, isRateLimit, isTooLarge, retryAfterMs, toolTokens } from '../providers/capacity'
import { costUsd } from '@shared/pricing'
import { SentenceChunker } from '../speech/chunker'
import type { SystemSection } from '../prompts/compose'
import { historyToolChars, toolGroupSizes } from './promptSize'
import { SpeakableFilter } from '../prompts/speakable'
import type { Speaker } from '../speech/speaker'
import { STEP_LIMIT_PHRASE, continuationFiller, fillerFor } from '../speech/fillers'
import { splitPlanNote } from './planNote'

export interface RunnerDeps {
  factory: ModelFactory
  model: ModelInfo
  /** Tried in order after the primary; duplicates and the primary itself are ignored. */
  fallbacks: ModelInfo[]
  /** A plain string, or stable + live parts so the stable part (and the tools before it) can be cached. */
  system: string | { stable: string; live: string; sections?: SystemSection[] }
  messages: ModelMessage[]
  tools: ToolSet
  maxSteps: number
  format: StyleFormat
  speaker: Speaker
  speech: SpeechSettings
  brain: BrainSettings
  fillerEnabled: boolean
  firstTokenTimeoutMs: number
  stallTimeoutMs: number
  toolStallTimeoutMs: number
  /** A longer (or shorter) allowance for one tool, e.g. the explorer, which works on a goal for many seconds. */
  toolStallMsFor?(toolName: string): number | undefined
  onDelta(text: string): void
  /** The model's thinking, as the provider summarises it (Claude: `display: summarized`). Shown, never spoken. */
  onThinking?(text: string): void
  onToolStart(id: string, name: string, input: unknown): void
  onToolEnd(id: string, name: string, ok: boolean, output: unknown, error?: string): void
  onCue(on: boolean): void
  onMetrics(m: TurnMetrics): void
  onNotice(text: string): void
  log(msg: string): void
  trace?(ev: string, data?: Record<string, unknown>): void
}

export interface RunnerResult {
  text: string
  aborted: boolean
  error?: string
  modelUsed: string
  hitStepLimit?: boolean
}

const status = (e: unknown): number | undefined => (e as { statusCode?: number })?.statusCode
const isTransient = (e: unknown): boolean => {
  const s = status(e)
  if (s !== undefined) return [408, 409, 429, 500, 502, 503, 504, 529].includes(s)
  const msg = String((e as Error)?.message ?? e).toLowerCase()
  return /timeout|timed out|econnreset|fetch failed|network|socket|overloaded|stall/.test(msg)
}
// a bad or revoked key for the provider itself, not a transient outage: retrying the same model is pointless, go straight to fallback
const isAuthError = (e: unknown): boolean => {
  const s = status(e)
  if (s === 401 || s === 403) return true
  const msg = String((e as Error)?.message ?? e).toLowerCase()
  return /invalid x-api-key|invalid api key|authentication_error|unauthorized/.test(msg)
}
/** The Anthropic workspace header names a workspace this key can't see: drop the header, the key itself is fine. */
export const isWorkspaceNotFound = (e: unknown): boolean => status(e) === 404 && /workspace .* not found/i.test(String((e as Error)?.message ?? e))
/** OpenAI reasoning models (GPT-5 family, o-series) reject or ignore temperature. */
const openaiReasoning = (info: ModelInfo): boolean => info.provider === 'openai' && (!!info.reasoning || /^(gpt-5|o\d)/.test(info.model))
/** Models that don't take a temperature: the OpenAI reasoning ones, and Claude 5 Sonnet, Opus and Fable (the AI SDK warns on every turn and drops it). */
export const noTemperature = (info: ModelInfo): boolean => openaiReasoning(info) || (info.provider === 'anthropic' && /^claude-(sonnet|opus|fable)-5/.test(info.model))

/** The model finished without a word (and without calling a tool): treated like a failure so the next model answers. */
export class EmptyReplyError extends Error {
  constructor(readonly outputTokens: number) {
    super(`empty reply${outputTokens ? ` (${outputTokens} output tokens, all spent thinking)` : ''}`)
  }
}

const describe = (e: unknown): string => {
  if (e instanceof MissingKeyError) return e.message
  const s = status(e)
  const msg = String((e as Error)?.message ?? e).split('\n')[0] ?? 'unknown error'
  return s ? `${s}: ${msg}` : msg
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

/**
 * Why a model in the chain didn't answer, in words fit for a toast and the "I couldn't get a reply" line.
 * `quiet` misses (a key already known to be refused) are not announced again: the user was told the first time.
 */
type Miss = { model: ModelInfo; why: string; quiet?: boolean }

type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]['providerOptions']>

const isFirstTokenTimeout = (e: unknown): boolean => /^timeout: no response/.test(String((e as Error)?.message ?? ''))

const seconds = (ms: number): string => `${Math.max(1, Math.round(ms / 1000))}s`

function missReason(e: unknown, info: ModelInfo): string {
  if (e instanceof MissingKeyError) return `has no API key (add one for ${info.providerLabel})`
  if (isAuthError(e)) return `rejected the API key (replace the ${info.providerLabel} key in Settings or .env)`
  if (e instanceof EmptyReplyError) return e.outputTokens ? `answered with nothing (it spent ${e.outputTokens} tokens thinking)` : 'answered with nothing'
  if (isTooLarge(e)) return `can't take a request this big`
  if (isRateLimit(e)) {
    const wait = retryAfterMs(e)
    return wait ? `is rate-limited for ${seconds(wait)}` : 'is rate-limited'
  }
  if (isFirstTokenTimeout(e)) return "isn't responding"
  const s = status(e)
  if (s && s >= 500) return `isn't responding (${describe(e)})`
  return `failed (${describe(e)})`
}

/**
 * What the model is told when its reply hit the output cap while it was still writing a tool's input: the AI SDK
 * drops that call without a word (and the loop stops), so the runner asks once more for just the missing call.
 */
export function cutNote(cut: string[], ran: string[]): string {
  const calls = cut.length > 1 ? 'those calls' : 'that call'
  return `[The app: your reply reached its length limit while you were writing the input for ${cut.join(' and ')}, so ${calls} never ran.${ran.length ? ` ${ran.join(' and ')} did run.` : ''} Make ${cut.length > 1 ? 'the missing calls' : 'the missing call'} now with a shorter input, then finish in one short sentence. Do not repeat anything you already said.]`
}
/** Spoken when even the second try ran out of room, so a task that was not sent is never passed over in silence. */
export const CUT_PHRASE = "I ran out of room before I could send that, so it hasn't gone. Ask me again and I'll keep it shorter."

/** Waits shorter than this are worth sitting through (the turn is still young); longer ones skip to the next model. */
const MAX_RATE_WAIT_MS = 2500

export class TurnRunner {
  private text = ''
  private startedAt = performance.now()
  private metrics: TurnMetrics = {}
  private lastFillerAt = Number.NEGATIVE_INFINITY

  private costUnknown = false

  constructor(private readonly deps: RunnerDeps) {}

  /**
   * The primary model, then each backup in order. A model is skipped up front when it already told us the request
   * is too big for it, or that it is rate-limited for longer than a short wait. A model that says nothing before
   * the first-token timeout is not retried (slow now means slow a second later); an overloaded or dropped
   * connection gets one same-model retry; a dead Groq key or a rate-limited one rotates to the next key.
   */
  async run(signal: AbortSignal): Promise<RunnerResult> {
    const chain = [this.deps.model, ...this.deps.fallbacks.filter((m, i, all) => m.id !== this.deps.model.id && all.findIndex((x) => x.id === m.id) === i)]
    const capacity = this.deps.factory.capacity
    const pool = this.deps.factory.groqPool
    const estimate = estimateTokens(this.requestChars(), Object.keys(this.deps.tools).length)
    {
      // what this request is made of, so a big prompt can be traced to the part that makes it big
      const sys = this.deps.system
      const stableChars = typeof sys === 'string' ? sys.length : sys.stable.length
      const liveChars = typeof sys === 'string' ? 0 : sys.live.length
      this.deps.trace?.('turn.context', {
        estimateTokens: estimate,
        stableChars,
        liveChars,
        historyChars: JSON.stringify(this.deps.messages).length,
        messages: this.deps.messages.length,
        tools: Object.keys(this.deps.tools).length,
        toolTokens: toolTokens(Object.keys(this.deps.tools).length),
        // the finer split: labelled blocks of the system prompt, tool definitions by family, tool traffic in the history
        ...(typeof sys === 'string' || !sys.sections ? {} : { sections: sys.sections.map((x) => ({ part: x.part, live: x.live, chars: x.chars })) }),
        toolGroups: toolGroupSizes(this.deps.tools),
        historyToolChars: historyToolChars(this.deps.messages)
      })
    }
    const misses: Miss[] = []
    // the latest miss the user hasn't been told about; announced as "X …, trying Y." when Y is actually tried
    let unannounced: Miss | null = null
    const miss = (m: Miss): void => {
      misses.push(m)
      if (!m.quiet) unannounced = m
    }
    let lastError: unknown

    for (let k = 0; k < chain.length; k++) {
      const info = chain[k]!
      if (signal.aborted) return { text: this.text, aborted: true, modelUsed: info.id }

      if (info.provider !== 'groq' && this.deps.factory.keyRejected?.(info)) {
        miss({ model: info, why: `has a rejected API key (replace the ${info.providerLabel} key in Settings or .env)`, quiet: true })
        this.deps.trace?.('turn.model_skipped', { model: info.id, reason: 'key_rejected' })
        continue
      }

      const ceiling = capacity?.ceiling(info.id)
      if (ceiling && estimate > ceiling) {
        miss({ model: info, why: `can't take a request this big (about ${estimate} tokens, its limit is ${ceiling})` })
        this.deps.trace?.('turn.model_skipped', { model: info.id, reason: 'too_large', estimate, ceiling })
        continue
      }
      const busyMs = info.provider === 'groq' ? pool.nextFreeInMs() : (capacity?.waitMs(info.id) ?? 0)
      if (busyMs > MAX_RATE_WAIT_MS) {
        miss({ model: info, why: `is rate-limited for another ${seconds(busyMs)}` })
        this.deps.trace?.('turn.model_skipped', { model: info.id, reason: 'rate_limited', waitMs: busyMs })
        continue
      }
      if (busyMs > 0) await sleep(busyMs, signal)
      if (unannounced) {
        const prev: Miss = unannounced
        this.deps.onNotice(`${prev.model.label} ${prev.why}, trying ${info.label}.`)
        unannounced = null
      }

      let retried = false
      let rotations = 0
      for (;;) {
        if (signal.aborted) return { text: this.text, aborted: true, modelUsed: info.id }
        if (k > 0 || retried || rotations > 0) this.deps.trace?.('turn.attempt', { reason: k > 0 ? 'fallback' : retried ? 'retry' : 'rotate', model: info.id })
        try {
          const outcome = await this.attempt(info, signal)
          capacity?.ok(info.id)
          return outcome
        } catch (e) {
          lastError = e
          if (signal.aborted) return { text: this.text, aborted: true, modelUsed: info.id }
          // Groq limits belong to each key (often a separate account), so the pool tracks those; the model keeps only its size ceiling
          capacity?.learn(info.id, e, info.provider !== 'groq')
          this.deps.log(`turn attempt (${k === 0 ? (retried ? 'retry' : 'primary') : 'fallback'}, ${info.id}) failed: ${describe(e)}`)
          this.deps.trace?.('turn.attempt_failed', { model: info.id, error: describe(e), transient: isTransient(e) })
          // words already spoken can't be taken back: never restart the answer on another model
          if (this.text.length > 0) return { text: this.text, aborted: false, error: describe(e), modelUsed: info.id }

          // a stale ANTHROPIC_WORKSPACE_ID: the key works without it, so retry this model once without the header
          if (isWorkspaceNotFound(e) && this.deps.factory.dropWorkspace?.(info) && !retried) {
            retried = true
            this.deps.onNotice(`${info.providerLabel} doesn't know the workspace in ANTHROPIC_WORKSPACE_ID; sending without it (remove it from .env).`)
            this.deps.trace?.('turn.workspace_dropped', { model: info.id })
            continue
          }
          const keys = info.provider === 'groq' ? pool.size() : 1
          if (info.provider === 'groq' && (isAuthError(e) || isRateLimit(e)) && rotations + 1 < keys && pool.hasUsable()) {
            rotations++ // the pool benched that key; the next one may be another account with its own limit
            continue
          }
          const rateWait = retryAfterMs(e)
          if (isRateLimit(e) && !retried && rateWait !== undefined && rateWait <= MAX_RATE_WAIT_MS) {
            retried = true
            await sleep(rateWait, signal)
            continue
          }
          if (isTransient(e) && !isRateLimit(e) && !isFirstTokenTimeout(e) && !retried) {
            retried = true
            if (this.deps.brain.retryBackoffMs > 0) await sleep(this.deps.brain.retryBackoffMs, signal)
            continue
          }
          if (isAuthError(e) && info.provider !== 'groq') this.deps.factory.rejectKey?.(info)
          miss({ model: info, why: missReason(e, info) })
          break
        }
      }
    }
    return { text: this.text, aborted: false, error: misses.length ? misses.map((m) => `${m.model.label} ${m.why}`).join('; ') : describe(lastError), modelUsed: this.deps.model.id }
  }

  private requestChars(): number {
    const system = typeof this.deps.system === 'string' ? this.deps.system.length : this.deps.system.stable.length + this.deps.system.live.length
    return system + JSON.stringify(this.deps.messages).length
  }

  /** The system prompt as the SDK takes it: the stable part marked as a cache breakpoint (tools + rules), the live part after it. */
  private systemFor(): string | SystemModelMessage[] {
    const s = this.deps.system
    if (typeof s === 'string') return s
    return [
      { role: 'system', content: s.stable, providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } },
      { role: 'system', content: s.live }
    ]
  }

  private providerOptions(info: ModelInfo): ProviderOptions | undefined {
    const groqEffort = this.deps.brain.groqReasoningEffort
    if (info.provider === 'groq' && info.reasoning && groqEffort !== 'default') return { groq: { reasoningEffort: groqEffort } }
    const openaiEffort = this.deps.brain.openaiReasoningEffort
    if (info.provider === 'openai' && info.reasoning && openaiEffort && openaiEffort !== 'default') return { openai: { reasoningEffort: openaiEffort } }
    const claudeEffort = this.deps.brain.claudeEffort
    // the Claude 5 family thinks on every turn and returns that thinking empty unless a summary is asked for
    if (info.provider === 'anthropic' && info.effort) return { anthropic: { thinking: { type: 'adaptive', display: 'summarized' }, ...(claudeEffort !== 'default' ? { effort: claudeEffort } : {}) } }
    return undefined
  }

  private async attempt(info: ModelInfo, outer: AbortSignal, resume?: { messages: ModelMessage[] }): Promise<RunnerResult> {
    const { model, key } = this.deps.factory.create(info)
    const inner = new AbortController()
    const signal = AbortSignal.any([outer, inner.signal])
    let stallReason = ''
    let timer: NodeJS.Timeout | null = null
    const arm = (ms: number, reason: string): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        stallReason = reason
        inner.abort()
      }, ms)
    }
    const disarm = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
    }

    // "Still looking." after a tool has been quiet for fillerAfterMs, once per tool call
    let continuation: NodeJS.Timeout | null = null
    const cancelContinuation = (): void => {
      if (continuation) clearTimeout(continuation)
      continuation = null
    }
    const scheduleContinuation = (toolName: string, delayMs: number): void => {
      cancelContinuation()
      continuation = setTimeout(() => {
        continuation = null
        if (signal.aborted || toolsInFlight === 0 || !this.deps.fillerEnabled) return
        const busy = this.deps.speaker.busyForMs()
        if (busy > 0) {
          scheduleContinuation(toolName, Math.max(200, busy))
          return
        }
        const text = continuationFiller()
        this.deps.trace?.('turn.filler', { kind: 'continuation', tool: toolName, text })
        this.deps.speaker.say(text, 'filler')
        this.lastFillerAt = performance.now()
      }, delayMs)
    }

    const chunker = new SentenceChunker(this.deps.speech.maxChars, this.deps.speech.firstMinWords)
    const filter = new SpeakableFilter(this.deps.format)
    let firstToken = false
    let firstSentence = false
    let toolsInFlight = 0
    let toolCalls = 0
    // text before and after a tool call arrive as separate steps: "…as a priority?" + "Echo issue saved" needs a space
    let afterTool = false
    let lastFinish: string | undefined
    // tool inputs being written (id -> tool), and calls that ran but whose result has not come back
    const writing = new Map<string, string>()
    const unanswered = new Map<string, string>()
    let cut: string[] = []
    let ranUnanswered: string[] = []
    let noteBuf = ''
    // the first sentences of each step, held until it is clear they are not the model's note to itself (planNote.ts)
    let planOpen = true
    let planBuf = ''
    const toolNames = Object.keys(this.deps.tools ?? {})
    const textBefore = this.text
    /** Text meant for the user: into the reply, the chat and the voice. */
    const speakText = (text: string): void => {
      let delta = text
      if (!delta) return
      // after a tool call the model starts a new thought: a new paragraph, not a run-on sentence
      if (afterTool && this.text.trim() && !/\n\s*$/.test(this.text)) delta = `\n\n${delta.replace(/^\s+/, '')}`
      afterTool = false
      this.text += delta
      this.deps.onDelta(delta)
      for (const sentence of chunker.feed(filter.feed(delta))) {
        if (!firstSentence) {
          firstSentence = true
          this.metrics.ttfsMs = Math.round(performance.now() - this.startedAt)
          this.deps.trace?.('turn.first_sentence', { ttfsMs: this.metrics.ttfsMs, chars: sentence.length })
        }
        this.deps.speaker.say(sentence)
      }
    }
    /** Decide on what the step has held back: notes to the thinking section, the rest spoken. */
    const releasePlan = (final: boolean): void => {
      if (!planOpen || !planBuf) return
      const split = splitPlanNote(planBuf, toolNames, final)
      if (split.wait) return
      planOpen = false
      planBuf = ''
      if (split.note) {
        this.deps.trace?.('turn.plan_note', { note: split.note, model: info.id })
        this.deps.onThinking?.(`${split.note}\n\n`)
      }
      speakText(split.rest)
    }
    const fallbackUsed = info.id !== this.deps.model.id

    try {
      arm(this.deps.firstTokenTimeoutMs, 'no response from the model')
      const result = streamText({
        model: model as LanguageModel,
        system: this.systemFor(),
        messages: resume?.messages ?? this.deps.messages,
        tools: this.deps.tools,
        stopWhen: stepCountIs(this.deps.maxSteps),
        abortSignal: signal,
        maxRetries: 0,
        temperature: noTemperature(info) ? undefined : this.deps.brain.temperature,
        // the cap is for what gets spoken; thinking and tool inputs get headroom on top (twice that after a cut)
        maxOutputTokens: this.deps.brain.maxTokens + (this.deps.brain.reserveTokens ?? 0) * (resume ? 2 : 1),
        providerOptions: this.providerOptions(info)
      })

      for await (const part of result.fullStream) {
        // the model is alive but not talking yet: thinking, or streaming a long tool input. Neither is a stall;
        // silent thinking gets the stall budget on top of the first-token budget, every visible delta re-arms
        if (!firstToken && (part.type === 'start-step' || part.type === 'reasoning-start')) arm(this.deps.firstTokenTimeoutMs + this.deps.stallTimeoutMs, 'no response from the model')
        else if (part.type === 'reasoning-delta' || part.type === 'tool-input-start' || part.type === 'tool-input-delta') arm(this.deps.stallTimeoutMs, 'the model stopped mid-answer')
        switch (part.type) {
          case 'reasoning-delta':
            if (part.text) this.deps.onThinking?.(part.text)
            break
          case 'tool-input-start':
            writing.set(part.id, part.toolName)
            break
          case 'text-delta': {
            if (!firstToken) {
              firstToken = true
              this.metrics.ttftMs = Math.round(performance.now() - this.startedAt)
              this.deps.trace?.('turn.first_token', { ttftMs: this.metrics.ttftMs, model: info.id })
            }
            let delta = part.text
            // the model sometimes parrots the app's bracketed bookkeeping ("[interrupted …]"); never speak it.
            // Only at the very start: text held back by the plan-note filter has started the reply already (without
            // that, every later piece lost its leading space: "onlysee", found by pnpm eval)
            if (!this.text.trim() && !planBuf.trim()) {
              noteBuf += delta
              const m = /^\s*\[[^\]]{0,200}\]\s*/.exec(noteBuf)
              if (m) {
                this.deps.trace?.('turn.note_echo', { note: m[0].trim() })
                delta = noteBuf.slice(m[0].length).trimStart()
                noteBuf = ''
              } else if (noteBuf.trimStart().startsWith('[') && noteBuf.length < 220 && !noteBuf.includes(']')) {
                arm(this.deps.stallTimeoutMs, 'the model stopped mid-answer')
                break
              } else {
                delta = noteBuf.trimStart()
                noteBuf = ''
              }
              if (!delta) {
                arm(this.deps.stallTimeoutMs, 'the model stopped mid-answer')
                break
              }
            }
            if (planOpen) {
              planBuf += delta
              releasePlan(false)
            } else speakText(delta)
            arm(this.deps.stallTimeoutMs, 'the model stopped mid-answer')
            break
          }
          case 'start-step':
            planOpen = true
            break
          case 'tool-call': {
            releasePlan(true)
            toolsInFlight++
            toolCalls++
            writing.delete(part.toolCallId)
            unanswered.set(part.toolCallId, part.toolName)
            this.deps.onToolStart(part.toolCallId, part.toolName, part.input)
            if (this.deps.fillerEnabled) {
              const now = performance.now()
              // flush whatever the model said before the call so the lead-in follows it immediately
              for (const s of chunker.flush()) this.deps.speaker.say(s)
              if (now - this.lastFillerAt >= this.deps.speech.fillerMinGapMs) {
                const filler = fillerFor(part.toolName)
                this.deps.trace?.('turn.filler', { kind: 'lead-in', tool: part.toolName, text: filler })
                this.deps.speaker.say(filler, 'filler')
                this.lastFillerAt = now
              }
              scheduleContinuation(part.toolName, this.deps.speech.fillerAfterMs)
            }
            this.deps.onCue(true)
            arm(this.deps.toolStallMsFor?.(part.toolName) ?? this.deps.toolStallTimeoutMs, `the ${part.toolName} tool took too long`)
            break
          }
          case 'tool-result': {
            afterTool = true
            toolsInFlight = Math.max(0, toolsInFlight - 1)
            unanswered.delete(part.toolCallId)
            this.deps.onToolEnd(part.toolCallId, part.toolName, true, part.output)
            if (toolsInFlight === 0) {
              this.deps.onCue(false)
              cancelContinuation()
            }
            arm(this.deps.stallTimeoutMs, 'the model stopped after a tool call')
            break
          }
          case 'tool-error': {
            afterTool = true
            toolsInFlight = Math.max(0, toolsInFlight - 1)
            unanswered.delete(part.toolCallId)
            this.deps.onToolEnd(part.toolCallId, part.toolName, false, undefined, describe(part.error))
            if (toolsInFlight === 0) {
              this.deps.onCue(false)
              cancelContinuation()
            }
            arm(this.deps.stallTimeoutMs, 'the model stopped after a tool error')
            break
          }
          case 'finish-step': {
            releasePlan(true)
            this.metrics.steps = (this.metrics.steps ?? 0) + 1
            lastFinish = part.finishReason
            const u = part.usage as
              | {
                  inputTokens?: number | { total?: number }
                  outputTokens?: number | { total?: number }
                  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number }
                  outputTokenDetails?: { reasoningTokens?: number }
                }
              | undefined
            const total = (v: number | { total?: number } | undefined): number => (typeof v === 'number' ? v : (v?.total ?? 0))
            const step = {
              inputTokens: total(u?.inputTokens),
              outputTokens: total(u?.outputTokens),
              cacheReadTokens: u?.inputTokenDetails?.cacheReadTokens ?? 0,
              cacheWriteTokens: u?.inputTokenDetails?.cacheWriteTokens ?? 0
            }
            const cost = costUsd(info.id, step)
            const mt = this.metrics
            mt.inputTokens = (mt.inputTokens ?? 0) + step.inputTokens
            mt.outputTokens = (mt.outputTokens ?? 0) + step.outputTokens
            mt.cacheReadTokens = (mt.cacheReadTokens ?? 0) + step.cacheReadTokens
            mt.cacheWriteTokens = (mt.cacheWriteTokens ?? 0) + step.cacheWriteTokens
            // a step on a model with no known price leaves the turn's cost unknown rather than too low
            if (cost === undefined) this.costUnknown = true
            else mt.costUsd = (mt.costUsd ?? 0) + cost
            if (this.costUnknown) delete mt.costUsd
            this.deps.trace?.('turn.usage', {
              step: mt.steps,
              model: info.id,
              ...step,
              reasoningTokens: u?.outputTokenDetails?.reasoningTokens ?? 0,
              costUsd: cost,
              finish: part.finishReason
            })
            if (part.finishReason === 'length') {
              // the output cap: a tool input still being written is dropped by the SDK, and so are the results of
              // the calls that did run in this step. Close those (they ran) and remember what never did.
              cut = [...writing.values()]
              ranUnanswered = [...unanswered.values()]
              for (const [id, name] of unanswered) this.deps.onToolEnd(id, name, true, { status: 'ran', note: 'It ran; its result was not read back because the reply hit its length limit.' })
              unanswered.clear()
              writing.clear()
              toolsInFlight = 0
              this.deps.onCue(false)
              cancelContinuation()
              this.deps.trace?.('turn.length_limit', { model: info.id, cutTools: cut, ranTools: ranUnanswered, chars: this.text.length, outputTokens: step.outputTokens, retry: !!resume })
            }
            break
          }
          case 'error':
            throw part.error
          case 'abort':
            break
          default:
            break
        }
      }
      disarm()
      cancelContinuation()
      if (inner.signal.aborted && !outer.aborted) throw new Error(`stall: ${stallReason}`)
      releasePlan(true)
      if (noteBuf && !this.text.trim()) {
        // an unterminated "[" run at the very start: it was text after all
        this.text += noteBuf
        this.deps.onDelta(noteBuf)
        chunker.feed(filter.feed(noteBuf))
        noteBuf = ''
      }
      for (const s of chunker.flush()) this.deps.speaker.say(s)
      if (cut.length && !outer.aborted) {
        if (!resume) {
          // once more, for the call that was lost: what was said so far, then the note
          const said = this.text.slice(textBefore.length).trim()
          const messages: ModelMessage[] = [...this.deps.messages, ...(said ? [{ role: 'assistant' as const, content: said }] : []), { role: 'user' as const, content: cutNote(cut, ranUnanswered) }]
          if (this.text.trim() && !/\n\s*$/.test(this.text)) {
            this.text += '\n\n'
            this.deps.onDelta('\n\n')
          }
          return await this.attempt(info, outer, { messages })
        }
        this.deps.onNotice(`The reply ran out of room before it could call ${cut.join(' and ')}; nothing was sent.`)
        const line = `${this.text.trim() ? '\n\n' : ''}${CUT_PHRASE}`
        this.text += line
        this.deps.onDelta(line)
        this.deps.speaker.say(CUT_PHRASE)
      }
      // nothing said and nothing done: a silent reply is a failure, not an answer (the next model gets the turn).
      // After a tool call it stays this model's turn: retrying elsewhere would run the tool twice.
      if (!this.text.trim() && toolCalls === 0 && !outer.aborted) throw new EmptyReplyError(this.metrics.outputTokens ?? 0)
      let hitStepLimit = false
      if (lastFinish === 'tool-calls' && (this.metrics.steps ?? 0) >= this.deps.maxSteps) {
        // the model still wanted tools when the round cap hit: say so only if it said nothing else
        hitStepLimit = true
        this.deps.trace?.('turn.step_limit', { steps: this.metrics.steps, maxSteps: this.deps.maxSteps, spoke: this.text.length > 0 })
        if (!this.text.trim()) {
          this.text += STEP_LIMIT_PHRASE
          this.deps.onDelta(STEP_LIMIT_PHRASE)
          this.deps.speaker.say(STEP_LIMIT_PHRASE)
        }
      }
      if (info.provider === 'groq') this.deps.factory.groqPool.report(key, 200)
      this.metrics.totalMs = Math.round(performance.now() - this.startedAt)
      this.metrics.model = info.id
      if (fallbackUsed) this.metrics.fallbackUsed = true
      if (hitStepLimit) this.metrics.hitStepLimit = true
      this.deps.onMetrics(this.metrics)
      return { text: this.text, aborted: outer.aborted, modelUsed: info.id, hitStepLimit }
    } catch (e) {
      disarm()
      cancelContinuation()
      this.deps.onCue(false)
      if (info.provider === 'groq') {
        const s = status(e)
        if (s) this.deps.factory.groqPool.report(key, s, retryAfterMs(e))
      }
      if (outer.aborted) return { text: this.text, aborted: true, modelUsed: info.id }
      if (inner.signal.aborted) {
        this.deps.trace?.('turn.stall', { reason: stallReason, model: info.id, chars: this.text.length })
        if (this.text.length > textBefore.length) {
          for (const s of chunker.flush()) this.deps.speaker.say(s)
          this.deps.onNotice(`Response cut short: ${stallReason}.`)
          this.metrics.model = info.id
          this.metrics.stallReason = stallReason
          if (fallbackUsed) this.metrics.fallbackUsed = true
          this.deps.onMetrics(this.metrics)
          return { text: this.text, aborted: false, error: stallReason, modelUsed: info.id }
        }
        throw new Error(`timeout: ${stallReason}`)
      }
      throw e
    }
  }
}
