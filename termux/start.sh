#!/data/data/com.termux/files/usr/bin/bash
# Start Pulsewave on this phone. Keep Termux open (or in the background) while you use the app.
cd "$(dirname "$0")/.."

# keep the CPU awake so Android doesn't pause the server mid-download
termux-wake-lock 2>/dev/null || true

export HOST=127.0.0.1      # only this phone can reach it
export PORT="${PORT:-3000}"

echo "Pulsewave starting. Open  http://localhost:$PORT  in Chrome."
echo "Press Ctrl+C here to stop."
exec node server.js
