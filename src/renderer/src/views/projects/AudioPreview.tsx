/** An audio file of a project: the browser's own player (play, seek, volume), with the loaded length or the reason it will not play. */
import { useState } from 'react'
import { FileAudio } from 'lucide-react'
import { T, alpha } from '../../theme'
import { fmtBytes } from '../claude/feed'
import { AUDIO_TINT } from '../claude/Media'

const REASONS: Record<number, string> = {
  1: 'Loading was stopped.',
  2: 'The file could not be read.',
  3: 'This file could not be decoded.',
  4: 'This audio format is not supported here.'
}

const clock = (s: number): string => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–:––')

export function AudioPreview({ src, name, size }: { src: string; name: string; size: number }) {
  const [duration, setDuration] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="flex items-center justify-center h-full p-4">
      <div className="w-full flex flex-col gap-4 rounded-2xl p-6" style={{ maxWidth: 560, background: T.surface, border: `1px solid ${T.border}` }}>
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center rounded-xl" style={{ width: 44, height: 44, background: alpha(AUDIO_TINT, 10), border: `1px solid ${alpha(AUDIO_TINT, 28)}` }}>
            <FileAudio size={20} style={{ color: AUDIO_TINT }} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium truncate" style={{ color: T.text }} title={name}>{name}</div>
            <div className="text-xs" style={{ color: T.text3, fontFamily: T.mono }}>{duration !== null ? `${clock(duration)} · ` : ''}{fmtBytes(size)}</div>
          </div>
        </div>
        <audio
          key={src}
          src={src}
          controls
          preload="metadata"
          aria-label={`Play ${name}`}
          style={{ width: '100%' }}
          onLoadedMetadata={(e) => { setError(null); setDuration(e.currentTarget.duration) }}
          onError={(e) => setError(REASONS[e.currentTarget.error?.code ?? 0] ?? 'This file could not be played.')}
        />
        {error && <div className="text-xs" role="alert" style={{ color: T.red }}>{error}</div>}
      </div>
    </div>
  )
}
