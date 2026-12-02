#!/bin/bash
# D16 spike (Plan 07, Task 0): run the Unix-socket sherpa-onnx WebSocket
# servers (build-macos.sh) inside deny-ip-uds.sb with real Parakeet models,
# drive them the way src/helpers/parakeetWsServer.js does, and check the
# boundary from outside with verify.c.
#
#   scripts/spike/isolation/sherpa/test-macos.sh OUT_DIR [WORK_DIR]
#
# WORK_DIR is build-macos.sh's (default ~/Projects/d16-spike/sherpa). Env:
#   OFFLINE_MODEL  offline model dir (default: Loqui's orukeet-v0.1.0 cache,
#                  only read)
#   ONLINE_MODEL   online model dir (default: WORK_DIR/models/<nemotron>,
#                  downloaded there if missing); set to "skip" to skip
#   RUNS           timed transcriptions per case (default 5)
#   BIN            folder with the servers (default WORK/bin); for a packaged
#                  Loqui.app, its Contents/Resources/bin
#   OFFLINE_SERVER, ONLINE_SERVER
#                  their file names in BIN (default the upstream target names;
#                  packaged: sherpa-onnx-ws-darwin-arm64, sherpa-onnx-online-ws-darwin-arm64)
# OUT_DIR must be new or empty. Uses ports 19201-19212 and no Loqui profile.
# Output is scrubbed of the home directory, user name and host name.
# PROFILE selects the candidate: deny-ip-uds (default) or deny-default. Both get the
# same parameters; deny-ip-uds ignores all but SOCK.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ISO="$(cd "$HERE/.." && pwd)"
# A fresh directory, so nothing from an earlier run reaches the summary.
if [ -e "$1" ] && [ -n "$(ls -A "$1")" ]; then echo "$1 is not empty; use a new directory" >&2; exit 1; fi
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
WORK="${2:-$HOME/Projects/d16-spike/sherpa}"
BIN="${BIN:-$WORK/bin}"
case "$BIN" in /*) ;; *) BIN="$PWD/$BIN" ;; esac  # the cases run from other directories
OFFLINE_SERVER="${OFFLINE_SERVER:-sherpa-onnx-offline-websocket-server}"
ONLINE_SERVER="${ONLINE_SERVER:-sherpa-onnx-online-websocket-server}"
RUNS="${RUNS:-5}"
OFFLINE_MODEL="${OFFLINE_MODEL:-$HOME/.cache/loqui-snowopsdev/parakeet-models/orukeet-v0.1.0}"
NEMOTRON=sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25
ONLINE_MODEL="${ONLINE_MODEL:-$WORK/models/$NEMOTRON}"
TEXT="The quick brown fox jumps over the lazy dog. Every word stays on this computer."
RUN="$(mktemp -d /tmp/d16-sherpa.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
DONE=()  # transcription cases that completed in this run
# Only children still running: reaped PIDs are never signalled.
trap 'kill $(jobs -pr) 2>/dev/null; rm -rf "$RUN"' EXIT

clang -O1 -o "$RUN/verify" "$ISO/verify.c" || exit 1
if [ ! -d "$WORK/node/node_modules/ws" ]; then
  npm install --prefix "$WORK/node" --no-audit --no-fund ws@8.23.1 >/dev/null || exit 1  # Loqui's ws pin
fi
export NODE_PATH="$WORK/node/node_modules"
if [ "$ONLINE_MODEL" != skip ] && [ ! -f "$ONLINE_MODEL/encoder.int8.onnx" ]; then
  mkdir -p "$WORK/models"
  curl -fsSL -o "$WORK/models/$NEMOTRON.tar.bz2" \
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/$NEMOTRON.tar.bz2" &&
    tar -xjf "$WORK/models/$NEMOTRON.tar.bz2" -C "$WORK/models" || exit 1
fi

{ sw_vers; uname -m; date -u; echo "expected: $TEXT"; echo "profile=${PROFILE:-deny-ip-uds}"; } > "$OUT/host.txt"
say -o "$RUN/speech.aiff" "$TEXT" && afconvert -f WAVE -d LEI16@16000 "$RUN/speech.aiff" "$RUN/speech.wav" || exit 1
SECONDS_OF_AUDIO=$(afinfo "$RUN/speech.wav" | awk '/estimated duration/{print $3}')
echo "audio_seconds=$SECONDS_OF_AUDIO" >> "$OUT/host.txt"

# The arguments parakeetWsServer.js passes, minus --port (given per case).
model_args() {  # kind model_dir
  local m="$2"
  printf '%s\n' "--tokens=$m/tokens.txt" "--encoder=$m/encoder.int8.onnx" \
    "--decoder=$m/decoder.int8.onnx" "--joiner=$m/joiner.int8.onnx"
  if [ "$1" = offline ]; then
    printf '%s\n' --model-type=nemo_transducer --num-threads=4 --num-work-threads=3
  else
    printf '%s\n' --num-threads=4 --num-work-threads=2 --loop-interval-ms=2 \
      --end-tail-padding=0.6 --warm-up=0
  fi
}

# start CASE KIND MODEL SANDBOX(yes|no) LISTEN_ARG; sets PID. Returns 0 once
# the server reports its listener, 1 if it exits first.
start() {
  local case="$1" kind="$2" model="$3" sandbox="$4" listen="$5" args=()
  local bin="$BIN/$OFFLINE_SERVER" log="$OUT/$case.log"
  [ "$kind" = online ] && bin="$BIN/$ONLINE_SERVER"
  while IFS= read -r a; do args+=("$a"); done < <(model_args "$kind" "$model")
  mkdir -p "$RUN/$case"
  if [ "$sandbox" = yes ]; then
    (cd "$RUN/$case" && exec sandbox-exec -D SOCK="$RUN/$kind.sock" -D ENGINE="$(cd "$BIN" && pwd -P)" \
      -D DATA="$(cd "$model" && pwd -P)" -D WORK="$RUN" -f "$ISO/${PROFILE:-deny-ip-uds}.sb" \
      "$bin" "${args[@]}" "$listen") > "$log" 2>&1 &
  else
    (cd "$RUN/$case" && exec "$bin" "${args[@]}" "$listen") > "$log" 2>&1 &
  fi
  PID=$!
  for _ in $(seq 1 240); do
    grep -q "Listening on:" "$log" && return 0
    kill -0 "$PID" 2>/dev/null || { wait "$PID"; echo "exit_status=$?" >> "$log"; return 1; }
    sleep 0.5
  done
  kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null
  echo "timed out waiting for the listener" >> "$log"; return 1
}

stop() { kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; }

transcribe() {  # CASE KIND URL
  node "$HERE/client.js" "$2" "$3" "$RUN/speech.wav" "$RUNS" > "$OUT/$1.jsonl" 2>&1 && DONE+=("$1")
}

# Classifies a case that must fail inside the sandbox. "refused" needs the
# sandbox's own denial: the TCP listen or Unix socket bind failing with EPERM.
expect_refused() {  # CASE
  local log="$OUT/$1.log" err status last
  err="$(grep -m1 -E "asio listen error: .*Operation not permitted|Failed to listen on unix socket .*: bind: Operation not permitted" "$log")"
  status="$(grep -m1 '^exit_status=' "$log")"
  last="$(grep -vE '^(exit_status=|timed out waiting)' "$log" | grep -v '^[[:space:]]*$' | tail -1)"
  if grep -q "Listening on:" "$log"; then
    echo "$1: BOUNDARY FAILED, the server listened" >> "$OUT/negative.txt"
  elif grep -q "^timed out waiting" "$log"; then
    echo "$1: timeout last=\"$last\"" >> "$OUT/negative.txt"
  elif [ -n "$err" ] && [ -n "$status" ]; then
    echo "$1: refused $status error=\"${err#*] }\"" >> "$OUT/negative.txt"
  else
    echo "$1: exited(${status#exit_status=}) last=\"$last\"" >> "$OUT/negative.txt"
  fi
}

one_kind() {  # KIND MODEL TCP_PORT_SANDBOXED TCP_PORT_CONTROL
  local kind="$1" model="$2" sock="$RUN/$1.sock"
  # 1. Inside the candidate, on the one allowed Unix socket.
  if start "$kind-sandboxed-uds" "$kind" "$model" yes "--unix-socket=$sock"; then
    "$RUN/verify" "$PID" > "$OUT/$kind-sandboxed-uds.verify.txt"
    transcribe "$kind-sandboxed-uds" "$kind" "ws+unix://$sock:/"
    stop
  fi
  rm -f "$sock"
  # 2. The same binary inside the candidate, told to listen on TCP loopback.
  start "$kind-sandboxed-tcp" "$kind" "$model" yes "--port=$3" && stop
  expect_refused "$kind-sandboxed-tcp"
  #    And on a Unix socket path other than the allowed one.
  start "$kind-sandboxed-other-uds" "$kind" "$model" yes "--unix-socket=$RUN/other.sock" && stop
  expect_refused "$kind-sandboxed-other-uds"
  # 3. Unsandboxed control over TCP 127.0.0.1, as Loqui runs today.
  if start "$kind-control-tcp" "$kind" "$model" no "--port=$4"; then
    "$RUN/verify" "$PID" > "$OUT/$kind-control-tcp.verify.txt"
    transcribe "$kind-control-tcp" "$kind" "ws://127.0.0.1:$4"
    stop
  fi
  # 4. Unsandboxed over the Unix socket, to split transport cost from sandbox cost.
  if start "$kind-control-uds" "$kind" "$model" no "--unix-socket=$sock"; then
    transcribe "$kind-control-uds" "$kind" "ws+unix://$sock:/"
    stop
  fi
  rm -f "$sock"
}

one_kind offline "$OFFLINE_MODEL" 19201 19202
[ "$ONLINE_MODEL" != skip ] && one_kind online "$ONLINE_MODEL" 19211 19212

# Only cases that completed in this run; the rest are listed as missing.
node -e '
const fs = require("fs"), path = require("path");
const [dir, ...done] = process.argv.slice(1);
for (const c of done.sort()) {
  const rows = fs.readFileSync(path.join(dir, `${c}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const ms = rows.filter((r) => r.ms != null).map((r) => r.ms).sort((a, b) => a - b);
  const texts = [...new Set(rows.map((r) => r.text ?? r.error))];
  console.log(`${c}: n=${ms.length} median_ms=${ms[Math.floor(ms.length / 2)] ?? "-"} min=${ms[0] ?? "-"} max=${ms.at(-1) ?? "-"} text=${JSON.stringify(texts)}`);
}' "$OUT" ${DONE[@]+"${DONE[@]}"} > "$OUT/summary.txt"
for k in offline online; do
  [ "$k" = online ] && [ "$ONLINE_MODEL" = skip ] && continue
  for c in sandboxed-uds control-tcp control-uds; do
    [[ " ${DONE[*]-} " == *" $k-$c "* ]] || echo "$k-$c: DID NOT COMPLETE (see $k-$c.log)" >> "$OUT/summary.txt"
  done
done
cat "$OUT/negative.txt" >> "$OUT/summary.txt" && rm "$OUT/negative.txt"

# Scrub before anything leaves this machine.
export RUN U="$(id -un)" H="$(hostname -s)" LH="$(scutil --get LocalHostName 2>/dev/null || echo __none__)"
perl -pi -e 's/\Q$ENV{RUN}\E/<RUN>/g; s/\Q$ENV{HOME}\E/<HOME>/g; s/\Q$ENV{LH}\E/<HOST>/g; s/\Q$ENV{H}\E/<HOST>/g; s/\b\Q$ENV{U}\E\b/<USER>/g' "$OUT"/*
cat "$OUT/summary.txt"
