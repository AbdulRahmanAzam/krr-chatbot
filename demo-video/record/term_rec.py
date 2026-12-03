"""Run a backend binary for real and record every output line with its time.

Usage: python term_rec.py <name> <command...>
Output: takes/term_<name>.json  {"cmd": "...", "lines": [[seconds, text], ...], "exit": code}
The command runs in the repo root; stdout and stderr are merged in order, colours off.
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).parent / "takes"
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")

name, cmd = sys.argv[1], sys.argv[2:]
env = {**os.environ, "NO_COLOR": "1", "CARGO_TERM_COLOR": "never", "CARGO_TERM_PROGRESS_WHEN": "never"}
t0 = time.time()
p = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env)
lines = []
assert p.stdout is not None
for raw in iter(p.stdout.readline, b""):
    text = ANSI.sub("", raw.decode("utf-8", "replace").rstrip("\r\n"))
    lines.append([round(time.time() - t0, 3), text])
p.wait()
shown = " ".join(c if " " not in c else f'"{c}"' for c in cmd)
(OUT / f"term_{name}.json").write_text(json.dumps({"cmd": shown, "lines": lines, "exit": p.returncode}, ensure_ascii=False, indent=0), encoding="utf-8")
print(name, "exit", p.returncode, len(lines), "lines in", round(time.time() - t0, 1), "s")
