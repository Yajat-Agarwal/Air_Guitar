#!/bin/bash
# Double-click to run Air Guitar in Chrome.
cd "$(dirname "$0")/app" || exit 1
MODEL="models/hand_landmarker.task"
mkdir -p models

if ! command -v python3 >/dev/null 2>&1; then
  echo "Air Guitar needs Python 3. Install it from https://www.python.org/downloads/ and run this again."
  read -r -p "Press Return to close." _
  exit 1
fi

if [ ! -s "$MODEL" ]; then
  echo "Downloading the hand-tracking model (one time, about 7.5 MB)..."
  curl -L --fail --silent --show-error -o "$MODEL.part" \
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" \
    && mv "$MODEL.part" "$MODEL" \
    || { rm -f "$MODEL.part"; echo "Could not download it now - the app will try again online."; }
fi

# Use the first port that nothing is listening on, so an old or stuck copy can never block a new one.
PORT=""
for p in 8777 8778 8779 8780 8781; do
  if ! lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then PORT=$p; break; fi
done
if [ -z "$PORT" ]; then
  echo "Ports 8777-8781 are all busy. Close the other Air Guitar windows and try again."
  read -r -p "Press Return to close." _
  exit 1
fi

python3 serve.py "$PORT" &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
trap 'exit 0' INT TERM HUP

# Open the page only once the server really answers.
READY=""
for _ in $(seq 1 40); do
  if curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/"; then READY=1; break; fi
  sleep 0.25
done
if [ -z "$READY" ]; then
  echo "The local server did not start. Copy the message above if you need help."
  read -r -p "Press Return to close." _
  exit 1
fi

URL="http://localhost:$PORT/"
[ -n "$AIR_GUITAR_NO_OPEN" ] || open -a "Google Chrome" "$URL" 2>/dev/null || open "$URL"
echo "Leave this window open while you play. Close it to stop."
wait $SERVER
