import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { ClaudeSettings, KeyName, KeyStatus, PromptStyle, Provider, Settings, Skill, VoiceSettings } from '@shared/types'
import { CC_MODES } from '@shared/claude'
import { CLOUD_TTS_PROVIDERS, QWEN_DEFAULT_HOST, QWEN_HOST_ENV, TTS_PROVIDERS } from '@shared/tts'
import { defaultTuning, sanitizeTuning, stripTuningDefaults, type TuningMigration } from '@shared/tuning'
import { DEFAULT_FALLBACK_MODEL_ID, DEFAULT_MODEL_ID, OLD_FALLBACK_MODEL_IDS } from '@core/providers/models'
import { DEFAULT_STYLE_ID } from '@core/prompts/styles'
import { mergeSkills } from '@core/prompts/skills'
import type { KeySource } from '@core/providers/keys'
import { log } from './log'

export const DEFAULT_SETTINGS: Settings = {
  modelId: DEFAULT_MODEL_ID,
  fallbackModelId: DEFAULT_FALLBACK_MODEL_ID,
  mode: 'ask',
  styleId: DEFAULT_STYLE_ID,
  projectId: 'global',
  agentName: 'Ava',
  userName: 'the user',
  aboutUser: '',
  voice: { engine: 'edge', voice: 'en-US-AvaNeural', kokoroVoice: 'af_heart', pocketVoice: 'cosette', pocketServer: '', rate: 0, pitch: 0, cloud: {}, expressive: false, proxy: { url: '', edge: false, cloud: false, list: '', auto: true } },
  audio: {},
  ...defaultTuning(),
  stt: { model: 'nemo-parakeet-tdt-0.6b-v2', device: 'hybrid', pythonPath: '' },
  behaviour: { theme: 'dark', confirmBeforeSave: false, fillerBeforeTools: true, loadingSound: true, speakTypedReplies: true, listenOnLaunch: false },
  location: { mode: 'manual', manual: '' },
  searxng: { url: 'http://127.0.0.1:8888', autostart: false },
  mcp: { enabled: true },
  // workspaceRoot '' = filled at construction from SettingsOptions.defaultWorkspaceRoot (the main process passes a Documents folder)
  thinking: { mode: 'auto', model: '', effort: 'high', sound: 'heartbeat' },
  claude: { enabled: false, workspaceRoot: '', model: '', effort: 'medium', planModel: '', handoff: { enabled: true, model: '', turns: 12 }, followUp: { mode: 'auto', model: '' }, maxSessions: 8, usageEveryMin: 15, defaultMode: 'auto', limitChosen: true },
  // roots [] and seeded false = the main process adds the first-run folders once (see seedExploreRoots)
  explore: { enabled: true, roots: [], agent: true, edit: true, terminal: true, seeded: false }
}

export interface SettingsOptions {
  /** Where Claude Code session folders go when the user has not chosen one. Default: <userData>/workspaces. */
  defaultWorkspaceRoot?: string
}

export type KeyedProvider = KeyName

const ENV_KEYS: Record<KeyedProvider, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  groq: ['GROQ_KEYS', 'GROQ_API_KEY'],
  google: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  xai: ['XAI_API_KEY', 'GROK_API_KEY'],
  elevenlabs: TTS_PROVIDERS.elevenlabs.envKeys,
  fish: TTS_PROVIDERS.fish.envKeys,
  inworld: TTS_PROVIDERS.inworld.envKeys,
  qwen: TTS_PROVIDERS.qwen.envKeys,
  typesafe: ['TYPESAFE_API_KEY']
}

function deepMerge<T>(base: T, patch: Partial<T>): T {
  const out = { ...base } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch ?? {})) {
    const cur = out[k]
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) {
      out[k] = deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>)
    } else if (v !== undefined) out[k] = v
  }
  return out as T
}

function parseDotEnv(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  const out: Record<string, string> = {}
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1)
    out[key] = val
  }
  return out
}

export class SettingsService implements KeySource {
  private settings: Settings
  private keys: Partial<Record<KeyedProvider, string[]>> = {}
  private customStyles: PromptStyle[] = []
  private storedSkills: Skill[] = []
  private readonly settingsPath: string
  private readonly keysPath: string
  private readonly stylesPath: string
  private readonly skillsPath: string
  private env: Record<string, string>
  private listeners = new Set<(s: Settings) => void>()
  /** Superseded tuning defaults replaced at load (empty after the first save rewrites the file). */
  readonly migrations: TuningMigration[]

