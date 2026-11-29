"""Read one freezelog run and say what happened around each stall.

    python scripts/freezelog/analyze.py [RUN_DIR] [--logs APP_LOGS_DIR] [--out report.md]

RUN_DIR defaults to the latest run (.freezelog/latest.txt). APP_LOGS_DIR defaults to the app's logs
folder (VA_USER_DATA/logs if set, else %APPDATA%/Voice Agent/logs). Stdlib only.

A "stall" is any second where the desktop went 50 ms or more without a new frame (the mouse sticking
for a couple of frames), the 10 ms timer probe overslept by 50 ms, the sampler itself woke late, or the
app traced a frozen process. For each cluster of stalls it prints the samples from 6 s before to 3 s
after, what rose most against the seconds before it, and the app's own events in that window. It ends
with a table: how often each suspect condition (VRAM full, RAM short, paging, disk busy, GPU busy, the
ear or Kokoro busy on the GPU, a DPC storm) held in stall seconds versus normal seconds.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import subprocess
import sys
from datetime import datetime, timedelta, timezone

FRAME_GAP_MS = 50     # >= 2 frames at 60 Hz without a new desktop frame
TIMER_MS = 50         # the 10 ms timer probe woke 50 ms late
LATE_MS = 400         # the sampler itself woke this late
APP_EVENTS = re.compile(r"^(perf\.|sidecar\.|ear\.(ready|bargein|final|error|status|stats)|tts\.(kokoro_state|route|sentence|voice_slow)|turn\.(start|cancel|continuation|merged|resume|drain_timeout|first_audio|late_bargein|error)|playback\.|app\.crash|state$)")
APP_LOG = re.compile(r"\[(renderer:perf|renderer:playback|kokoro|sidecar|ear|agent|tts)\]")


def parse_t(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def default_logs() -> str:
    ud = os.environ.get("VA_USER_DATA")
    if ud:
        return os.path.join(ud, "logs")
    return os.path.join(os.environ.get("APPDATA", ""), "Voice Agent", "logs")


def load_samples(run: str) -> list[dict]:
    out = []
    with open(os.path.join(run, "samples.jsonl"), encoding="utf-8") as f:
        for line in f:
            try:
                s = json.loads(line)
            except json.JSONDecodeError:
                continue  # a line cut by a hard reset
            s["_t"] = parse_t(s["t"])
            out.append(s)
    return out


def windows_events(start: datetime, end: datetime, run: str) -> list[dict]:
    """Display driver resets (4101, nvlddmkm), WHEA, resource exhaustion, app hangs, live kernel events."""
    ps = r"""
$s=[datetime]::Parse('%s').ToLocalTime(); $e=[datetime]::Parse('%s').ToLocalTime()
$q=@(
 @{LogName='System'; ProviderName='Display','nvlddmkm','Microsoft-Windows-WHEA-Logger','Microsoft-Windows-Resource-Exhaustion-Detector','Microsoft-Windows-Kernel-Power','disk','Ntfs','Microsoft-Windows-Dxgkrnl'; StartTime=$s; EndTime=$e},
 @{LogName='Application'; ProviderName='Application Hang','Application Error','Windows Error Reporting'; StartTime=$s; EndTime=$e}
)
$r=foreach($f in $q){ try { Get-WinEvent -FilterHashtable $f -ErrorAction Stop } catch {} }
$r | Where-Object { $_.ProviderName -ne 'Windows Error Reporting' -or $_.Message -match 'LiveKernelEvent|AppHang|Hang' } |
 ForEach-Object { [pscustomobject]@{ t=$_.TimeCreated.ToUniversalTime().ToString('o'); provider=$_.ProviderName; id=$_.Id; level=$_.LevelDisplayName; msg=(($_.Message -replace '\s+',' ') | ForEach-Object { if ($_.Length -gt 300) { $_.Substring(0,300) } else { $_ } }) } } |
 ConvertTo-Json -Compress
