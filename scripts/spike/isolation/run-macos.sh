#!/bin/bash
# D16 spike runner (Plan 07, Task 0, macOS). Measures the deny-IP + Unix-socket
# candidate against a no-sandbox control and the rejected "localhost" profile,
# then runs the packaged llama-server inside the candidate.
#
#   scripts/spike/isolation/run-macos.sh OUT_DIR [MODEL.gguf]
#
# Needs: clang, python3, curl, /usr/bin/sandbox-exec, and a packaged
# /Applications/Loqui.app (override with LOQUI_BIN=<dir with llama-server>).
# Uses no Loqui profile; the model file is only read.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
MODEL="${2:-}"
BIN="${LOQUI_BIN:-/Applications/Loqui.app/Contents/Resources/bin}"
RUN="$(mktemp -d /tmp/d16.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$RUN"' EXIT

clang -O1 -o "$RUN/probe" "$HERE/probe.c" && clang -O1 -o "$RUN/verify" "$HERE/verify.c" || exit 1
{ sw_vers; uname -m; date -u; } > "$OUT/host.txt"

# Host-side fixtures on every non-loopback address, plus a Unix socket outside the sandbox.
ADDRS=$(ifconfig | awk '/inet6? /{print $2}' | grep -vE '^(127\.|::1|fe80)' | tr '\n' ',' | sed 's/,$//')
python3 "$HERE/fixtures.py" "$ADDRS" "$RUN/host.sock" 90 > "$OUT/fixtures.log" 2>&1 &
sleep 1.5
LAN=(); for a in ${ADDRS//,/ }; do [[ $a == *:* ]] && LAN+=(--lan "[$a]:47811") || LAN+=(--lan "$a:47811"); done
ARGS=("${LAN[@]}" --sock "$RUN/engine.sock" --hostsock "$RUN/host.sock" --depth 2)

"$RUN/probe" "${ARGS[@]}" > "$OUT/control.txt" 2>&1
sandbox-exec -f "$HERE/rejected-localhost.sb" "$RUN/probe" "${ARGS[@]}" > "$OUT/rejected-localhost.txt" 2>&1
sandbox-exec -D SOCK="$RUN/engine.sock" -f "$HERE/deny-ip-uds.sb" "$RUN/probe" "${ARGS[@]}" > "$OUT/deny-ip-uds.txt" 2>&1

if [ -n "$MODEL" ]; then
  SOCK="$RUN/llama.sock"; L="$OUT/llama.txt"; : > "$L"
  sandbox-exec -D SOCK="$SOCK" -f "$HERE/deny-ip-uds.sb" "$BIN/llama-server-darwin-arm64" \
    -m "$MODEL" --host "$SOCK" -ngl 99 -c 2048 > "$OUT/llama-server.log" 2>&1 &
  P=$!
  for _ in $(seq 1 90); do curl -s --unix-socket "$SOCK" http://x/health | grep -q ok && break; sleep 1; done
  echo "health=$(curl -s --unix-socket "$SOCK" http://x/health)" >> "$L"
  curl -s --unix-socket "$SOCK" http://x/completion -H content-type:application/json \
    -d '{"prompt":"The capital of France is","n_predict":12,"temperature":0}' \
    | python3 -c 'import sys,json; r=json.load(sys.stdin); print("completion=" + repr(r["content"])); print("predicted_per_second=%.1f" % r["timings"]["predicted_per_second"])' >> "$L"
  grep -E "MTL0|listening on" "$OUT/llama-server.log" | sed 's/^/log: /' >> "$L"
  "$RUN/verify" "$P" | sed 's/^/verify: /' >> "$L"
  kill "$P"; wait "$P" 2>/dev/null
  # The same binary, asked to listen on TCP inside the sandbox, must fail to bind.
  sandbox-exec -D SOCK="$SOCK" -f "$HERE/deny-ip-uds.sb" "$BIN/llama-server-darwin-arm64" \
    -m "$MODEL" --host 0.0.0.0 --port 18555 -c 512 > "$OUT/llama-server-tcp.log" 2>&1 &
  P=$!; sleep 6; kill "$P" 2>/dev/null; wait "$P" 2>/dev/null
  grep -E "couldn't bind" "$OUT/llama-server-tcp.log" | sed 's/^/tcp-bind: /' >> "$L"
fi
sleep 1
echo "results in $OUT"
