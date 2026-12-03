"""Render the overlay frame by frame and composite it over the footage.

python render.py stills 12.5 40 ...   -> work/stills/<t>.png (footage + overlay)
python render.py video                -> work/overlay.mov (PNG with alpha, all frames)
"""
import asyncio
import json
import subprocess
import sys
from pathlib import Path

from playwright.async_api import async_playwright

HERE = Path(__file__).parent
WORK = HERE / "work"
TL = json.loads((HERE / "timeline.json").read_text())
FPS = TL["fps"]


async def page_ctx(p):
    b = await p.chromium.launch()
    pg = await b.new_page(viewport={"width": 1920, "height": 1080})
    await pg.add_init_script(f"window.TL = {json.dumps(TL)};")
    await pg.goto((HERE / "overlay.html").as_uri())
    await pg.evaluate("document.fonts.ready")
    await pg.wait_for_timeout(800)
    return b, pg


async def stills(times):
    out = WORK / "stills"
    out.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        b, pg = await page_ctx(p)
        for t in times:
            await pg.evaluate(f"render({t})")
            ov = out / f"ov_{t}.png"
            await pg.screenshot(path=str(ov), omit_background=True)
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(t), "-i", str(WORK / "footage.mp4"), "-i", str(ov),
                            "-filter_complex", "[0:v][1:v]overlay", "-frames:v", "1", str(out / f"{t}.png")], check=True)
            ov.unlink()
        await b.close()


async def video(t0=0.0, t1=None, out=WORK / "overlay.mov"):
    first = round(t0 * FPS)
    n = round((t1 if t1 is not None else TL["total"]) * FPS)
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "png", "-i", "-",
                            "-c:v", "png", "-pix_fmt", "rgba", str(out)], stdin=subprocess.PIPE)
    assert enc.stdin is not None
    async with async_playwright() as p:
        b, pg = await page_ctx(p)
        cdp = await pg.context.new_cdp_session(pg)
        await cdp.send("Emulation.setDefaultBackgroundColorOverride", {"color": {"r": 0, "g": 0, "b": 0, "a": 0}})
        import base64
        for i in range(first, n):
            await pg.evaluate(f"render({i / FPS})")
            shot = await cdp.send("Page.captureScreenshot", {"format": "png"})
            enc.stdin.write(base64.b64decode(shot["data"]))
            if i % 300 == 0:
                print(f"{i}/{n}", flush=True)
        await b.close()
    enc.stdin.close()
    enc.wait()
    print("overlay done", n, "frames")


if __name__ == "__main__":
    if sys.argv[1] == "stills":
        asyncio.run(stills([float(x) for x in sys.argv[2:]]))
    elif sys.argv[1] == "preview":  # preview <from> <to>: low-res clip with sound -> renders/preview.mp4
        a, b = float(sys.argv[2]), float(sys.argv[3])
        ov = WORK / "overlay_preview.mov"
        asyncio.run(video(a, b, ov))
        (HERE / "renders").mkdir(exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(a), "-t", str(b - a), "-i", str(WORK / "footage.mp4"), "-i", str(ov),
                        "-ss", str(a), "-t", str(b - a), "-i", str(WORK / "mix.wav"), "-filter_complex",
                        "[0:v][1:v]overlay=format=auto,scale=1280:-2,format=yuv420p[v]", "-map", "[v]", "-map", "2:a",
                        "-c:v", "libx264", "-crf", "23", "-preset", "fast", "-c:a", "aac", "-b:a", "160k", "-shortest",
                        str(HERE / "renders" / "preview-opening.mp4")], check=True)
    else:
        asyncio.run(video())