""" % ((start - timedelta(seconds=5)).isoformat(), (end + timedelta(seconds=5)).isoformat())
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], capture_output=True, text=True, timeout=120)
        data = json.loads(r.stdout) if r.stdout.strip() else []
    except Exception as exc:  # noqa: BLE001
        print(f"(Windows events unavailable: {exc})", file=sys.stderr)
        data = []
    if isinstance(data, dict):
        data = [data]
    for d in data:
        d["_t"] = parse_t(d["t"][:26] + "+00:00") if "+" not in d["t"][19:] else parse_t(d["t"])
    with open(os.path.join(run, "events.json"), "w", encoding="utf-8") as f:
        json.dump([{k: v for k, v in d.items() if k != "_t"} for d in data], f, indent=1)
    return data


def app_events(logs: str, start: datetime, end: datetime) -> list[dict]:
    out = []
    sess = os.path.join(logs, "sessions")
    lo, hi = start - timedelta(seconds=10), end + timedelta(seconds=10)
    if os.path.isdir(sess):
        for name in os.listdir(sess):
            p = os.path.join(sess, name)
            if not name.endswith(".jsonl") or datetime.fromtimestamp(os.path.getmtime(p), timezone.utc) < lo:
                continue
            with open(p, encoding="utf-8", errors="replace") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                        t = parse_t(e["t"])
                    except Exception:  # noqa: BLE001
                        continue
                    if lo <= t <= hi and APP_EVENTS.match(e.get("ev", "")):
                        out.append({"_t": t, "src": "trace", "text": brief(e)})
    app_log = os.path.join(logs, "app.log")
    if os.path.exists(app_log):
        with open(app_log, encoding="utf-8", errors="replace") as f:
            for line in f:
                if not APP_LOG.search(line):
                    continue
                try:
                    t = parse_t(line[:24])
                except ValueError:
                    continue
                if lo <= t <= hi:
                    out.append({"_t": t, "src": "app.log", "text": line[25:].strip()[:220]})
    out.sort(key=lambda e: e["_t"])
    return out


def cpu_profiles(logs: str, start: datetime, end: datetime) -> list[str]:
    """Main-process CPU profiles saved during stalls (VA_PERF=1): the functions that took the time."""
    out = []
    d = os.path.join(logs, "perf")
    if not os.path.isdir(d):
        return out
    for name in sorted(os.listdir(d)):
        p = os.path.join(d, name)
        if not name.endswith(".cpuprofile"):
            continue
        t = datetime.fromtimestamp(os.path.getmtime(p), timezone.utc)
        if not (start - timedelta(seconds=10) <= t <= end + timedelta(seconds=10)):
            continue
        try:
            prof = json.load(open(p, encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        nodes = {n["id"]: n for n in prof.get("nodes", [])}
        parent = {c: n["id"] for n in prof.get("nodes", []) for c in n.get("children", [])}
        self_us: dict[int, float] = {}
        for sid, dt in zip(prof.get("samples", []), prof.get("timeDeltas", [])):
            self_us[sid] = self_us.get(sid, 0) + dt
        by_fn: dict[str, float] = {}
        for nid, us in self_us.items():
            cf = nodes[nid]["callFrame"]
            key = f"{cf.get('functionName') or '(anonymous)'} {os.path.basename(cf.get('url', '')) or ''}:{cf.get('lineNumber', 0) + 1}"
            by_fn[key] = by_fn.get(key, 0) + us
        total = sum(by_fn.values()) or 1
        out.append(f"### {name}")
        for k, us in sorted(by_fn.items(), key=lambda kv: -kv[1])[:10]:
            out.append(f"- {us / 1000:8.0f} ms ({100 * us / total:4.1f}%) {k}")
        # the heaviest JS frame's call path, so it is clear who called it
        heavy = [(us, nid) for nid, us in self_us.items() if nodes[nid]["callFrame"].get("url")]
        if heavy:
            _, nid = max(heavy)
            path = []
            while nid in nodes and len(path) < 12:
                cf = nodes[nid]["callFrame"]
                if cf.get("functionName") not in ("(root)",):
                    path.append(f"{cf.get('functionName') or '(anonymous)'} ({os.path.basename(cf.get('url', ''))}:{cf.get('lineNumber', 0) + 1})")
                nid = parent.get(nid)
            out.append("  called from: " + " <- ".join(path))
    return out


def brief(e: dict) -> str:
    skip = {"t", "sid", "turn", "ev", "checks", "text", "spokenText", "unspokenText", "metrics", "procs", "userText"}
    kv = " ".join(f"{k}={json.dumps(v)[:60]}" for k, v in e.items() if k not in skip)
    return f"{e['ev']} {kv}"[:220]


def app_proc(s: dict, label: str) -> dict:
    """Sum of the app's processes with this label (the venv launcher plus the real Python)."""
    rows = [r for r in s.get("app", []) if r.get("label") == label]
    if not rows:
        return {}
    return {"cpu": sum(r.get("cpu", 0) for r in rows), "privMB": sum(r.get("privMB", 0) for r in rows),
            "gpu": max((r.get("gpu", 0) for r in rows), default=0), "gpuMemMB": sum(r.get("gpuMemMB", 0) for r in rows),
            "hardFaults": sum(r.get("hardFaults", 0) for r in rows)}


