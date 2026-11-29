import { describe, expect, it } from 'vitest'
import { accessibilitySwitches } from './accessibility'

describe('accessibilitySwitches', () => {
  it("turns Chromium's accessibility support off by default (its Windows-wide events froze the desktop)", () => {
    expect(accessibilitySwitches({})).toEqual(['disable-renderer-accessibility'])
    expect(accessibilitySwitches({ VA_ACCESSIBILITY: '0' })).toEqual(['disable-renderer-accessibility'])
  })

  it('leaves it on with VA_ACCESSIBILITY=1, for screen readers and UI Automation tools', () => {
    expect(accessibilitySwitches({ VA_ACCESSIBILITY: '1' })).toEqual([])
  })
})
