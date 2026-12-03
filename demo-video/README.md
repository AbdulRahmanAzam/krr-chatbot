# Demo video

`renders/WanderingKettle-Demo.mp4`: a 2:58 narrated walkthrough of Parts A–D, recorded live from the visualizer (`cargo run --bin server`) against the real backend (Qdrant, Gemini embeddings, Groq, MCP).

## How it is made

| Step | Command | Output |
|---|---|---|
| 1. Record the live UI | `python record/rec.py rag mcp llm react` and `python record/rec.py react2 "react=WiFi password"` | `record/takes/*.mp4` and the click times in `*.json`. Chromium at 1920×1080; CDP screencast frames are timed by the wall clock, so the backend's real latency is what you see. A visible cursor follows every click and keystroke. |
| 1b. Record the terminals | `python record/term_rec.py a cargo run --release --bin part-a` (also b `--demo`, c with two questions, d `--errors`), then `python record/term_render.py <a\|b\|c\|d> "Part X · backend"` | `record/takes/term_*.json` (every output line with the second it was printed) and `term_*.mp4`, a terminal replay at that real timing |
| 2. Narration | `HYPERFRAMES_PYTHON=<python with kokoro-onnx> bash make_voice.sh` | `audio/vo/*.wav`, Kokoro TTS voice `af_heart`, text in `script.json` |
| 3. Edit | `python build.py` | `timeline.json`, `work/footage.mp4`, `work/voice.wav` |
| 4. Mix | `python mix.py` | `work/mix.wav`: voice, music ducked under it, UI clicks at the recorded click times, −16 LUFS |
| 5. Overlay | `python render.py video` (`render.py stills <t> …` for checks) | `work/overlay.mov`: the explanation cards (`overlay.html`), rendered frame by frame |
| 6. Final | `bash finalize.sh` | `renders/WanderingKettle-Demo.mp4` and `.jpg` (poster, also frame 0) |

The edit in `build.py` pairs each narration line with ranges of a take. The footage never plays slower than real time. Where it plays faster (the visualizer replaying each backend step at reading pace, or the agent's Groq round trips), the on-screen badge shows the speed.

Every number on the cards comes from these live runs (`var/history.jsonl`) or from `results/part_a.txt` and `results/part_c.txt`.

Music: "Happy Beats / Business Moves" Vol. 1 and 12 by Sascha Ende, ende.app (CC BY 4.0), via the [brag](https://github.com/latent-spaces/brag) skill's bundled tracks. UI click sound: Kenney (CC0).
