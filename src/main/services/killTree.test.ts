import { describe, expect, it, vi } from 'vitest'
import type { ChildProcess, spawnSync } from 'node:child_process'
import { killTree } from './killTree'

const fake = (pid?: number, exitCode: number | null = null) => ({ pid, exitCode, kill: vi.fn(() => true) }) as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> }

describe('killTree', () => {
  it('ends the whole tree on Windows (a venv python.exe is a launcher with the real Python as its child), then kills', () => {
    const run = vi.fn() as unknown as typeof spawnSync
    const p = fake(1234)
    killTree(p, 'win32', run)
    expect(run).toHaveBeenCalledWith('taskkill', ['/pid', '1234', '/T', '/F'], expect.objectContaining({ windowsHide: true }))
    expect(p.kill).toHaveBeenCalled()
  })

  it('just kills elsewhere, or when the process has already exited', () => {
    const run = vi.fn() as unknown as typeof spawnSync
    killTree(fake(1234), 'linux', run)
    killTree(fake(1234, 0), 'win32', run)
    killTree(fake(undefined), 'win32', run)
    expect(run).not.toHaveBeenCalled()
  })
})