  constructor(
    private readonly userData: string,
    dotEnvPath: string,
    opts: SettingsOptions = {}
  ) {
    mkdirSync(userData, { recursive: true })
    this.settingsPath = join(userData, 'settings.json')
    this.keysPath = join(userData, 'keys.json')
    this.stylesPath = join(userData, 'styles.json')
    this.skillsPath = join(userData, 'skills.json')
    // the project's .env wins over inherited shell/system variables, which tend to hold stale keys
    this.env = { ...process.env, ...parseDotEnv(dotEnvPath) } as Record<string, string>
    const stored = this.readJson<Partial<Settings>>(this.settingsPath, {})
    // tuning groups: unknown keys dropped, values clamped, superseded defaults replaced by current ones
    const migrated: TuningMigration[] = []
    const tuning = sanitizeTuning(stored, (m) => migrated.push(m))
    this.settings = deepMerge(DEFAULT_SETTINGS, { ...stored, ...tuning })
    // older builds stored the rate as a multiplier (1.0 = normal); it is now an offset, and the slider tops out at +0.5
    if (this.settings.voice.rate > 0.5) this.settings.voice = { ...this.settings.voice, rate: Math.min(0.5, this.settings.voice.rate - 1) }
    // Claude sessions: the old "ask before shell commands" switch became per-session modes; asking was the
    // annoying default, so older settings start in Auto (no prompts, still fenced to the session's folder)
    const cc = this.settings.claude as ClaudeSettings & { approveShell?: boolean }
    if (!CC_MODES.includes(cc.defaultMode)) cc.defaultMode = 'auto'
    delete cc.approveShell
    // 4 was the fixed limit before there was a setting for it, so a stored 4 was never chosen
    if (!cc.limitChosen && cc.maxSessions === 4) cc.maxSessions = DEFAULT_SETTINGS.claude.maxSessions
    cc.maxSessions = Math.min(24, Math.max(1, Math.round(Number(cc.maxSessions) || DEFAULT_SETTINGS.claude.maxSessions)))
    cc.limitChosen = true
    // the old default backup (GPT-OSS 20B on Groq's free tier, 8k tokens a minute) can't take a voice turn, which runs
    // 10k+ tokens once Claude sessions are on; a stored old default was never chosen, so it moves to Claude Haiku 5.5
    if (OLD_FALLBACK_MODEL_IDS.includes(this.settings.fallbackModelId)) this.settings.fallbackModelId = DEFAULT_FALLBACK_MODEL_ID
    // a stored root always wins; only an empty one (fresh install, or a cleared field) takes the machine default
    if (!this.settings.claude.workspaceRoot) this.settings.claude = { ...this.settings.claude, workspaceRoot: opts.defaultWorkspaceRoot ?? join(userData, 'workspaces') }
    this.settings.voice = this.voiceEnvDefaults(this.settings.voice)
    this.migrations = migrated
    this.customStyles = this.readJson<PromptStyle[]>(this.stylesPath, [])
    this.storedSkills = this.readJson<Skill[]>(this.skillsPath, [])
    this.loadKeys()
  }

  /** Hosted-voice choices and the proxy URL left empty in Settings take the .env values (ELEVENLABS_VOICE_ID, TTS_PROXY …). */
  private voiceEnvDefaults(v: VoiceSettings): VoiceSettings {
    const cloud = { ...v.cloud }
    for (const p of CLOUD_TTS_PROVIDERS) {
      const info = TTS_PROVIDERS[p]
      const cur = cloud[p] ?? {}
      const next = {
        voice: cur.voice?.trim() || this.env[info.envVoice]?.trim() || '',
        model: cur.model?.trim() || this.env[info.envModel]?.trim() || '',
        instruction: cur.instruction?.trim() || (info.envInstruction ? this.env[info.envInstruction]?.trim() : '') || ''
      }
      if (next.voice || next.model || next.instruction) cloud[p] = next
    }
    const proxy = { auto: true, ...v.proxy, list: v.proxy?.list ?? '', url: v.proxy?.url?.trim() || this.env.TTS_PROXY?.trim() || '' }
    return { ...v, cloud, proxy }
  }

  /** A URL that returns proxy lines (a Webshare "download" link), from PROXY_LIST_URL in .env; '' = none. */
  proxyListUrl(): string {
    return this.env.PROXY_LIST_URL?.trim() || ''
  }

  /** The Qwen WebSocket host from DASHSCOPE_HOST (a workspace host), else the public Singapore endpoint. */
  qwenHost(): string {
    return this.env[QWEN_HOST_ENV]?.trim() || QWEN_DEFAULT_HOST
  }

  private readJson<T>(path: string, fallback: T): T {
    try {
      return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
    } catch (e) {
      log('settings', `could not read ${path}: ${(e as Error).message}`)
      return fallback
    }
  }

  // ---- settings ---------------------------------------------------------------------------
  get(): Settings {
    return this.settings
  }

  set(patch: Partial<Settings>): Settings {
    this.settings = deepMerge(this.settings, patch)
    this.persist()
    for (const fn of this.listeners) fn(this.settings)
    return this.settings
  }

