#!/data/data/com.termux/files/usr/bin/bash
# One-time setup for running Pulsewave inside Termux on Android.
# Safe to run again: it also updates yt-dlp, which you should do whenever downloads stop working.
set -e
cd "$(dirname "$0")/.."

echo "==> Installing Node.js, Python and ffmpeg"
pkg update -y
pkg install -y nodejs python ffmpeg

echo "==> Installing / updating yt-dlp"
pip install -U yt-dlp \
  || pip install -U --break-system-packages yt-dlp \
  || pkg install -y yt-dlp

echo "==> Installing Pulsewave"
npm install --omit=dev

echo
echo "Done. Start the app with:   bash termux/start.sh"
echo "Then open  http://localhost:3000  in Chrome."
