import { Session } from 'node:inspector'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** A main-loop stall at least this long is saved as a CPU profile (VA_PERF=1 only). */
export const PROFILE_STALL_MS = 1000
const ROLL_MS = 30_000
const MAX_PROFILES = 8

/**
 * Keeps V8's sampling profiler running on the main process and, when a stall of PROFILE_STALL_MS or
 * more has just ended, saves the profile that covers it to `<dir>/main-<time>-<ms>ms.cpuprofile`
 * (open in Chrome DevTools > Performance, or let scripts/freezelog/analyze.py list the hot functions).
 * The profile is restarted every 30 s so memory stays bounded. Returns the per-second hook for
 * startPerfWatch's `onSecond`, and a stop function.
 */
export function startStallProfiler(dir: string, log: (msg: string) => void): { onSecond: (maxMs: number) => void; stop: () => void } {
  const s = new Session()
  s.connect()
  let saved = 0
  let startedAt = Date.now()
  let busy = false
  const post = <T>(method: string, params?: object): Promise<T> =>
    new Promise((resolve, reject) => s.post(method, params ?? {}, (err, res) => (err ? reject(err) : resolve(res as T))))
  const begin = async (): Promise<void> => {
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval: 1000 })
    await post('Profiler.start')
    startedAt = Date.now()
  }
  void begin().catch((e) => log(`stall profiler unavailable: ${(e as Error).message}`))
  mkdirSync(dir, { recursive: true })

  const restart = async (keepMs: number | null): Promise<void> => {
    if (busy) return
    busy = true
    try {
      const { profile } = await post<{ profile: unknown }>('Profiler.stop')
      if (keepMs !== null && saved < MAX_PROFILES) {
        const file = join(dir, `main-${new Date().toISOString().replace(/[:.]/g, '-')}-${keepMs}ms.cpuprofile`)
        writeFileSync(file, JSON.stringify(profile))
        saved++
        log(`main process stalled ${keepMs} ms; CPU profile saved to ${file}`)
      }
      await post('Profiler.start')
      startedAt = Date.now()
    } catch {
      // profiling is diagnostic only
    } finally {
      busy = false
    }
  }

  return {
    onSecond: (maxMs) => {
      if (maxMs >= PROFILE_STALL_MS) void restart(maxMs)
      else if (Date.now() - startedAt > ROLL_MS) void restart(null)
    },
    stop: () => {
      void post('Profiler.stop').catch(() => undefined)
      s.disconnect()
    }
  }
}
