"""Replay a recorded terminal run in real time -> takes/term_<name>.mp4 (+ .json with marks).

Usage: python term_render.py <name> "<badge label>"
Each output line appears at the second it was printed (after the command is typed).
"""
import asyncio
import base64
import json
import subprocess
import sys
from pathlib import Path

from playwright.async_api import async_playwright

HERE = Path(__file__).parent
TAKES = HERE / "takes"
FPS = 30


async def main(name, label):
    rec = json.loads((TAKES / f"term_{name}.json").read_text(encoding="utf-8"))
    rec["label"] = label
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1920, "height": 1080})
        await pg.add_init_script(f"window.TERM = {json.dumps(rec, ensure_ascii=False)};")
        await pg.goto((HERE / "terminal.html").as_uri())
        await pg.evaluate("document.fonts.ready")
        await pg.wait_for_timeout(600)
        enter = await pg.evaluate("window.ENTER")
        total = enter + rec["lines"][-1][0] + 2.5
        n = round(total * FPS)
        enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "mjpeg", "-i", "-",
                                "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", str(TAKES / f"term_{name}.mp4")],
                               stdin=subprocess.PIPE)
        assert enc.stdin is not None
        cdp = await pg.context.new_cdp_session(pg)
        for i in range(n):
            await pg.evaluate(f"render({i / FPS})")
            shot = await cdp.send("Page.captureScreenshot", {"format": "jpeg", "quality": 92})
            enc.stdin.write(base64.b64decode(shot["data"]))
        enc.stdin.close()
        enc.wait()
        await b.close()
    (TAKES / f"term_{name}.json.meta").write_text(json.dumps({"enter": round(enter, 3), "total": round(total, 3)}))
    print(name, f"{total:.1f}s (enter at {enter:.2f}s)")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2]))
