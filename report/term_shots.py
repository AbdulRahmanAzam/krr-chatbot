"""Turns slices of the recorded outputs in results/ into terminal-style PNGs for the report.

    python report/term_shots.py            (run from the project root)
"""
import html
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "report" / "img"

# name -> (window title, command, [(results file, first line, last line)], max columns)
SHOTS = {
    "a_retrieval": ("part-a", "cargo run --bin part-a",
                    [("part_a.txt", 3, 28)], 110),
    "a_chunking": ("part-a", "cargo run --bin part-a   (step 4: chunking, step 5: top-K)",
                   [("part_a.txt", 126, 134), ("part_a.txt", 146, 153)], 110),
    "b_wire": ("part-b", "cargo run --bin part-b -- --demo",
               [("part_b.txt", 6, 15), ("part_b.txt", 17, 24)], 150),
    "c_flow": ("part-c", "cargo run --bin part-c",
               [("part_c.txt", 97, 113), ("part_c.txt", 130, 144)], 120),
    "d_errors": ("part-d", "cargo run --bin part-d -- --errors",
                 [("part_d.txt", 358, 371)], 125),
}


def colour(line: str) -> str:
    s = html.escape(line)
    s = re.sub(r"(✓)", r'<span class="ok">\1</span>', s)
    s = re.sub(r"(✗|ERROR|Error:)", r'<span class="bad">\1</span>', s)
    s = re.sub(r"^(\s*)(→)", r'\1<span class="req">\2</span>', s)
    s = re.sub(r"^(\s*)(←)", r'\1<span class="res">\2</span>', s)
    s = re.sub(r"(\[Iteration \d+/\d+\]|─── Q\d+:|\[\d/6\]|Answer:|Final Answer)", r'<b class="hd">\1</b>', s)
    s = re.sub(r"(\[0\.\d{4}\])", r'<span class="num">\1</span>', s)
    return s


def lines_for(slices, width):
    out = []
    for i, (name, a, b) in enumerate(slices):
        if i:
            out.append("  ⋮")
        text = (ROOT / "results" / name).read_text(encoding="utf-8").splitlines()[a - 1:b]
        for ln in text:
            if "Rate limited" in ln:
                continue
            out.append(ln if len(ln) <= width else ln[: width - 1] + "…")
    return out


PAGE = """<!doctype html><meta charset="utf-8"><style>
body{{margin:0;background:#fff;font-family:'Cascadia Mono',Consolas,monospace}}
.win{{display:inline-block;background:#1e1f24;border-radius:8px;overflow:hidden;min-width:700px}}
.bar{{background:#2d2f36;color:#9aa0aa;font:12px 'Segoe UI',sans-serif;padding:7px 12px}}
.bar i{{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;background:#555}}
pre{{margin:0;padding:12px 16px 14px;color:#d7dae0;font-size:13px;line-height:1.38}}
.cmd{{color:#8fd18f}} .ok{{color:#6fd07a}} .bad{{color:#ff7b72}} .req{{color:#79c0ff}}
.res{{color:#e3b341}} .hd{{color:#fff}} .num{{color:#d2a8ff}}
</style><div class="win"><div class="bar"><i></i><i></i><i></i>&nbsp;{title} — PowerShell</div>
<pre><span class="cmd">PS ai-eng-a3&gt; {cmd}</span>
{body}</pre></div>"""


def render(name, title, cmd, body_lines):
    page = PAGE.format(title=title, cmd=html.escape(cmd), body="\n".join(colour(l) for l in body_lines))
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": 1400, "height": 400}, device_scale_factor=2)
        pg.set_content(page)
        pg.locator(".win").screenshot(path=str(OUT / f"{name}.png"))
        b.close()
    print("wrote", name)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    only = set(sys.argv[1:])
    for name, (title, cmd, slices, width) in SHOTS.items():
        if not only or name in only:
            render(name, title, cmd, lines_for(slices, width))
    # The challenge trace is cut from part_d_challenge.txt by its own markers.
    if not only or "d_trace" in only:
        src = (ROOT / "results" / "part_d_challenge.txt").read_text(encoding="utf-8").splitlines()
        start = next(i for i, l in enumerate(src) if "[Iteration 1/" in l)
        keep, in_thought = [], False
        for l in src[start:]:
            t = l.strip()
            if "Rate limited" in l or not t and in_thought:
                continue
            if t.startswith("💭"):
                in_thought = True
            elif t.startswith(("🔧", "👁", "[Iteration", "(top_k", "┌")):
                in_thought = False
            elif in_thought:
                continue  # keep only the first line of each thought
            keep.append(l if len(l) <= 125 else l[:124] + "…")
            if "Final Answer" in l:
                keep.append("  │ (answer shown in the report text)")
                break
        render("d_trace", "part-d", 'cargo run --bin part-d -- "<challenge question>"', keep)