  /** Tuning values equal to their default are not written, so a future default change reaches this file. */
  private persist(): void {
    writeFileSync(this.settingsPath, JSON.stringify(stripTuningDefaults(this.settings), null, 2))
  }

  onChange(fn: (s: Settings) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // ---- styles -----------------------------------------------------------------------------
  styles(): PromptStyle[] {
    return this.customStyles
  }

  saveStyle(style: PromptStyle): PromptStyle[] {
    const idx = this.customStyles.findIndex((s) => s.id === style.id)
    const custom: PromptStyle = { ...style, kind: 'custom' }
    if (idx >= 0) this.customStyles[idx] = custom
    else this.customStyles.push(custom)
    writeFileSync(this.stylesPath, JSON.stringify(this.customStyles, null, 2))
    return this.customStyles
  }

  deleteStyle(id: string): PromptStyle[] {
    this.customStyles = this.customStyles.filter((s) => s.id !== id)
    writeFileSync(this.stylesPath, JSON.stringify(this.customStyles, null, 2))
    if (this.settings.styleId === id) this.set({ styleId: DEFAULT_STYLE_ID })
    return this.customStyles
  }

  // ---- skills -----------------------------------------------------------------------------
  skills(): Skill[] {
    return mergeSkills(this.storedSkills)
  }

  saveSkill(skill: Skill): Skill[] {
    const idx = this.storedSkills.findIndex((s) => s.id === skill.id)
    if (idx >= 0) this.storedSkills[idx] = skill
    else this.storedSkills.push(skill)
    writeFileSync(this.skillsPath, JSON.stringify(this.storedSkills, null, 2))
    return this.skills()
  }

  deleteSkill(id: string): Skill[] {
    this.storedSkills = this.storedSkills.filter((s) => s.id !== id)
    writeFileSync(this.skillsPath, JSON.stringify(this.storedSkills, null, 2))
    return this.skills()
  }

  // ---- keys -------------------------------------------------------------------------------
  private loadKeys(): void {
    const stored = this.readJson<Partial<Record<KeyedProvider, string>>>(this.keysPath, {})
    for (const [provider, enc] of Object.entries(stored) as Array<[KeyedProvider, string]>) {
      try {
        const plain = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(enc, 'base64')) : Buffer.from(enc, 'base64').toString('utf8')
        this.keys[provider] = this.split(plain)
      } catch (e) {
        log('settings', `could not decrypt key for ${provider}: ${(e as Error).message}`)
      }
    }
  }

  private split(raw: string): string[] {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      try {
        // plain strings, or the pool format [{ key, label?, proxy? }] (proxies aren't used here)
        return (JSON.parse(trimmed) as Array<string | { key?: string }>)
          .map((e) => (typeof e === 'string' ? e : (e?.key ?? '')).trim())
          .filter(Boolean)
      } catch {
        // fall through to comma splitting
      }
    }
    return trimmed
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  keysFor(provider: KeyedProvider): string[] {
    const stored = this.keys[provider]
    if (stored?.length) return stored
    for (const name of ENV_KEYS[provider] ?? []) {
      const v = this.env[name]
      if (v) return this.split(v)
    }
    return []
  }

  /** A raw variable from .env (or the inherited environment), for opt-in dev features. */
  envVar(name: string): string | undefined {
    return this.env[name]?.trim() || undefined
  }

  headersFor(provider: Provider): Record<string, string> | undefined {
    if (provider !== 'anthropic') return undefined
    const ws = this.env.ANTHROPIC_WORKSPACE_ID?.trim()
    return ws ? { 'anthropic-workspace-id': ws } : undefined
  }

  setKey(provider: KeyedProvider, raw: string): KeyStatus[] {
    const keys = this.split(raw)
    const stored = this.readJson<Partial<Record<KeyedProvider, string>>>(this.keysPath, {})
    if (!keys.length) {
      delete stored[provider]
      delete this.keys[provider]
    } else {
      const plain = JSON.stringify(keys)
      stored[provider] = (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain) : Buffer.from(plain, 'utf8')).toString('base64')
      this.keys[provider] = keys
    }
    writeFileSync(this.keysPath, JSON.stringify(stored, null, 2))
    return this.keyStatus()
  }

  keyStatus(): KeyStatus[] {
    return (Object.keys(ENV_KEYS) as KeyedProvider[]).map((provider) => {
      const keys = this.keysFor(provider)
      const first = keys[0]
      return {
        provider,
        set: keys.length > 0,
        hint: first ? `${first.slice(0, 6)}…${first.slice(-4)}${keys.length > 1 ? ` (+${keys.length - 1})` : ''}` : undefined
      }
    })
  }

  get dataDir(): string {
    return this.userData
  }
}
