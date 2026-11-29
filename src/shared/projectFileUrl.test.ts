import { describe, expect, it } from 'vitest'
import { parseProjectFilePath, projectFileUrl } from './projects'

describe('project file URLs', () => {
  it('round-trips an id and a path with spaces and unicode', () => {
    const url = new URL(projectFileUrl('p-1', 'my docs/ünï/a b#1.png'))
    expect(url.hostname).toBe('projects')
    expect(parseProjectFilePath(url.pathname)).toEqual({ id: 'p-1', rel: 'my docs/ünï/a b#1.png' })
  })

  it('names no file for an id alone or for broken escapes', () => {
    expect(parseProjectFilePath('/p-1')).toBeNull()
    expect(parseProjectFilePath('/p-1/')).toBeNull()
    expect(parseProjectFilePath('/p-1/%E0%A4%A')).toBeNull()
  })

  it('keeps a "../" as data for the fence to refuse (it is never normalised away here)', () => {
    expect(parseProjectFilePath('/p-1/%2E%2E/secret.txt')).toEqual({ id: 'p-1', rel: '../secret.txt' })
  })
})
