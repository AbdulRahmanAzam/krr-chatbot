"""Record the live visualizer in real time, one take per scene.

Chromium (1920x1080) streams CDP screencast frames with their capture timestamps;
the frames become a constant-30fps MP4 whose timing matches the wall clock, so the
backend's real latency is what the viewer sees. A visible cursor follows every mouse
move and ripples on clicks; typing is human-paced.

Usage: python rec.py <take> [<take> ...]      takes: see TAKES below
Output: takes/<take>.mp4 and takes/<take>.json (marks: seconds of each action)
"""

import asyncio
import base64
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

from playwright.async_api import async_playwright

URL = "http://localhost:8787/"
OUT = Path(__file__).parent / "takes"
W, H = 1920, 1080

CURSOR_JS = r"""
(() => {
  const mk = () => {
    if (document.getElementById('__cur')) return;
    const c = document.createElement('div');
    c.id = '__cur';
    c.innerHTML = `<svg width="34" height="34" viewBox="0 0 24 24"><path d="M4 2 L4 19 L8.6 14.8 L11.6 21.6 L14.4 20.4 L11.4 13.8 L17.6 13.8 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    Object.assign(c.style, {position:'fixed', left:'0px', top:'0px', zIndex: 2147483647, pointerEvents:'none',
      transform:'translate(960px,600px)', filter:'drop-shadow(0 3px 5px rgba(0,0,0,.35))'});
    document.documentElement.appendChild(c);
    addEventListener('mousemove', e => { c.style.transform = `translate(${e.clientX-4}px,${e.clientY-2}px)`; }, true);
    addEventListener('mousedown', e => {
      const r = document.createElement('div');
      Object.assign(r.style, {position:'fixed', left:(e.clientX-22)+'px', top:(e.clientY-22)+'px', width:'44px', height:'44px',
        borderRadius:'50%', border:'3px solid #7c3aed', background:'rgba(124,58,237,.18)', zIndex: 2147483646,
        pointerEvents:'none', transition:'transform .45s ease-out, opacity .45s ease-out', transform:'scale(.4)', opacity:'1'});
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(1.6)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 600);
    }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mk); else mk();
})();
"""


