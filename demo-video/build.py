"""Edit plan -> timeline.json + footage.mp4 + voice.wav.

Each beat is one narration line over one or more ranges of a live take. The footage
for a beat plays at the speed that fits the line (never slower than real time: when
the footage is shorter, its first or last frame is held). Speed > 1 is shown on screen.

Usage: python build.py            (needs record/takes/*.mp4 and audio/vo/*.wav)
"""
import json
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
TAKES = HERE / "record" / "takes"
WORK = HERE / "work"
FPS = 30
TEMPO = 1.09          # light lift on the narration, as in the reference promo
GAP = 0.22            # breath between lines
LEAD = 0.6            # silence before the first line

# (part, vo id, [(take, from, to), ...], pad after the line, hold: 'start' | 'end', fx)
BEATS = [
    ("intro", "i1", [("rag", 0.0, 2.0)], 0.4, "end", "blur"),
    ("intro", "i2", [("rag", 17.0, 27.0), ("mcp", 20.0, 27.0), ("react", 9.0, 16.0)], 0.4, "end", ""),
    ("A", "a1", [("rag", 0.0, 5.9)], 0.2, "start", ""),
    ("A", "a2", [("rag", 5.9, 21.0)], 0.2, "end", ""),
    ("A", "a3", [("rag", 21.0, 40.0)], 0.4, "end", ""),
    ("A", "a4", [("rag", 40.0, 47.5)], 0.3, "end", ""),
    ("A", "a5", [("rag", 47.5, 51.5)], 0.3, "end", ""),
    ("A", "a6", [("term_a", 1.0, 11.8)], 1.6, "end", ""),
    ("B", "b1", [("mcp", 1.0, 12.0)], 0.2, "end", ""),
    ("B", "b2", [("mcp", 12.0, 27.0)], 0.3, "end", ""),
    ("B", "b3", [("mcp", 28.5, 40.5)], 0.3, "end", ""),
    ("B", "b4", [("term_b", 1.0, 9.0)], 0.6, "end", ""),
    ("C", "c1", [("llm", 0.6, 10.0)], 0.2, "end", ""),
    ("C", "c2", [("llm", 10.0, 30.5)], 0.4, "end", ""),
    ("C", "c3", [("llm", 35.4, 37.6), ("llm", 58.5, 63.5), ("llm", 68.7, 70.9), ("llm", 91.5, 96.5)], 0.5, "end", ""),
    ("C", "c4", [("llm", 101.8, 104.0), ("llm", 118.0, 130.5)], 0.6, "end", ""),
    ("C", "c5", [("llm", 135.2, 137.6), ("llm", 143.0, 151.8)], 0.6, "end", ""),
    ("C", "c6", [("term_c", 2.5, 11.5)], 1.4, "end", ""),
    ("D", "d1", [("react", 0.5, 9.0)], 0.2, "start", ""),
    ("D", "d2", [("react", 9.0, 22.0)], 0.3, "end", ""),
    ("D", "d3", [("react", 22.0, 58.0), ("react", 60.0, 112.0)], 0.4, "end", ""),
    ("D", "d4", [("react", 125.0, 164.4)], 0.4, "end", ""),
    ("D", "d5", [("term_d", 1.0, 7.4)], 0.4, "end", ""),
    ("D", "d6", [("react2", 1.0, 26.0)], 0.6, "end", ""),
    ("D", "d7", [("react2", 26.0, 33.8)], 0.5, "end", ""),
    ("outro", "o1", [("react2", 33.0, 33.8)], 1.4, "end", "blur"),
]


def run(args):
    subprocess.run(args, check=True)


def dur(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return float(out)


def trim_vo(vid):
    """Cut leading/trailing silence so the placement is exact."""
    src = HERE / "audio" / "vo" / f"{vid}.wav"
    dst = WORK / "vo" / f"{vid}.wav"
    dst.parent.mkdir(parents=True, exist_ok=True)
    rm = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05"
    run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-af",
         f"{rm},areverse,{rm},areverse,atempo={TEMPO}", "-ar", "48000", str(dst)])
    return dst, dur(dst)