def flat(s: dict) -> dict:
    """The numbers compared between stall seconds and the seconds before."""
    nv = (s.get("gpu", {}).get("nvml") or [{}])[0]
    f = {
        "frameGapMs": s.get("probe", {}).get("frameGapMs", 0), "timerMs": s.get("probe", {}).get("timerMs", 0), "lateMs": s.get("lateMs", 0),
        "cpu%": s["cpu"]["total"], "dpc%": s["cpu"]["dpc"], "int%": s["cpu"]["int"], "maxCore%": s["cpu"]["maxCore"],
        "availMB": s["mem"].get("availMB", 0), "commit%": round(100 * s["mem"].get("commitMB", 0) / max(1, s["mem"].get("commitLimitMB", 1))),
        "pagesIn/s": s["mem"].get("pagesInPerS", 0), "hardFaults/s": s["mem"].get("hardFaultsPerS", 0),
        "disk%": s["disk"]["busyPct"], "diskQ": s["disk"]["queue"], "diskMs": s["disk"]["msPerIo"],
        "gpu%": nv.get("util", 0), "vramMB": nv.get("vramUsedMB", 0), "vramTotalMB": nv.get("vramTotalMB", 0), "gpuW": nv.get("powerW", 0),
    }
    for label in ("ear", "mouth", "renderer", "gpu-process", "electron-main"):
        p = app_proc(s, label)
        for k in ("cpu", "gpu", "gpuMemMB", "privMB", "hardFaults"):
            if p:
                f[f"{label}.{k}"] = p[k]
    return f


def is_stall(s: dict, interval_ms: int) -> list[str]:
    why = []
    p = s.get("probe", {})
    if p.get("frameGapMs", 0) >= FRAME_GAP_MS:
        why.append(f"desktop frame gap {p['frameGapMs']:.0f} ms")
    if p.get("timerMs", 0) >= TIMER_MS:
        why.append(f"timer {p['timerMs']:.0f} ms late")
    if s.get("lateMs", 0) >= LATE_MS or s.get("dtMs", 0) >= interval_ms * 1.8:
        why.append(f"sampler {s.get('dtMs')} ms between samples")
    return why


def fmt_row(s: dict) -> str:
    f = flat(s)
    ear, mouth = app_proc(s, "ear"), app_proc(s, "mouth")
    return (f"{s['t'][11:19]} gap={f['frameGapMs']:>5.0f} tmr={f['timerMs']:>4.0f} cpu={f['cpu%']:>5.1f} dpc={f['dpc%']:>4.1f} "
            f"avail={f['availMB']:>6} commit={f['commit%']:>3}% pgIn={f['pagesIn/s']:>6} disk={f['disk%']:>5.1f}%/q{f['diskQ']} "
            f"gpu={f['gpu%']:>3}% vram={f['vramMB']:>5} "
            f"ear[cpu={ear.get('cpu', 0):>5.0f} gpu={ear.get('gpu', 0):>4.0f} vram={ear.get('gpuMemMB', 0):>5} priv={ear.get('privMB', 0):>6}] "
            f"mouth[gpu={mouth.get('gpu', 0):>3.0f} vram={mouth.get('gpuMemMB', 0):>5}]")


SUSPECTS = {
    "VRAM over 95% full": lambda f: f["vramTotalMB"] and f["vramMB"] > 0.95 * f["vramTotalMB"],
    "RAM available under 4 GB": lambda f: f["availMB"] < 4096,
    "commit over 90% of limit": lambda f: f["commit%"] > 90,
    "paging in over 1000 pages/s": lambda f: f["pagesIn/s"] > 1000,
    "disk over 80% busy": lambda f: f["disk%"] > 80,
    "GPU over 80% busy": lambda f: f["gpu%"] > 80,
    "ear busy on the GPU (>20%)": lambda f: f.get("ear.gpu", 0) > 20,
    "ear using CPU (>100% of a core)": lambda f: f.get("ear.cpu", 0) > 100,
    "ear hard-faulting (>100/s)": lambda f: f.get("ear.hardFaults", 0) > 100,
    "Kokoro busy on the GPU (>20%)": lambda f: f.get("mouth.gpu", 0) > 20,
    "renderer using CPU (>80% of a core)": lambda f: f.get("renderer.cpu", 0) > 80,
    "DPC+interrupt over 5%": lambda f: f["dpc%"] + f["int%"] > 5,
    "a core over 95%": lambda f: f["maxCore%"] > 95,
}


