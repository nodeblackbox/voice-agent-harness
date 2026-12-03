import { Folder, Headphones, PanelLeft, PanelRight, SquareTerminal, Volume2, VolumeX } from 'lucide-react'
import type { VoiceSettings } from '@shared/types'
import { TTS_ENGINE_LABELS, isCloudTts, requestFields } from '@shared/tts'
import { T } from '../../theme'
import { selectActiveProject, selectActiveSession, useStore } from '../../state/store'
import { IconBtn } from '../primitives'
import { StateIndicator } from './StateIndicator'
import { formatTokens, usageTitle } from '../../lib/format'

export function friendlyVoice(name: string | undefined): string {
  if (!name) return 'Ava'
  // "Ava Multilingual" and "Ava" are different voices (the Multilingual one is several times slower to start)
  return name.replace(/^[a-z]{2}-[A-Z]{2}-/, '').replace(/Neural$/, '').replace(/(.)Multilingual$/, '$1 Multilingual')
}

/** What the header calls the current voice: the Edge voice's short name, a hosted voice's name, or the engine when the voice is an opaque id. */
export function voiceLabel(v: VoiceSettings | undefined): string {
  if (!v) return 'Ava'
  if (v.engine === 'edge') return friendlyVoice(v.voice)
  if (v.engine === 'system') return TTS_ENGINE_LABELS.system
  const voice = requestFields(v, v.engine).voice
  const opaque = /^[0-9a-f]{16,}$|^[A-Za-z0-9]{20,}$|-/.test(voice)
  if (!isCloudTts(v.engine)) return voice || TTS_ENGINE_LABELS[v.engine]
  return opaque || !voice ? TTS_ENGINE_LABELS[v.engine] : `${voice} · ${TTS_ENGINE_LABELS[v.engine]}`
}

export function ChatHeader() {
  const settings = useStore((s) => s.settings)
  const project = useStore(selectActiveProject)
  const session = useStore(selectActiveSession)
  const leftOpen = useStore((s) => s.leftOpen)
  const rightOpen = useStore((s) => s.rightOpen)
  const setLeftOpen = useStore((s) => s.setLeftOpen)
  const setRightOpen = useStore((s) => s.setRightOpen)
  const rightTab = useStore((s) => s.rightTab)
  const setRightTab = useStore((s) => s.setRightTab)
  const muted = useStore((s) => s.muted)
  const setMuted = useStore((s) => s.setMuted)
  const agentState = useStore((s) => s.agentState)
  const thinking = useStore((s) => s.thinkingReason)
  const micMuted = useStore((s) => s.micMuted)
  const services = useStore((s) => s.services)
  const lastMetrics = useStore((s) => s.lastMetrics)
  const messages = useStore((s) => s.messages)

  const runningTool = [...messages].reverse().find((m) => m.role === 'tool' && m.tool?.status === 'running')
  const toolLabel = runningTool?.tool?.label ?? null
  const toolSummary = runningTool?.tool?.summary ?? null
  const ttfa = lastMetrics?.speechEndToAudioMs ?? lastMetrics?.ttfaMs ?? lastMetrics?.ttftMs
  const ttfaTitle = lastMetrics?.speechEndToAudioMs !== undefined ? 'end of your speech to first audio' : 'time to first audio'
  const tokens = lastMetrics?.inputTokens !== undefined && lastMetrics?.outputTokens !== undefined ? lastMetrics : null

  return (
    <header className="flex items-center justify-between px-3 gap-3" style={{ height: 44, borderBottom: `1px solid ${T.border}` }}>
      <div className="flex items-center gap-2 text-xs min-w-0">
        {!leftOpen && <IconBtn icon={PanelLeft} label="Show sessions" size={15} w={28} onClick={() => setLeftOpen(true)} />}
        <Folder size={13} style={{ color: T.text3, flexShrink: 0 }} />
        <span className="truncate" style={{ color: T.text2, fontFamily: T.mono, maxWidth: 260 }}>
          {project?.path ?? project?.name ?? 'Global'}
        </span>
        <span style={{ color: T.text3 }}>/</span>
        <span className="truncate" style={{ color: T.text }}>
          {session?.title ?? 'New session'}
        </span>
        {settings && (
          <span className="rounded px-1.5 py-0.5" style={{ background: T.cyanTint, color: T.cyan, fontFamily: T.mono }}>
            {settings.mode}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <StateIndicator state={agentState} toolLabel={toolLabel} toolSummary={toolSummary} services={services} micMuted={micMuted} thinking={thinking} />
        <span className="text-xs ml-2 mr-1 inline-flex items-center gap-1.5" style={{ color: T.text3 }}>
          <Headphones size={12} />
          {voiceLabel(settings?.voice)}
        </span>
        {ttfa !== undefined && (
          <span className="text-xs mr-1" style={{ color: T.text3, fontFamily: T.mono }} title={ttfaTitle}>
            {Math.round(ttfa)}ms
          </span>
        )}
        {tokens && (
          <span className="text-xs mr-2" style={{ color: T.text3, fontFamily: T.mono }} title={`Last reply: ${usageTitle(tokens)}`}>
            {formatTokens(tokens.inputTokens ?? 0)}/{formatTokens(tokens.outputTokens ?? 0)}
          </span>
        )}
        <IconBtn icon={muted ? VolumeX : Volume2} label={muted ? 'Unmute her voice' : 'Mute her voice'} onClick={() => setMuted(!muted)} size={15} color={muted ? T.amber : undefined} />
        <IconBtn
          icon={SquareTerminal}
          label="Live console beside the chat"
          active={rightOpen && rightTab === 'console'}
          onClick={() => {
            if (rightOpen && rightTab === 'console') setRightOpen(false)
            else {
              setRightTab('console')
              setRightOpen(true)
            }
          }}
          size={15}
        />
        <IconBtn
          icon={PanelRight}
          label="At a glance"
          active={rightOpen && rightTab === 'glance'}
          onClick={() => {
            if (rightOpen && rightTab === 'glance') setRightOpen(false)
            else {
              setRightTab('glance')
              setRightOpen(true)
            }
          }}
          size={15}
        />
      </div>
    </header>
  )
}
