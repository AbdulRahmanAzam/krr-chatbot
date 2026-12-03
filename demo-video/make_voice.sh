#!/usr/bin/env bash
# Narration with Kokoro (af_heart) through the HyperFrames CLI. Skips lines already rendered.
set -e
cd "$(dirname "$0")"
export HYPERFRAMES_PYTHON="${HYPERFRAMES_PYTHON:?point at a python with kokoro-onnx}"
mkdir -p audio/vo
python -c "import json;[print(i+'\t'+t) for i,t in json.load(open('script.json',encoding='utf8'))]" | while IFS=$'\t' read -r id text; do
  [ -f "audio/vo/$id.wav" ] && continue
  npx --yes hyperframes@0.8.103 tts "$text" -v af_heart -o "audio/vo/$id.wav" >/dev/null 2>&1 </dev/null
  echo "$id $(ffprobe -v error -show_entries format=duration -of csv=p=0 audio/vo/$id.wav)"
done
