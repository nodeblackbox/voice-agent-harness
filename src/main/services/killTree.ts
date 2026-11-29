import { spawnSync, type ChildProcess } from 'node:child_process'

/**
 * End a child process and everything it started. On Windows a venv's `Scripts\python.exe` is a launcher whose real
 * Python runs as its child: killing only the launcher leaves that child running, still holding its port and, for the
 * ears and Kokoro, gigabytes of GPU memory. Seen 2026-11-28: a hung ear outlived its "restart" by a minute and the
 * replacement loaded in 67 s instead of 12 s.
 */
export function killTree(proc: ChildProcess, platform: NodeJS.Platform = process.platform, run: typeof spawnSync = spawnSync): void {
  if (platform === 'win32' && proc.pid && proc.exitCode === null) {
    try {
      run('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 })
    } catch {
      // fall through to the plain kill
    }
  }
  proc.kill()
}
