#!/bin/sh
# Optional: double-click me on macOS to serve this folder over the LAN (handy for
# checking the layout on your phone). For normal use you can just double-click
# index.html — the page needs no server.

cd "$(dirname "$0")" || exit 1

PORT="${PORT:-8000}"
URL="http://localhost:${PORT}/"

python3 -m http.server "$PORT" >/dev/null 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null' EXIT INT TERM

sleep 1
open "$URL"

printf '\nGoaltimate Playmaker: %s\n(Press Ctrl-C to stop the server.)\n\n' "$URL"
wait "$SERVER_PID"
