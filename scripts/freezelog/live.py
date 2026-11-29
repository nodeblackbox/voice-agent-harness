"""Live view while you test: one line per reply with the prompt size and the memory of each part of the app,
and the change since the previous reply, so growth per message is visible as it happens.

    python scripts/freezelog/live.py [RUN_DIR] [--logs APP_LOGS_DIR]

Reads the freeze logger's samples (latest run by default) and the app's newest session trace; also
writes the lines to <run>/live.log. Ctrl+C to stop. Stdlib only.
"""
from __future__ import annotations

import argparse
import json
import os
import time

import analyze as A  # same folder


def tail(path: str, pos: int) -> tuple[list[str], int]:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            f.seek(pos)
            data = f.read()
            # keep a partial last line for the next read
            cut = data.rfind("\n") + 1
            return data[:cut].splitlines(), pos + len(data[:cut].encode("utf-8"))
    except FileNotFoundError:
        return [], pos


def newest_trace(logs: str) -> str | None:
    d = os.path.join(logs, "sessions")
    if not os.path.isdir(d):
        return None
    files = [os.path.join(d, f) for f in os.listdir(d) if f.endswith(".jsonl")]
    return max(files, key=os.path.getmtime) if files else None


def snapshot(s: dict) -> dict:
    nv = (s.get("gpu", {}).get("nvml") or [{}])[0]
    out = {"cardMB": nv.get("vramUsedMB", 0), "availMB": s["mem"].get("availMB", 0),
           "commitPct": round(100 * s["mem"].get("commitMB", 0) / max(1, s["mem"].get("commitLimitMB", 1)))}
    for label in ("ear", "mouth", "electron-main", "renderer", "gpu-process"):
        p = A.app_proc(s, label)
        out[f"{label}.priv"] = p.get("privMB", 0)
        out[f"{label}.vram"] = p.get("gpuMemMB", 0)
        out[f"{label}.cpu"] = p.get("cpu", 0)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("run", nargs="?")
    ap.add_argument("--logs", default=A.default_logs())
    a = ap.parse_args()
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    run = a.run or open(os.path.join(repo, ".freezelog", "latest.txt"), encoding="utf-8").read().strip()
    out = open(os.path.join(run, "live.log"), "a", encoding="utf-8", buffering=1)

    def say(line: str) -> None:
        print(line, flush=True)
        out.write(line + "\n")

    s_pos = 0
    trace, t_pos = None, 0
    last: dict | None = None
    prev_turn: dict | None = None
    turns = 0
    ctx_tokens = None
    stalls: list[int] = []
    last_beat = 0.0
    say(f"live: {run}; app logs {a.logs}")
    while True:
        lines, s_pos = tail(os.path.join(run, "samples.jsonl"), s_pos)
        for ln in lines:
            try:
                s = json.loads(ln)
            except json.JSONDecodeError:
                continue
            last = {"t": s["t"][11:19], **snapshot(s), "gap": s.get("probe", {}).get("frameGapMs", 0)}
            if s.get("guard"):
                for g in s["guard"]:
                    say(f"{last['t']} GUARD {g}")
            if last["gap"] >= A.FRAME_GAP_MS:
                say(f"{last['t']} STUTTER desktop frame gap {last['gap']:.0f} ms (card {last['cardMB']} MB, ear VRAM {last['ear.vram']} MB, main CPU {last['electron-main.cpu']:.0f}%)")
        t = newest_trace(a.logs)
        if t != trace:
            trace, t_pos = t, os.path.getsize(t) if t else 0
            if t:
                say(f"(following {os.path.basename(t)})")
        if trace:
            evs, t_pos = tail(trace, t_pos)
            for ln in evs:
                try:
                    e = json.loads(ln)
                except json.JSONDecodeError:
                    continue
                ev = e.get("ev", "")
                if ev == "turn.context":
                    ctx_tokens = e.get("estimateTokens")
                elif ev == "perf.accessibility":
                    say(f"{e['t'][11:19]} ACCESSIBILITY {'ON: another program is reading the app window (UI Automation)' if e.get('on') else 'off'}")
                elif ev == "perf.stall":
                    stalls.append(e.get("ms", 0))
                    if e.get("ms", 0) >= 1000:
                        say(f"{e['t'][11:19]} MAIN FROZE {e['ms']} ms")
                elif ev in ("turn.end", "turn.cancel") and last:
                    turns += 1
                    cur = dict(last)
                    d = (lambda k: cur[k] - prev_turn[k]) if prev_turn else (lambda k: 0)
                    say(f"{e['t'][11:19]} reply {turns:3d} {ev[5:]:6s} prompt~{ctx_tokens or '?'} tok | "
                        f"ear VRAM {cur['ear.vram']} ({d('ear.vram'):+}) RAM {cur['ear.priv']} ({d('ear.priv'):+}) | "
                        f"main {cur['electron-main.priv']} ({d('electron-main.priv'):+}) renderer {cur['renderer.priv']} ({d('renderer.priv'):+}) "
                        f"gpu-proc {cur['gpu-process.priv']} ({d('gpu-process.priv'):+}) MB | card {cur['cardMB']} MB, free RAM {cur['availMB']} MB, "
                        f"commit {cur['commitPct']}% | main stalls {len(stalls)} (worst {max(stalls, default=0)} ms)")
                    prev_turn = cur
                    stalls = []
        if last and time.time() - last_beat > 60:
            last_beat = time.time()
            say(f"{last['t']} ... card {last['cardMB']} MB, ear VRAM {last['ear.vram']} MB, free RAM {last['availMB']} MB, main CPU {last['electron-main.cpu']:.0f}%")
        time.sleep(1)


if __name__ == "__main__":
    main()
