"""Whole-PC freeze logger: one JSON line per second, flushed, from outside the app.

Runs in its own process so it keeps writing while the app (or its renderer) hangs. A stall of the
whole machine shows up as a sample that arrived late (`lateMs`) with timestamps on both sides, and
as a long gap between desktop frames in that second (`probe.frameGapMs`: the mouse "sticking").

Each line: CPU (total, DPC, interrupt, busiest core), memory (available, commit, paging), disk (busy,
queue, latency), GPU (NVML: utilisation, VRAM, clocks, power, throttle; Windows counters: per-process
engine use and dedicated memory), timer jitter from a 10 ms probe, the longest gap between desktop
frames (DwmFlush), and the top processes by CPU,
private memory, disk I/O and GPU. The app's own processes are always listed, labelled: electron-main,
renderer, gpu-process, audio, utility, ear, mouth, searxng.

Needs psutil (in the sidecar venv); NVML (pynvml / nvidia-ml-py) is optional. See README.md here.
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import struct
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

try:
    import psutil
except ImportError:  # pragma: no cover
    sys.exit("freezelog needs psutil: <python> -m pip install psutil")

try:
    import pynvml  # nvidia-ml-py
except ImportError:  # pragma: no cover
    pynvml = None


def iso(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time(), timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---------------------------------------------------------------- timer-jitter probe (child process)

def run_probe() -> None:
    """Two timing probes in their own process, so the sampler's own work never shows up in them.

    - timer: sleeps 10 ms in a loop; the worst oversleep of each second. Large = the scheduler could not
      run a high-priority thread on time (DPC/ISR storm, CPU saturation, or the whole machine stalled).
    - compositor: calls DwmFlush in a loop, which returns once per desktop frame (16.7 ms at 60 Hz). The
      longest wait of each second is the longest the desktop went without a new frame: 33 ms = one frame
      skipped, 50 ms = two (the mouse "sticking for a couple of frames").
    Prints "<timer worst ms> <compositor worst ms> <frames>" once a second."""
    try:
        psutil.Process().nice(psutil.HIGH_PRIORITY_CLASS)
    except Exception:
        pass
    dwm = {"worst": 0.0, "frames": 0}
    lock = threading.Lock()

    def compositor() -> None:
        try:
            flush = ctypes.windll.dwmapi.DwmFlush
        except Exception:
            return
        while True:
            a = time.perf_counter()
            if flush() != 0:
                time.sleep(0.016)
                continue
            w = (time.perf_counter() - a) * 1000
            with lock:
                dwm["worst"] = max(dwm["worst"], w)
                dwm["frames"] += 1

    threading.Thread(target=compositor, daemon=True).start()
    worst = 0.0
    mark = time.perf_counter()
    while True:
        t0 = time.perf_counter()
        time.sleep(0.010)
        over = (time.perf_counter() - t0) * 1000 - 10
        worst = max(worst, over)
        if t0 - mark >= 1.0:
            with lock:
                dw, fr = dwm["worst"], dwm["frames"]
                dwm["worst"], dwm["frames"] = 0.0, 0
            try:
                sys.stdout.write(f"{worst:.1f} {dw:.1f} {fr}\n")
                sys.stdout.flush()
            except Exception:
                return
            worst = 0.0
            mark = t0


class Probe:
    def __init__(self) -> None:
        self.timer = 0.0
        self.frame = 0.0
        self.frames = 0
        self.lock = threading.Lock()
        self.proc = subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--probe"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        assert self.proc.stdout
        for line in self.proc.stdout:
            try:
                t, f, n = line.split()
                t, f, n = float(t), float(f), int(n)
            except ValueError:
                continue
            with self.lock:
                self.timer = max(self.timer, t)
                self.frame = max(self.frame, f)
                self.frames += n

    def take(self) -> dict:
        with self.lock:
            out = {"timerMs": round(self.timer, 1), "frameGapMs": round(self.frame, 1), "frames": self.frames}
            self.timer, self.frame, self.frames = 0.0, 0.0, 0
        return out

    def stop(self) -> None:
        try:
            self.proc.kill()
        except Exception:
            pass


# ---------------------------------------------------------------- Windows performance counters (PDH)

class PDH_FMT_COUNTERVALUE(ctypes.Structure):
    _fields_ = [("CStatus", wt.DWORD), ("doubleValue", ctypes.c_double)]


class PDH_FMT_COUNTERVALUE_ITEM_W(ctypes.Structure):
    _fields_ = [("szName", wt.LPWSTR), ("FmtValue", PDH_FMT_COUNTERVALUE)]


PDH_FMT_DOUBLE = 0x00000200
PDH_FMT_NOCAP100 = 0x00008000
PDH_MORE_DATA = 0x800007D2

SCALAR = {
    "dpcPct": r"\Processor(_Total)\% DPC Time",
    "intPct": r"\Processor(_Total)\% Interrupt Time",
    "pagesPerS": r"\Memory\Pages/sec",
    "pagesInPerS": r"\Memory\Pages Input/sec",
    "hardFaultsPerS": r"\Memory\Page Reads/sec",
    "commitB": r"\Memory\Committed Bytes",
    "commitLimitB": r"\Memory\Commit Limit",
    "pagefilePct": r"\Paging File(_Total)\% Usage",
    "diskIdlePct": r"\PhysicalDisk(_Total)\% Idle Time",
    "diskQueue": r"\PhysicalDisk(_Total)\Current Disk Queue Length",
    "diskSecPerXfer": r"\PhysicalDisk(_Total)\Avg. Disk sec/Transfer",
    "diskBps": r"\PhysicalDisk(_Total)\Disk Bytes/sec",
}
WILDCARD = {
    "gpuEngine": r"\GPU Engine(*)\Utilization Percentage",
    "gpuProcMem": r"\GPU Process Memory(*)\Dedicated Usage",
    "gpuAdapterMem": r"\GPU Adapter Memory(*)\Dedicated Usage",
}


class Pdh:
    def __init__(self) -> None:
        self.pdh = ctypes.windll.pdh
        self.q = wt.HANDLE()
        self.counters: dict[str, wt.HANDLE] = {}
        if self.pdh.PdhOpenQueryW(None, None, ctypes.byref(self.q)) != 0:
            raise OSError("PdhOpenQuery failed")
        for name, path in {**SCALAR, **WILDCARD}.items():
            h = wt.HANDLE()
            if self.pdh.PdhAddEnglishCounterW(self.q, path, None, ctypes.byref(h)) == 0:
                self.counters[name] = h
        self.pdh.PdhCollectQueryData(self.q)

    def _scalar(self, h: wt.HANDLE) -> float | None:
        v = PDH_FMT_COUNTERVALUE()
        if self.pdh.PdhGetFormattedCounterValue(h, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, None, ctypes.byref(v)) != 0 or v.CStatus not in (0, 1):
            return None
        return v.doubleValue

    def _array(self, h: wt.HANDLE) -> list[tuple[str, float]]:
        size = wt.DWORD(0)
        count = wt.DWORD(0)
        r = self.pdh.PdhGetFormattedCounterArrayW(h, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, ctypes.byref(size), ctypes.byref(count), None)
        if (r & 0xFFFFFFFF) != PDH_MORE_DATA or size.value == 0:
            return []
        buf = (ctypes.c_byte * size.value)()
        r = self.pdh.PdhGetFormattedCounterArrayW(h, PDH_FMT_DOUBLE | PDH_FMT_NOCAP100, ctypes.byref(size), ctypes.byref(count), buf)
        if r != 0:
            return []
        items = ctypes.cast(buf, ctypes.POINTER(PDH_FMT_COUNTERVALUE_ITEM_W))
        return [(items[i].szName, items[i].FmtValue.doubleValue) for i in range(count.value) if items[i].FmtValue.CStatus in (0, 1)]

    def sample(self) -> tuple[dict, dict[int, dict], dict]:
        self.pdh.PdhCollectQueryData(self.q)
        out: dict = {}
        for name in SCALAR:
            if name in self.counters:
                v = self._scalar(self.counters[name])
                if v is not None:
                    out[name] = v
        per_pid: dict[int, dict] = {}
        engines: dict[str, float] = {}
        if "gpuEngine" in self.counters:
            for inst, v in self._array(self.counters["gpuEngine"]):
                # pid_1234_luid_0x..._phys_0_eng_3_engtype_Compute_0
                try:
                    pid = int(inst.split("_")[1])
                    eng = inst.split("engtype_")[1]
                except (IndexError, ValueError):
                    continue
                if v <= 0:
                    continue
                d = per_pid.setdefault(pid, {"gpuPct": 0.0, "eng": {}})
                d["eng"][eng] = d["eng"].get(eng, 0.0) + v
                engines[eng] = engines.get(eng, 0.0) + v
        for d in per_pid.values():
            d["gpuPct"] = max(d["eng"].values())  # busiest engine, like Task Manager
        if "gpuProcMem" in self.counters:
            for inst, v in self._array(self.counters["gpuProcMem"]):
                try:
                    pid = int(inst.split("_")[1])
                except (IndexError, ValueError):
                    continue
                if v > 0:
                    per_pid.setdefault(pid, {"gpuPct": 0.0, "eng": {}})["gpuMemMB"] = round(v / 2**20)
        adapter = {}
        if "gpuAdapterMem" in self.counters:
            adapter["dedicatedMB"] = round(sum(v for _, v in self._array(self.counters["gpuAdapterMem"])) / 2**20)
        return out, per_pid, {"engines": {k: round(v, 1) for k, v in sorted(engines.items(), key=lambda kv: -kv[1])[:6]}, **adapter}


# ---------------------------------------------------------------- NVML

class Nvml:
    def __init__(self) -> None:
        self.ok = False
        self.handles = []
        if pynvml is None:
            return
        try:
            pynvml.nvmlInit()
            self.handles = [pynvml.nvmlDeviceGetHandleByIndex(i) for i in range(pynvml.nvmlDeviceGetCount())]
            self.ok = True
            self.last_ts = 0
        except Exception:
            self.ok = False

    def info(self) -> dict:
        if not self.ok:
            return {}
        try:
            return {"driver": pynvml.nvmlSystemGetDriverVersion(), "gpus": [pynvml.nvmlDeviceGetName(h) for h in self.handles]}
        except Exception:
            return {}

    def sample(self) -> list[dict]:
        out = []
        for h in self.handles:
            g: dict = {}
            try:
                u = pynvml.nvmlDeviceGetUtilizationRates(h)
                g["util"], g["memUtil"] = u.gpu, u.memory
                m = pynvml.nvmlDeviceGetMemoryInfo(h)
                g["vramUsedMB"], g["vramTotalMB"] = m.used // 2**20, m.total // 2**20
                g["smMHz"] = pynvml.nvmlDeviceGetClockInfo(h, pynvml.NVML_CLOCK_SM)
                g["memMHz"] = pynvml.nvmlDeviceGetClockInfo(h, pynvml.NVML_CLOCK_MEM)
                g["powerW"] = round(pynvml.nvmlDeviceGetPowerUsage(h) / 1000)
                g["tempC"] = pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU)
                g["pstate"] = pynvml.nvmlDeviceGetPerformanceState(h)
                g["throttle"] = hex(pynvml.nvmlDeviceGetCurrentClocksEventReasons(h)) if hasattr(pynvml, "nvmlDeviceGetCurrentClocksEventReasons") else hex(pynvml.nvmlDeviceGetCurrentClocksThrottleReasons(h))
            except Exception as exc:
                g["error"] = str(exc)[:80]
            try:
                # per-process SM use over the last second (WDDM: graphics + compute contexts)
                rows = pynvml.nvmlDeviceGetProcessUtilization(h, int((time.time() - 1.5) * 1e6))
                g["procs"] = {r.pid: {"sm": r.smUtil, "mem": r.memUtil, "enc": r.encUtil, "dec": r.decUtil} for r in rows if r.smUtil or r.memUtil}
            except Exception:
                pass
            out.append(g)
        return out


# ---------------------------------------------------------------- processes

def label_for(p: psutil.Process, name: str) -> str | None:
    n = name.lower()
    if n not in ("electron.exe", "python.exe", "pythonw.exe", "voice agent.exe", "voice-agent.exe"):
        return None
    try:
        cmd = " ".join(p.cmdline())
    except Exception:
        return None
    if n.startswith("python"):
        if "-m ear" in cmd:
            return "ear"
        if "-m mouth" in cmd:
            return "mouth"
        if "searx" in cmd:
            return "searxng"
        if "freezelog" in cmd:
            return "freezelog"
        return None
    if "--type=renderer" in cmd:
        return "renderer"
    if "--type=gpu-process" in cmd:
        return "gpu-process"
    if "--type=utility" in cmd:
        return "audio" if "audio" in cmd.lower() else "utility"
    if "--type=" in cmd:
        return "electron-other"
    return "electron-main"


def snapshot_processes() -> list[tuple]:
    """Every process in one NtQuerySystemInformation call (what Process Explorer does): far cheaper than
    opening each process. Returns (pid, name, cpu100ns, privateBytes, workingSet, ioBytes, hardFaults)."""
    ntdll = ctypes.windll.ntdll
    size = 1 << 20
    while True:
        buf = ctypes.create_string_buffer(size)
        need = wt.ULONG(0)
        st = ntdll.NtQuerySystemInformation(5, buf, size, ctypes.byref(need)) & 0xFFFFFFFF
        if st == 0xC0000004:  # STATUS_INFO_LENGTH_MISMATCH
            size = max(size * 2, need.value + 65536)
            continue
        if st != 0:
            raise OSError(f"NtQuerySystemInformation 0x{st:08x}")
        break
    base = ctypes.addressof(buf)
    raw = buf.raw
    out = []
    off = 0
    while True:
        nxt, = struct.unpack_from("<I", raw, off)
        hard_faults, = struct.unpack_from("<I", raw, off + 16)
        user, kernel = struct.unpack_from("<qq", raw, off + 40)
        name_len, = struct.unpack_from("<H", raw, off + 56)
        name_ptr, = struct.unpack_from("<Q", raw, off + 64)
        pid, = struct.unpack_from("<Q", raw, off + 80)
        ws, = struct.unpack_from("<Q", raw, off + 144)
        private, = struct.unpack_from("<Q", raw, off + 184)
        rd, wr, other = struct.unpack_from("<qqq", raw, off + 232)
        if name_ptr and name_len:
            o = name_ptr - base
            name = raw[o:o + name_len].decode("utf-16-le", "replace") if 0 <= o < len(raw) else "?"
        else:
            name = "Idle" if pid == 0 else "System"
        out.append((pid, name, user + kernel, private, ws, rd + wr + other, hard_faults))
        if nxt == 0:
            break
        off += nxt
    return out


class Procs:
    def __init__(self) -> None:
        self.prev: dict[int, tuple[int, int, int, str]] = {}  # pid -> (cpu 100ns, io bytes, hard faults, name)
        self.labels: dict[int, str | None] = {}

    def _label(self, pid: int, name: str) -> str | None:
        if pid not in self.labels:
            try:
                self.labels[pid] = label_for(psutil.Process(pid), name)
            except Exception:
                self.labels[pid] = None
        return self.labels[pid]

    def sample(self, dt: float) -> list[dict]:
        rows = []
        seen = set()
        for pid, name, cpu, priv, ws, io_b, hf in snapshot_processes():
            if pid in (0, 4):
                continue
            seen.add(pid)
            prev = self.prev.get(pid)
            self.prev[pid] = (cpu, io_b, hf, name)
            if prev is None or prev[3] != name:
                continue
            rows.append({
                "pid": pid, "name": name, "label": self._label(pid, name),
                # % of one core, like Process Explorer (100 = a full core); divide by the CPU count for Task Manager's view
                "cpu": round(max(0, cpu - prev[0]) / 1e7 / dt * 100, 1),
                "privMB": round(priv / 2**20),
                "wsMB": round(ws / 2**20),
                "ioKBps": round(max(0, io_b - prev[1]) / dt / 1024),
                # hard page faults (pages read back from disk) per second: who is paging
                "hardFaults": round(max(0, hf - prev[2]) / dt),
            })
        for pid in list(self.prev):
            if pid not in seen:
                self.prev.pop(pid, None)
                self.labels.pop(pid, None)
        return rows


# ---------------------------------------------------------------- performance info (commit)

class PERFORMANCE_INFORMATION(ctypes.Structure):
    _fields_ = [("cb", wt.DWORD), ("CommitTotal", ctypes.c_size_t), ("CommitLimit", ctypes.c_size_t), ("CommitPeak", ctypes.c_size_t),
                ("PhysicalTotal", ctypes.c_size_t), ("PhysicalAvailable", ctypes.c_size_t), ("SystemCache", ctypes.c_size_t),
                ("KernelTotal", ctypes.c_size_t), ("KernelPaged", ctypes.c_size_t), ("KernelNonpaged", ctypes.c_size_t),
                ("PageSize", ctypes.c_size_t), ("HandleCount", wt.DWORD), ("ProcessCount", wt.DWORD), ("ThreadCount", wt.DWORD)]


def perf_info() -> dict:
    pi = PERFORMANCE_INFORMATION()
    pi.cb = ctypes.sizeof(pi)
    if not ctypes.windll.psapi.GetPerformanceInfo(ctypes.byref(pi), pi.cb):
        return {}
    pg = pi.PageSize / 2**20
    return {"commitMB": round(pi.CommitTotal * pg), "commitLimitMB": round(pi.CommitLimit * pg), "availMB": round(pi.PhysicalAvailable * pg),
            "physMB": round(pi.PhysicalTotal * pg), "cacheMB": round(pi.SystemCache * pg), "nonpagedMB": round(pi.KernelNonpaged * pg)}


# ---------------------------------------------------------------- main loop

class Guard:
    """--guard: a safety net that acts from outside the app, so it works while the app is stuck.

    - the ears hold more than `ear_mb` of VRAM, or the card is over `card_pct` full, for `ear_s` seconds:
      end the ears' process tree (the app restarts them, which frees the memory);
    - the app's main process uses over `main_pct` of a core in `main_s` of the last 60 seconds: end the whole
      app (electron main and everything under it), so a stuck app never takes the PC with it.
    Every action goes into the sample line (`guard`) and is printed."""

    def __init__(self, ear_mb: int, card_pct: float, ear_s: int, main_pct: float, main_s: int) -> None:
        self.ear_mb, self.card_pct, self.ear_s, self.main_pct, self.main_s = ear_mb, card_pct, ear_s, main_pct, main_s
        self.ear_over = 0
        self.stack_s = 15  # pinned this many of the last 60 s: capture native stacks (before ending it at main_s)
        self.stacked: set[int] = set()
        self.out_dir = ""
        # the last 60 s of "main over the limit" per app, so a short dip does not restart the count
        self.main_over: dict[int, list[bool]] = {}

    @staticmethod
    def _stacks(pid: int, path: str) -> None:
        try:
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            import stacks

            stacks.capture(pid, path, samples=3, gap_s=1.0, timeout_s=240)
            print(f"freezelog guard: native stacks written to {path}", flush=True)
        except Exception as exc:  # noqa: BLE001
            print(f"freezelog guard: stack capture failed: {exc}", flush=True)

    @staticmethod
    def _kill_tree(pid: int) -> None:
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def check(self, rows: list[dict], nvs: list[dict]) -> list[str]:
        acts: list[str] = []
        ears = [r for r in rows if r.get("label") == "ear"]
        ear_vram = sum(r.get("gpuMemMB", 0) for r in ears)
        nv = nvs[0] if nvs else {}
        card = 100 * nv.get("vramUsedMB", 0) / nv["vramTotalMB"] if nv.get("vramTotalMB") else 0
        if ears and (ear_vram > self.ear_mb or card > self.card_pct):
            self.ear_over += 1
            if self.ear_over >= self.ear_s:
                for r in ears:
                    self._kill_tree(r["pid"])
                acts.append(f"ended the ears (pids {[r['pid'] for r in ears]}): ears VRAM {ear_vram} MB, card {card:.0f}% full")
                self.ear_over = 0
        else:
            self.ear_over = 0
        for r in rows:
            if r.get("label") != "electron-main":
                continue
            hist = self.main_over.setdefault(r["pid"], [])
            hist.append(r.get("cpu", 0) > self.main_pct)
            del hist[:-60]
            if sum(hist) >= self.stack_s and r["pid"] not in self.stacked and self.out_dir:
                # native stacks of the spinning main thread, in the background (cdb, see stacks.py)
                self.stacked.add(r["pid"])
                path = os.path.join(self.out_dir, f"stacks-main-{r['pid']}-{time.strftime('%H%M%S')}.txt")
                threading.Thread(target=self._stacks, args=(r["pid"], path), daemon=True).start()
                acts.append(f"capturing native stacks of the app's main process (pid {r['pid']}) to {path}")
            if sum(hist) >= self.main_s:
                self._kill_tree(r["pid"])
                acts.append(f"ended the app (electron main pid {r['pid']}): {sum(hist)} of the last {len(hist)} s at over {self.main_pct:.0f}% of a core")
                hist.clear()
        for a in acts:
            print(f"freezelog guard: {a}", flush=True)
        return acts


def top(rows: list[dict], key: str, n: int) -> list[dict]:
    return [{k: r[k] for k in ("pid", "name", key) if k in r} | ({"label": r["label"]} if r.get("label") else {})
            for r in sorted(rows, key=lambda r: -r.get(key, 0))[:n] if r.get(key, 0) > 0]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", help="run folder (default: <repo>/.freezelog/<time>)")
    ap.add_argument("--interval", type=float, default=1.0)
    ap.add_argument("--top", type=int, default=5)
    ap.add_argument("--duration", type=float, default=0, help="stop after this many seconds (0 = until Ctrl+C or a STOP file)")
    ap.add_argument("--guard", action="store_true", help="end the ears / the app when they hold the PC hostage (see Guard)")
    ap.add_argument("--guard-ear-mb", type=int, default=8000)
    ap.add_argument("--guard-card-pct", type=float, default=97)
    ap.add_argument("--guard-ear-s", type=int, default=5)
    ap.add_argument("--guard-main-pct", type=float, default=85)
    ap.add_argument("--guard-main-s", type=int, default=45)
    ap.add_argument("--probe", action="store_true", help=argparse.SUPPRESS)
    a = ap.parse_args()
    if a.probe:
        run_probe()
        return

    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out = a.out or os.path.join(repo, ".freezelog", datetime.now().strftime("%Y%m%d-%H%M%S"))
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(os.path.dirname(out), "latest.txt"), "w", encoding="utf-8") as f:
        f.write(out)
    stop_file = os.path.join(out, "STOP")

    me = psutil.Process()
    try:
        me.nice(psutil.HIGH_PRIORITY_CLASS)  # sample even when the CPU is saturated; costs nothing while idle
    except Exception:
        pass
    pdh = None
    try:
        pdh = Pdh()
    except Exception as exc:
        print(f"freezelog: Windows counters unavailable ({exc}); continuing without them", file=sys.stderr)
    nv = Nvml()
    probe = Probe()
    procs = Procs()
    guard = Guard(a.guard_ear_mb, a.guard_card_pct, a.guard_ear_s, a.guard_main_pct, a.guard_main_s) if a.guard else None
    if guard:
        guard.out_dir = out
    psutil.cpu_percent(percpu=True)
    psutil.cpu_times_percent()
    procs.sample(1.0)

    meta = {"start": iso(), "pid": os.getpid(), "interval": a.interval, "cpus": psutil.cpu_count(), "cores": psutil.cpu_count(logical=False),
            "python": sys.version.split()[0], "nvml": nv.info(), "pdh": sorted(pdh.counters) if pdh else [], "out": out,
            "guard": {k: getattr(guard, k) for k in ("ear_mb", "card_pct", "ear_s", "main_pct", "main_s", "stack_s")} if guard else None}
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=1)
    print(f"freezelog: writing {os.path.join(out, 'samples.jsonl')} every {a.interval:g}s. Ctrl+C (or create {stop_file}) to stop.", flush=True)

    samples = open(os.path.join(out, "samples.jsonl"), "a", encoding="utf-8", buffering=1)
    t_start = time.perf_counter()
    cpu0 = sum(me.cpu_times()[:2])
    next_at = time.perf_counter() + a.interval
    last = time.perf_counter()
    n = 0
    try:
        while True:
            delay = next_at - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            woke = time.perf_counter()
            late_ms = round((woke - next_at) * 1000)
            dt = woke - last
            last = woke
            t_work = time.perf_counter()
            per_core = psutil.cpu_percent(percpu=True)
            ctp = psutil.cpu_times_percent()
            vm = psutil.virtual_memory()
            rows = procs.sample(dt)
            counters, gpu_pid, gpu_sys = pdh.sample() if pdh else ({}, {}, {})
            for r in rows:
                g = gpu_pid.get(r["pid"])
                if g:
                    r["gpu"] = round(g["gpuPct"], 1)
                    if g.get("eng"):
                        r["gpuEng"] = {k: round(v, 1) for k, v in g["eng"].items() if v >= 0.5}
                    if "gpuMemMB" in g:
                        r["gpuMemMB"] = g["gpuMemMB"]
            nvs = nv.sample() if nv.ok else []
            for g in nvs:
                for pid, u in (g.get("procs") or {}).items():
                    for r in rows:
                        if r["pid"] == pid:
                            r["sm"] = u["sm"]
            rec = {
                "t": iso(), "n": n, "dtMs": round(dt * 1000), "lateMs": late_ms,
                "cpu": {"total": round(100 - ctp.idle, 1), "user": round(ctp.user, 1), "sys": round(ctp.system, 1),
                        "dpc": round(counters.get("dpcPct", getattr(ctp, "dpc", 0)), 1), "int": round(counters.get("intPct", getattr(ctp, "interrupt", 0)), 1),
                        "maxCore": max(per_core) if per_core else 0, "coresOver90": sum(1 for c in per_core if c > 90)},
                "mem": {"usedPct": vm.percent, **perf_info(), "pagefilePct": round(counters.get("pagefilePct", 0), 1),
                        "pagesPerS": round(counters.get("pagesPerS", 0)), "pagesInPerS": round(counters.get("pagesInPerS", 0)),
                        "hardFaultsPerS": round(counters.get("hardFaultsPerS", 0))},
                "disk": {"busyPct": round(100 - min(100, counters.get("diskIdlePct", 100)), 1), "queue": round(counters.get("diskQueue", 0)),
                         "msPerIo": round(counters.get("diskSecPerXfer", 0) * 1000, 1), "MBps": round(counters.get("diskBps", 0) / 2**20, 1)},
                "gpu": {"nvml": nvs, **gpu_sys},
                # worst timer oversleep and longest desktop frame gap in this second (see run_probe)
                "probe": probe.take(),
                "app": [{k: v for k, v in r.items() if k != "name"} for r in rows if r.get("label") and r["label"] != "freezelog"],
                "top": {"cpu": top(rows, "cpu", a.top), "mem": top(rows, "privMB", a.top), "io": top(rows, "ioKBps", a.top), "gpu": top(rows, "gpu", a.top),
                        "vram": top(rows, "gpuMemMB", a.top), "hardFaults": top(rows, "hardFaults", a.top)},
            }
            if guard:
                acts = guard.check(rows, nvs)
                if acts:
                    rec["guard"] = acts
            rec["selfMs"] = round((time.perf_counter() - t_work) * 1000)
            samples.write(json.dumps(rec, separators=(",", ":")) + "\n")
            samples.flush()
            n += 1
            next_at += a.interval
            if next_at < time.perf_counter():  # we fell behind (a stall): realign instead of bursting
                next_at = time.perf_counter() + a.interval
            if os.path.exists(stop_file) or (a.duration and time.perf_counter() - t_start >= a.duration):
                break
    except KeyboardInterrupt:
        pass
    finally:
        probe.stop()
        wall = time.perf_counter() - t_start
        used = sum(me.cpu_times()[:2]) - cpu0
        meta.update({"end": iso(), "samples": n, "wallS": round(wall, 1), "selfCpuS": round(used, 2),
                     "overheadPctOfOneCore": round(used / wall * 100, 2) if wall else None,
                     "overheadPctOfMachine": round(used / wall * 100 / (psutil.cpu_count() or 1), 3) if wall else None})
        with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=1)
        samples.close()
        print(f"freezelog: stopped after {n} samples; own CPU {meta['overheadPctOfOneCore']}% of one core. Analyse with: "
              f"python scripts/freezelog/analyze.py \"{out}\"", flush=True)


if __name__ == "__main__":
    main()
