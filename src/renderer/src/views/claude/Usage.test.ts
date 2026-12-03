import { describe, expect, it } from 'vitest'
import { resetsIn, tokens } from './Usage'

describe('usage formatting', () => {
  it('shortens token counts', () => {
    expect(tokens(159)).toBe('159')
    expect(tokens(11344)).toBe('11.3k')
    expect(tokens(205557)).toBe('206k')
    expect(tokens(69_047_511)).toBe('69.0M')
  })
  it('says when a window resets', () => {
    const now = Date.parse('2026-12-03T15:55:00Z')
    expect(resetsIn('2026-12-03T16:20:00Z', now)).toBe('resets in 25 min')
    expect(resetsIn('2026-12-03T19:20:00Z', now)).toBe('resets in 3 h 25 min')
    expect(resetsIn('2026-12-03T17:55:00Z', now)).toBe('resets in 2 h')
    expect(resetsIn('2026-12-06T15:00:00Z', now)).toMatch(/^resets \S+ /)
    expect(resetsIn(undefined, now)).toBe('')
  })
})
