import { describe, expect, it, vi } from 'vitest'

vi.mock('../../audio/capture', () => ({ capture: { analyser: null, muted: false } }))
vi.mock('../../audio/playback', () => ({ playback: { currentAnalyser: () => null } }))

const { auroraMode } = await import('./Aurora')

describe('auroraMode', () => {
  it('glows for whoever is talking, voice mode or not', () => {
    expect(auroraMode('user_speaking', true)).toBe('you')
    expect(auroraMode('speaking', false)).toBe('voice')
  })
  it('stays faint while voice mode waits or works, and off for typed chat', () => {
    expect(auroraMode('listening', true)).toBe('idle')
    expect(auroraMode('thinking', true)).toBe('thinking')
    expect(auroraMode('tool', true)).toBe('thinking')
    expect(auroraMode('thinking', false)).toBe('off')
    expect(auroraMode('idle', false)).toBe('off')
  })
})
