# Freeze logger

For "the whole PC stutters when voice is on". It records what the machine was doing every second from
**outside** the app, so it keeps writing if the app hangs, and lines that up with the app's own trace.

```powershell
scripts\freezelog\start.ps1      # minimised window; writes .freezelog\<time>\samples.jsonl
# ... use the app until it stutters (voice on, talk over it, carry on talking) ...
scripts\freezelog\stop.ps1       # stops it and writes .freezelog\<time>\report.md
```

Optional: start the app with `$env:VA_PERF = '1'` to add a `perf.tick` to the trace every 5 s (main-loop delay
and Electron's per-process CPU and memory) and to save a CPU profile of every main-process freeze of 1 s or
more to `logs/perf/*.cpuprofile` (at most 8 a run; the report lists the functions that took the time, and
Chrome DevTools > Performance opens them). Main-loop stalls (`perf.stall`), "window not responding"
(`perf.unresponsive`) and renderer stalls (`renderer:perf` in app.log) are always recorded.

Safety net and live view, for a long test:

```powershell
scripts\freezelog\start.ps1 -Guard        # ends the ears above 8 GB VRAM or a full card; ends the app if its main process is pinned 45 s
python scripts\freezelog\live.py          # one line per reply: prompt size and each process's memory, with the change since the last reply
```

When the app's main process stays pinned for 15 of 60 s, the guard also captures its native call stacks
with `cdb` (Debugging Tools for Windows; `stacks.py`, no admin needed) to `stacks-main-<pid>-<time>.txt` in the
run folder: the frames below the JavaScript that the CPU profile cannot see.

## What it found (2026-11-29)

1. The ears grew ~1 GB of VRAM every few turns until the card was full (every partial decode ran on a new
   thread, and the GPU runtime keeps memory per thread). Fixed: `OneThread` in `sidecar/ear/asr.py`.
2. The app's main thread spun in Chromium's accessibility code, sending a Windows-wide `NotifyWinEvent` for
   every element that moved (native stacks from `stacks.py`). Fixed: accessibility is off unless
   `VA_ACCESSIBILITY=1` (`src/main/services/accessibility.ts`).

## What one line holds

`t`, `dtMs`/`lateMs` (the sampler woke late = the machine stalled), `probe.frameGapMs` (longest gap between
desktop frames in that second, from DwmFlush: 17 ms is normal at 60 Hz, 50 ms is two frames lost, the mouse
"sticking"), `probe.timerMs` (worst oversleep of a 10 ms timer), `cpu` (total, DPC, interrupt, busiest core),
`mem` (available, commit, paging, hard faults), `disk` (busy, queue, ms per I/O), `gpu` (NVML utilisation, VRAM,
clocks, power, throttle reasons; Windows' per-engine use), `app` (the app's processes, labelled electron-main,
renderer, gpu-process, audio, utility, ear, mouth, searxng, with CPU, private and working-set memory, I/O, hard
faults, GPU % and dedicated VRAM) and `top` (the five biggest processes by CPU, memory, I/O, GPU, VRAM and hard
faults).

`report.md` lists every stall with the 10 seconds around it, what rose against the seconds before, the app's
trace events and Windows events (display driver resets 4101/nvlddmkm, WHEA, resource exhaustion, app hangs,
live kernel events) in that window, and a table of how often each suspect held in stall seconds vs the rest.

## Cost

About 3% of one CPU core (0.2% of a 16-thread machine), 35 ms of work per second, one small JSON line
(about 3 KB) per second: roughly 10 MB an hour. Everything comes from one `NtQuerySystemInformation` call,
Windows performance counters (PDH) and NVML; it opens no process handles except once per new Python or
Electron process to read its command line. The probe process wakes 100 times a second for the timer and
once per desktop frame.

## Removing it

Delete `scripts/freezelog/` and `.freezelog/`. The in-app part is `src/main/services/perfWatch.ts`,
`src/renderer/src/lib/perfWatch.ts` and the two lines that start them (`src/main/index.ts`, `src/renderer/src/main.tsx`).

Needs Python 3.10+ with `psutil` (the sidecar venv has it); `nvidia-ml-py` for the NVML part.