def main():
    WORK.mkdir(exist_ok=True)
    seg_dir = WORK / "segs"
    import shutil
    shutil.rmtree(seg_dir, ignore_errors=True)
    seg_dir.mkdir()
    t = 0.0
    beats, segs, vo_cues = [], [], []
    for i, (part, vid, ranges, pad, hold, fx) in enumerate(BEATS):
        vo_path, vo_len = trim_vo(vid)
        lead = LEAD if i == 0 else 0.0
        slot = lead + vo_len + pad + GAP
        n_out = round(slot * FPS)
        slot = n_out / FPS
        src_len = sum(b - a for _, a, b in ranges)
        speed = max(1.0, src_len / slot)
        play = src_len / speed
        freeze = max(0.0, slot - play)
        beats.append({"part": part, "vo": vid, "start": round(t, 3), "end": round(t + slot, 3),
                      "vo_start": round(t + lead, 3), "vo_len": round(vo_len, 3), "speed": round(speed, 2),
                      "takes": sorted({r[0] for r in ranges}), "fx": fx})
        vo_cues.append((vo_path, t + lead))
        # footage: freeze (start) + ranges at speed + freeze (end), exactly n_out frames
        parts = []
        if freeze and hold == "start":
            parts.append(("freeze", ranges[0][0], ranges[0][1], freeze))
        for take, a, b in ranges:
            parts.append(("play", take, a, b))
        if freeze and hold == "end":
            parts.append(("freeze", ranges[-1][0], ranges[-1][2], freeze))
        frames_left = n_out
        cur = t
        maps = []
        for k, p in enumerate(parts):
            last = k == len(parts) - 1
            if p[0] == "play":
                _, take, a, b = p
                n = frames_left if last else round((b - a) / speed * FPS)
                vf = f"setpts=(PTS-STARTPTS)/{speed},fps={FPS}"
                inp = ["-ss", f"{a:.3f}", "-to", f"{b + 1:.3f}", "-i", str(TAKES / f"{take}.mp4")]
            else:
                _, take, at, d = p
                n = frames_left if last else round(d * FPS)
                vf = f"loop=loop=-1:size=1,fps={FPS}"
                inp = ["-ss", f"{max(0, at - 0.04):.3f}", "-i", str(TAKES / f"{take}.mp4")]
            if n <= 0:
                continue
            if fx == "blur":
                vf += ",gblur=sigma=22,eq=brightness=-0.06:saturation=0.85"
            vf += f",tpad=stop_mode=clone:stop=-1,format=yuv420p"
            out = seg_dir / f"{i:02d}_{k}.mp4"
            run(["ffmpeg", "-v", "error", "-y", *inp, "-vf", vf, "-frames:v", str(n), "-an",
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-r", str(FPS), str(out)])
            segs.append(out)
            if p[0] == "play":
                maps.append([round(cur, 3), take, a, b, speed])
            cur += n / FPS
            frames_left -= n
        beats[-1]["map"] = maps
        t += slot
    total = round(t, 3)

    lst = WORK / "segs.txt"
    lst.write_text("".join(f"file '{s.as_posix()}'\n" for s in segs))
    run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(WORK / "footage.mp4")])

    # voice stem: each line placed at its cue, light EQ + compression
    inputs, chains, labels = [], [], []
    for k, (p, at) in enumerate(vo_cues):
        inputs += ["-i", str(p)]
        ms = round(at * 1000)
        chains.append(f"[{k}:a]highpass=f=80,equalizer=f=3200:t=q:w=1.2:g=2,"
                      f"acompressor=threshold=-20dB:ratio=3:attack=5:release=80:makeup=2,adelay={ms}|{ms}[v{k}]")
        labels.append(f"[v{k}]")
    graph = ";".join(chains) + f";{''.join(labels)}amix=inputs={len(labels)}:normalize=0,apad,atrim=0:{total},aformat=channel_layouts=stereo[o]"
    run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", graph, "-map", "[o]", "-ar", "48000", str(WORK / "voice.wav")])

    (HERE / "timeline.json").write_text(json.dumps({"fps": FPS, "total": total, "beats": beats}, indent=1))
    print(f"total {total:.2f}s  ({int(total // 60)}:{total % 60:04.1f})  footage {dur(WORK / 'footage.mp4'):.2f}s")
    for b in beats:
        print(f"  {b['vo']:3} {b['start']:7.2f}-{b['end']:7.2f}  speed {b['speed']:.2f}x  {b['takes']}")


if __name__ == "__main__":
    main()