class Take:
    def __init__(self, page, t0):
        self.page, self.t0, self.marks, self.pos = page, t0, {}, (960, 600)

    def mark(self, name):
        self.marks[name] = round(time.time() - self.t0, 2)

    async def move(self, x, y, ms=700):
        steps = max(8, ms // 16)
        await self.page.mouse.move(x, y, steps=steps)
        self.pos = (x, y)

    async def click_at(self, x, y, ms=700):
        await self.move(x, y, ms)
        await self.page.wait_for_timeout(180)
        await self.page.mouse.click(x, y)

    async def click(self, locator, ms=700):
        box = await locator.bounding_box()
        await self.click_at(box["x"] + box["width"] * 0.35, box["y"] + box["height"] / 2, ms)

    async def type(self, text, delay=55):
        await self.page.keyboard.type(text, delay=delay)

    async def wait(self, ms):
        await self.page.wait_for_timeout(ms)

    async def wait_text(self, text, timeout=120_000):
        await self.page.get_by_text(text).first.wait_for(timeout=timeout)


# ---------- takes ----------

async def ask_bottom(t: Take, q):
    await t.click_at(900, 1006)
    await t.wait(250)
    await t.type(q)
    await t.wait(350)
    t.mark("enter")
    await t.page.keyboard.press("Enter")


async def take_rag(t: Take):
    """Part A: routed RAG flow with a paraphrased (semantic) question, then the Qdrant store."""
    await t.wait(1500)
    await ask_bottom(t, "Can I get online while I study?")
    await t.page.wait_for_function(
        "(() => { const m = document.body.innerText.match(/(\d+)\/(\d+)/); return m && m[1] === m[2] && +m[1] >= 9; })()",
        timeout=180_000)
    t.mark("final")
    await t.wait(9000)
    t.mark("answer")
    await t.click(t.page.get_by_text("Qdrant Store", exact=True).first)
    t.mark("store")
    await t.wait(6000)


async def take_mcp(t: Take):
    """Part B: the JSON-RPC session over stdio, driven by a search_cafe query."""
    await t.wait(1200)
    await ask_bottom(t, "oat milk")
    await t.page.wait_for_function("document.body.innerText.includes('../secrets.txt')", timeout=120_000)
    await t.wait(9000)
    t.mark("done")


async def run_listed(t: Take, label, settle=6000):
    t.mark(f"click_{label}")
    await t.click(t.page.get_by_text(label, exact=False).first)
    await t.page.wait_for_function("!document.body.innerText.includes(' shown')", timeout=10_000)
    # the clicked item reads 'shown' once the run has ended and the player reached its last step
    await t.page.wait_for_function("document.body.innerText.includes(' shown')", timeout=300_000)
    t.mark(f"done_{label}")
    await t.wait(settle)


async def take_llm(t: Take):
    """Part C: three live questions: a café topic, one not in the documents, an off-topic one."""
    await t.wait(1200)
    for label in sys_args.get("llm", ["Can I bring my dog", "catering services", "capital of France"]):
        await run_listed(t, label)


async def take_react(t: Take):
    """Part D: the challenge request (several tool calls), then a partial-info question."""
    await t.wait(1200)
    for label in sys_args.get("react", ["visit the café with my cat"]):
        await run_listed(t, label, settle=8000)


TAKES = {
    "rag": ("#/rag", take_rag),
    "mcp": ("#/mcp", take_mcp),
    "llm": ("#/llm", take_llm),
    "react": ("#/react", take_react),
    "react2": ("#/react", take_react),
}
sys_args = {}


async def record(name):
    route, fn = TAKES[name]
    frames_dir = OUT / f"{name}_frames"
    shutil.rmtree(frames_dir, ignore_errors=True)
    frames_dir.mkdir(parents=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(args=[f"--window-size={W},{H}"])
        ctx = await b.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
        await ctx.add_init_script(CURSOR_JS)
        page = await ctx.new_page()
        # fresh session so the RAG memory and history start empty
        await page.goto(URL + "?session=demo" + str(int(time.time())) + route)
        await page.wait_for_timeout(1500)
        cdp = await ctx.new_cdp_session(page)
        frames = []

        async def on_frame(ev):
            ts = ev["metadata"]["timestamp"]
            i = len(frames)
            (frames_dir / f"{i:06d}.jpg").write_bytes(base64.b64decode(ev["data"]))
            frames.append(ts)
            await cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})

        cdp.on("Page.screencastFrame", lambda ev: asyncio.ensure_future(on_frame(ev)))
        await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": W, "maxHeight": H, "everyNthFrame": 1})
        t0 = time.time()
        t = Take(page, t0)
        await page.mouse.move(960, 600)
        try:
            await fn(t)
        finally:
            t_stop = time.time()
            await cdp.send("Page.stopScreencast")
            await page.wait_for_timeout(300)
            await b.close()
    # timestamps -> concat list with real durations -> CFR 30 fps
    start = frames[0]
    lst = frames_dir / "list.txt"
    with lst.open("w") as f:
        for i, ts in enumerate(frames):
            nxt = frames[i + 1] if i + 1 < len(frames) else max(t_stop, ts + 1 / 30)
            f.write(f"file '{i:06d}.jpg'\nduration {max(nxt - ts, 0.001):.4f}\n")
        f.write(f"file '{len(frames) - 1:06d}.jpg'\n")
    out = OUT / f"{name}.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "16", str(out)], check=True)
    offset = start - t0  # screencast clock and wall clock both in seconds since epoch
    marks = {k: round(v - offset, 2) for k, v in t.marks.items()}
    (OUT / f"{name}.json").write_text(json.dumps({"frames": len(frames), "span": round(t_stop - start, 2), "marks": marks}, indent=1))
    print(name, len(frames), "frames,", round(t_stop - start, 1), "s", marks)


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        if "=" in arg:
            k, v = arg.split("=", 1)
            sys_args[k] = v.split("|")
    for name in [a for a in sys.argv[1:] if "=" not in a]:
        asyncio.run(record(name))
