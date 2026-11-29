import { contentTracing } from 'electron'
import { join } from 'node:path'

const MAX_TRACES = 4
/** Only a freeze at least this long saves a Chromium trace (they are a few MB each). */
export const TRACE_STALL_MS = 2000

/**
 * VA_PERF=1: keeps Chromium's own tracing running in a ring buffer and saves it when the main process
 * has just frozen for TRACE_STALL_MS or more, to `<dir>/chrome-<time>-<ms>ms.json` (open in
 * https://ui.perfetto.dev or chrome://tracing). The V8 CPU profile cannot see time spent in Chromium's
 * C++ on the main thread (IPC, accessibility, window work: it shows as "(idle)"); this trace names it.
 */
export function startChromeTrace(dir: string, log: (msg: string) => void): { onSecond: (maxMs: number) => void } {
  let saved = 0
  let busy = false
  const start = (): Promise<void> =>
    contentTracing
      .startRecording({
        included_categories: ['toplevel', 'ipc', 'mojom', 'accessibility', 'disabled-by-default-devtools.timeline', 'v8'],
        recording_mode: 'record-continuously'
      })
      .then(() => undefined)
  void start().catch((e) => log(`chrome trace unavailable: ${(e as Error).message}`))
  return {
    onSecond: (maxMs) => {
      if (maxMs < TRACE_STALL_MS || busy || saved >= MAX_TRACES) return
      busy = true
      const file = join(dir, `chrome-${new Date().toISOString().replace(/[:.]/g, '-')}-${maxMs}ms.json`)
      void contentTracing
        .stopRecording(file)
        .then((p) => {
          saved++
          log(`main process stalled ${maxMs} ms; Chromium trace saved to ${p}`)
        })
        .catch(() => undefined)
        .then(() => start())
        .catch(() => undefined)
        .finally(() => {
          busy = false
        })
    }
  }
}
