"""Native call stacks of a stuck process, without stopping it: cdb (Debugging Tools for Windows) attaches
non-invasively (-pv), prints every thread's stack and the busiest threads, and detaches.

    python scripts/freezelog/stacks.py PID [OUT_FILE] [--samples 3]

Symbols come from Microsoft's and Electron's public symbol servers into %LOCALAPPDATA%/freezelog-symbols
(the first run downloads them and can take a few minutes; later runs are quick). The guard in
freezelog.py calls this on its own when the app's main process stays pinned.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import time

CANDIDATES = [
    r"C:\Program Files (x86)\Windows Kits\10\Debuggers\x64\cdb.exe",
    r"C:\Program Files\Windows Kits\10\Debuggers\x64\cdb.exe",
]


def find_cdb() -> str | None:
    for c in [os.environ.get("CDB_PATH", ""), shutil.which("cdb.exe") or "", *CANDIDATES]:
        if c and os.path.exists(c):
            return c
    return None


def capture(pid: int, out: str, samples: int = 3, gap_s: float = 1.0, timeout_s: int = 600) -> str:
    cdb = find_cdb()
    if not cdb:
        msg = "cdb.exe not found (install Debugging Tools for Windows, or set CDB_PATH)"
        open(out, "w", encoding="utf-8").write(msg + "\n")
        return msg
    cache = os.path.join(os.environ.get("LOCALAPPDATA", "."), "freezelog-symbols")
    os.makedirs(cache, exist_ok=True)
    sym = f"srv*{cache}*https://msdl.microsoft.com/download/symbols;srv*{cache}*https://symbols.electronjs.org"
    # !runaway: CPU time per thread (finds the spinning one); ~* kc 40: every thread's stack, function names only
    cmds = ".symopt+0x10; !runaway 3; ~* kc 40; qd"
    with open(out, "w", encoding="utf-8") as f:
        for i in range(samples):
            f.write(f"===== sample {i + 1} of {samples} at {time.strftime('%H:%M:%S')} (pid {pid}) =====\n")
            f.flush()
            try:
                r = subprocess.run([cdb, "-pv", "-p", str(pid), "-y", sym, "-c", cmds], capture_output=True, text=True,
                                   timeout=timeout_s, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                f.write(r.stdout[-400_000:])
                if r.stderr:
                    f.write("\n[stderr]\n" + r.stderr[-4000:])
            except subprocess.TimeoutExpired:
                f.write(f"(cdb timed out after {timeout_s} s, probably downloading symbols)\n")
            except Exception as exc:  # noqa: BLE001
                f.write(f"(cdb failed: {exc})\n")
            f.flush()
            if i + 1 < samples:
                time.sleep(gap_s)
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("pid", type=int)
    ap.add_argument("out", nargs="?")
    ap.add_argument("--samples", type=int, default=3)
    a = ap.parse_args()
    print(capture(a.pid, a.out or f"stacks-{a.pid}-{time.strftime('%H%M%S')}.txt", a.samples))
