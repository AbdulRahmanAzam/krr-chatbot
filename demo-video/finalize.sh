#!/usr/bin/env bash
# footage + overlay (alpha) + mix -> renders/WanderingKettle-Demo.mp4, with a settled title frame as frame 0 (thumbnail)
set -e
cd "$(dirname "$0")"
mkdir -p renders
# poster: the settled intro title at 6.5 s
ffmpeg -v error -y -ss 6.5 -i work/footage.mp4 -ss 6.5 -i work/overlay.mov -filter_complex "[0:v][1:v]overlay" -frames:v 1 renders/WanderingKettle-Demo.png
ffmpeg -v error -y -i work/footage.mp4 -i work/overlay.mov -i work/mix.wav -loop 1 -i renders/WanderingKettle-Demo.png -filter_complex \
  "[0:v][1:v]overlay=format=auto[v0];[v0][3:v]overlay=enable='eq(n,0)':shortest=1,format=yuv420p[v]" \
  -map "[v]" -map 2:a -c:v libx264 -preset slow -crf 17 -profile:v high -r 30 \
  -c:a aac -b:a 192k -movflags +faststart -shortest renders/WanderingKettle-Demo.mp4
ffmpeg -v error -y -i renders/WanderingKettle-Demo.png -q:v 2 renders/WanderingKettle-Demo.jpg && rm renders/WanderingKettle-Demo.png
ffprobe -v error -count_frames -select_streams v -show_entries stream=nb_read_frames,width,height,r_frame_rate:format=duration -of compact renders/WanderingKettle-Demo.mp4
