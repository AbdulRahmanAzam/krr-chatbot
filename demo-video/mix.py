"""Voice + music bed (ducked under the voice) + UI clicks at the recorded click times -> work/mix.wav"""
import json
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
WORK = HERE / "work"
TL = json.loads((HERE / "timeline.json").read_text())
TOTAL = TL["total"]
A = HERE / "audio"


def out_time(take, src):
    """Where a moment of a take lands on the output timeline (None if it was cut)."""
    for b in TL["beats"]:
        for t0, tk, a, bb, speed in b.get("map", []):
            if tk == take and a <= src <= bb:
                return t0 + (src - a) / speed
    return None


clicks = []
for take in ["rag", "mcp", "llm", "react", "react2"]:
    marks = json.loads((HERE / "record" / "takes" / f"{take}.json").read_text())["marks"]
    for name, src in marks.items():
        if name.startswith("click_") or name == "enter":
            ot = out_time(take, src + 0.18)  # the mousedown lands ~0.18s after the mark
            if ot is not None:
                clicks.append(ot)
clicks.sort()
print("clicks at", [round(c, 2) for c in clicks])

inputs = ["-i", str(WORK / "voice.wav"), "-i", str(A / "music" / "vol1.mp3"), "-i", str(A / "music" / "vol12.mp3")]
for _ in clicks:
    inputs += ["-i", str(A / "sfx" / "mouseclick1.ogg")]

xf = 158.0  # crossfade vol1 -> vol12 before vol1 ends (163.96s)
g = [
    "[0:a]aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[vo][key]",
    f"[1:a]atrim=0:{xf + 4},asetpts=PTS-STARTPTS[m1]",
    "[2:a]asetpts=PTS-STARTPTS[m2]",
    f"[m1][m2]acrossfade=d=4:c1=tri:c2=tri,atrim=0:{TOTAL},aformat=sample_rates=48000:channel_layouts=stereo[mus]",
    # bed level: a little lifted on the intro/outro titles, low under the narration
    f"[mus]volume='0.30+0.22*(lt(t,4)+gt(t,{TOTAL - 7}))':eval=frame,afade=t=in:d=0.6,afade=t=out:st={TOTAL - 3.5}:d=3.5[bed]",
    "[bed][key]sidechaincompress=threshold=0.03:ratio=5:attack=40:release=450:makeup=1[duck]",
]
sfx = []
for k, c in enumerate(clicks):
    ms = round(c * 1000)
    g.append(f"[{3 + k}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=0.35,adelay={ms}|{ms}[c{k}]")
    sfx.append(f"[c{k}]")
g.append(f"[vo][duck]{''.join(sfx)}amix=inputs={2 + len(sfx)}:normalize=0,atrim=0:{TOTAL},"
         "alimiter=limit=0.89:level=false[o]")
subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(g), "-map", "[o]", "-ar", "48000",
                str(WORK / "mix_raw.wav")], check=True)
# loudness: -16 LUFS integrated, like the reference promo's master
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(WORK / "mix_raw.wav"), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
                "-ar", "48000", str(WORK / "mix.wav")], check=True)
print("work/mix.wav")
