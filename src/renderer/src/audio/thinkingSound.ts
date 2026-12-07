/**
 * The thinking loop: played while a thinking turn works, from its start until the first words are heard (or the
 * turn ends). Quiet, faded in and out, through the app's own output so it follows the chosen device and volume.
 */
import type { ThinkingSound } from '@shared/types'
import echo from '../assets/sounds/thinking_echo.wav'
import heartbeat from '../assets/sounds/thinking_heartbeat.wav'
import hum from '../assets/sounds/thinking_hum.wav'
import rise from '../assets/sounds/thinking_rise.wav'
import { playback } from './playback'

export const THINKING_SOUNDS: Record<Exclude<ThinkingSound, 'off'>, string> = { echo, heartbeat, hum, rise }
const LEVEL = 0.35
const buffers = new Map<string, Promise<AudioBuffer>>()
let playing: { src: AudioBufferSourceNode; gain: GainNode } | null = null
let wanted = 0

function load(url: string): Promise<AudioBuffer> {
  let b = buffers.get(url)
  if (!b) {
    b = fetch(url).then((r) => r.arrayBuffer()).then((a) => playback.context().decodeAudioData(a))
    b.catch(() => buffers.delete(url))
    buffers.set(url, b)
  }
  return b
}

export const thinkingSound = {
  async start(sound: ThinkingSound, opts: { loop?: boolean } = {}): Promise<void> {
    if (sound === 'off') return
    this.stop() // bumps the ticket: any start still loading is abandoned
    const ticket = wanted
    let buf: AudioBuffer
    try { buf = await load(THINKING_SOUNDS[sound]) } catch (e) { console.warn('[thinking] sound did not load', e); return }
    if (ticket !== wanted) return // stopped (or restarted) while it loaded
    const ctx = playback.context()
    const gain = ctx.createGain()
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.loop = opts.loop !== false
    src.connect(gain)
    gain.connect(playback.master())
    const now = ctx.currentTime
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(LEVEL, now + 0.3)
    src.start()
    src.onended = () => { if (playing?.src === src) playing = null }
    playing = { src, gain }
    console.info(`[thinking] ${sound} playing (${buf.duration.toFixed(1)} s loop)`)
  },

  stop(): void {
    wanted++
    const p = playing
    if (!p) return
    playing = null
    const ctx = playback.context()
    const now = ctx.currentTime
    p.gain.gain.cancelScheduledValues(now)
    p.gain.gain.setValueAtTime(p.gain.gain.value, now)
    p.gain.gain.linearRampToValueAtTime(0, now + 0.15)
    setTimeout(() => { try { p.src.stop() } catch { /* already */ } p.src.disconnect(); p.gain.disconnect() }, 200)
  },

  get on(): boolean { return playing !== null }
}
