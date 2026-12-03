"""Narration with Gemini TTS, voice "Kore" (the voice of the reference promo).

Lines come from script.json ([id, text]); one WAV per line in audio/vo/<id>.wav.
Existing files are skipped, so delete one to regenerate it.
Usage: python make_voice.py <path-to-.env>
"""
import json, os, sys, time, wave
from pathlib import Path
from dotenv import load_dotenv
from google import genai
from google.genai import types

STYLE = ("Read the following aloud as a warm, clear, confident young woman presenting her university project "
         "demo to her teachers: friendly and engaged, natural pace, crisp diction, gentle emphasis on key terms. "
         "Do not add, omit or announce anything; speak only the text.")
here = Path(__file__).parent
load_dotenv(sys.argv[1])
client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
cfg = types.GenerateContentConfig(response_modalities=["AUDIO"], speech_config=types.SpeechConfig(
    voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Kore"))))
only = set(sys.argv[2:])
for lid, text in json.loads((here / "script.json").read_text(encoding="utf8")):
    if only and lid not in only: continue
    path = here / "audio" / "vo" / f"{lid}.wav"
    if path.exists(): print(lid, "cached"); continue
    pcm = None
    for attempt in range(6):
        try:
            r = client.models.generate_content(model="gemini-2.5-flash-preview-tts", contents=f"{STYLE}\n\n{text}", config=cfg)
            parts = r.candidates[0].content.parts if r.candidates else []
            pcm = next((p.inline_data.data for p in parts if getattr(p, "inline_data", None)), None)
            if pcm: break
        except Exception as e:
            print(lid, "retry:", str(e)[:150]); time.sleep(8 * (attempt + 1))
    if not pcm: sys.exit(f"{lid}: failed")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm)
    print(lid, f"{len(pcm)/48000:.2f}s")