def rises(before: list[dict], during: list[dict], s_during: list[dict]) -> list[str]:
    """What rose most in the stall seconds against the median of the seconds before."""
    out = []
    if not before or not during:
        return out
    keys = set().union(*[f.keys() for f in during])
    for k in sorted(keys):
        if k in ("frameGapMs", "timerMs", "lateMs", "vramTotalMB"):
            continue
        b = statistics.median([f.get(k, 0) for f in before])
        d = max(f.get(k, 0) for f in during) if k != "availMB" else min(f.get(k, 0) for f in during)
        delta = d - b
        if k == "availMB":
            if delta < -500:
                out.append(f"{k} fell {b:.0f} -> {d:.0f}")
        elif abs(delta) >= max(5, 0.5 * abs(b)) and d > b:
            out.append(f"{k} rose {b:.0f} -> {d:.0f}")
    # biggest per-process movers (any process, not only the app's)
    def per_pid(ss: list[dict], key: str) -> dict:
        m: dict = {}
        for s in ss:
            for cat in s.get("top", {}).values():
                for r in cat:
                    if key in r:
                        m.setdefault((r["pid"], r.get("label") or r["name"]), []).append(r[key])
        return m
    for key, unit in (("cpu", "% core"), ("gpu", "% GPU"), ("hardFaults", " hard faults/s"), ("ioKBps", " KB/s")):
        dur = per_pid(s_during, key)
        for (pid, name), vals in sorted(dur.items(), key=lambda kv: -max(kv[1]))[:2]:
            if max(vals) > (50 if key == "cpu" else 20 if key == "gpu" else 200 if key == "hardFaults" else 20000):
                out.append(f"top {key}: {name} (pid {pid}) {max(vals):.0f}{unit}")
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("run", nargs="?")
    ap.add_argument("--logs", default=default_logs())
    ap.add_argument("--out")
    ap.add_argument("--max-clusters", type=int, default=12)
    a = ap.parse_args()
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    run = a.run
    if not run:
        with open(os.path.join(repo, ".freezelog", "latest.txt"), encoding="utf-8") as f:
            run = f.read().strip()
    meta = json.load(open(os.path.join(run, "meta.json"), encoding="utf-8"))
    samples = load_samples(run)
    if not samples:
        sys.exit("no samples")
    interval_ms = int(meta.get("interval", 1) * 1000)
    start, end = samples[0]["_t"], samples[-1]["_t"]
    lines: list[str] = []
    say = lines.append

    say(f"# Freeze log {os.path.basename(run)}")
    say(f"{start:%Y-%m-%d %H:%M:%S}Z to {end:%H:%M:%S}Z, {len(samples)} samples; GPU {', '.join(meta.get('nvml', {}).get('gpus', []))} driver {meta.get('nvml', {}).get('driver', '?')}; "
        f"logger cost {meta.get('overheadPctOfOneCore', '?')}% of one core")

    events = windows_events(start, end, run)
    app = app_events(a.logs, start, end)
    flats = [flat(s) for s in samples]
    stall_idx = [i for i, s in enumerate(samples) if is_stall(s, interval_ms)]
    app_stalls = [e for e in app if e["text"].startswith(("perf.stall", "perf.unresponsive")) or "renderer stalled" in e["text"]]

    say("")
    say(f"## Stalls: {len(stall_idx)} seconds")
    gaps = [f["frameGapMs"] for f in flats]
    say(f"Desktop frame gap per second: median {statistics.median(gaps):.0f} ms, worst {max(gaps):.0f} ms; seconds with a gap >= {FRAME_GAP_MS} ms: "
        f"{sum(g >= FRAME_GAP_MS for g in gaps)}, >= 100 ms: {sum(g >= 100 for g in gaps)}, >= 250 ms: {sum(g >= 250 for g in gaps)}.")
    say(f"Sampler gaps (it could not run on time): {sum(1 for s in samples if s.get('dtMs', 0) >= interval_ms * 1.8)}; "
        f"timer probe late >= {TIMER_MS} ms: {sum(f['timerMs'] >= TIMER_MS for f in flats)}; app froze (perf.stall/renderer stalled/unresponsive): {len(app_stalls)}.")
    if events:
        say("")
        say("## Windows events in this window")
        for e in events:
            say(f"- {e['t'][11:19]} {e['provider']} {e['id']} {e['level']}: {e['msg'][:200]}")
    else:
        say("No display-driver resets (4101/nvlddmkm), WHEA errors, resource-exhaustion warnings or app hangs were logged by Windows in this window.")

    # clusters of stall seconds
    clusters: list[list[int]] = []
    for i in stall_idx:
        if clusters and i - clusters[-1][-1] <= 3:
            clusters[-1].append(i)
        else:
            clusters.append([i])
    clusters.sort(key=lambda c: -max(flats[i]["frameGapMs"] + flats[i]["timerMs"] + flats[i]["lateMs"] for i in c))
    for c in sorted(clusters[: a.max_clusters], key=lambda c: c[0]):
        lo, hi = max(0, c[0] - 6), min(len(samples), c[-1] + 4)
        before = [flats[i] for i in range(max(0, c[0] - 10), max(0, c[0] - 2))]
        during = [flats[i] for i in c]
        say("")
        say(f"## Stall at {samples[c[0]]['t'][11:19]}Z ({len(c)} s): {'; '.join(is_stall(samples[c[0]], interval_ms))}")
        r = rises(before, during, [samples[i] for i in c])
        say("What changed: " + ("; ".join(r) if r else "nothing stood out against the seconds before"))
        say("```")
        for i in range(lo, hi):
            say(("> " if i in c else "  ") + fmt_row(samples[i]))
        say("```")
        t0, t1 = samples[lo]["_t"], samples[hi - 1]["_t"] + timedelta(seconds=1)
        near = [e for e in app if t0 <= e["_t"] <= t1]
        if near:
            say("App events:")
            for e in near[:25]:
                say(f"- {e['_t']:%H:%M:%S.%f}"[:-3] + f" {e['text']}")
        win_ev = [e for e in events if t0 - timedelta(seconds=5) <= e["_t"] <= t1]
        for e in win_ev:
            say(f"- WINDOWS {e['t'][11:19]} {e['provider']} {e['id']}: {e['msg'][:160]}")

    profiles = cpu_profiles(a.logs, start, end)
    say("")
    if profiles:
        say("## Where the main process spent its frozen time (CPU profiles, VA_PERF=1)")
        lines.extend(profiles)
    elif app_stalls:
        say("The app's main process froze but no CPU profile was saved: start the app with VA_PERF=1 to capture one.")

    say("")
    say("## Suspects: how often each held in stall seconds vs the rest")
    stall_set = set(stall_idx)
    say("| condition | stall seconds | other seconds |")
    say("|---|---|---|")
    for name, test in SUSPECTS.items():
        a_n = sum(1 for i in stall_set if test(flats[i]))
        b_n = sum(1 for i in range(len(flats)) if i not in stall_set and test(flats[i]))
        a_d, b_d = max(1, len(stall_set)), max(1, len(flats) - len(stall_set))
        say(f"| {name} | {a_n}/{len(stall_set)} ({100 * a_n / a_d:.0f}%) | {b_n}/{len(flats) - len(stall_set)} ({100 * b_n / b_d:.0f}%) |")

    say("")
    say("## The app's processes over the run (one line per process; two copies of the app show twice)")
    per: dict[tuple, list[dict]] = {}
    for s in samples:
        for r in s.get("app", []):
            if r.get("label") in ("ear", "mouth", "renderer", "gpu-process", "electron-main"):
                per.setdefault((r["label"], r["pid"]), []).append({**r, "_t": s["t"]})
    for (label, pid), ps in sorted(per.items()):
        if max(p.get("privMB", 0) for p in ps) < 50:
            continue  # a venv launcher: the real Python is its child
        say(f"- {label} pid {pid} ({ps[0]['_t'][11:19]}-{ps[-1]['_t'][11:19]}): CPU max {max(p.get('cpu', 0) for p in ps):.0f}% of a core, "
            f"GPU max {max(p.get('gpu', 0) for p in ps):.0f}%, VRAM {min(p.get('gpuMemMB', 0) for p in ps)}-{max(p.get('gpuMemMB', 0) for p in ps)} MB, "
            f"private {min(p.get('privMB', 0) for p in ps)}-{max(p.get('privMB', 0) for p in ps)} MB, hard faults max {max(p.get('hardFaults', 0) for p in ps)}/s")
    text = "\n".join(lines)
    out = a.out or os.path.join(run, "report.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write(text + "\n")
    print(text)
    print(f"\n(report written to {out})")


if __name__ == "__main__":
    main()
