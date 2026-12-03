#!/bin/bash
# D16 spike runner (Plan 07, Task 0, macOS). Measures the deny-IP + Unix-socket
# candidate against a no-sandbox control and the rejected "localhost" profile,
# then runs the packaged llama-server inside the candidate.
#
#   scripts/spike/isolation/run-macos.sh OUT_DIR [MODEL.gguf]
#
# PROFILE picks the profile llama-server runs in: deny-ip-uds (default) or
# deny-default. The probe always runs in both, and in each profile the app
# ships (resources/sandbox), with parameters shaped as main shapes them.
#
# Needs: clang, python3, curl, /usr/bin/sandbox-exec, and a packaged
# /Applications/Loqui.app (override with LOQUI_BIN=<dir with llama-server>).
# Uses no Loqui profile; the model file is only read. Results are redacted at the
# end (host addresses become IP_1.., plus user, host name and home), so OUT_DIR is
# safe to publish. The second-machine ingress test is manual; see the report.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -e "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ] && { echo "OUT_DIR must be new or empty: $1" >&2; exit 2; }
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
MODEL="${2:-}"
BIN="${LOQUI_BIN:-/Applications/Loqui.app/Contents/Resources/bin}"
RUN="$(mktemp -d /tmp/d16.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "${RUN:?}"; [ -n "${OUTSIDE:-}" ] && rm -rf "$OUTSIDE"' EXIT

clang -O1 -o "$RUN/probe" "$HERE/probe.c" && clang -O1 -o "$RUN/verify" "$HERE/verify.c" || exit 1
{ sw_vers; uname -m; date -u; } > "$OUT/host.txt"

# Host-side fixtures on every non-loopback address, plus a Unix socket outside the sandbox.
ADDRS=$(ifconfig | awk '/inet6? /{print $2}' | grep -vE '^(127\.|::1|fe80)' | tr '\n' ',' | sed 's/,$//')
python3 "$HERE/fixtures.py" "$ADDRS" "$RUN/host.sock" 90 > "$OUT/fixtures.log" 2>&1 &
sleep 1.5
LAN=(); for a in ${ADDRS//,/ }; do [[ $a == *:* ]] && LAN+=(--lan "[$a]:47811") || LAN+=(--lan "$a:47811"); done
# A directory outside every path the engine profile allows (not under RUN, which is WORK).
OUTSIDE="$(mktemp -d /tmp/d16-outside.XXXXXX)"; OUTSIDE="$(cd "$OUTSIDE" && pwd -P)"; echo fixture > "$OUTSIDE/fixture.txt"
# Another process of this user, with a variable in its launch environment for the probe to look for.
D16_PROBE_ENV=launch "$RUN/probe" --hold & HOLD=$!
ARGS=("${LAN[@]}" --sock "$RUN/engine.sock" --hostsock "$RUN/host.sock" --outside "$OUTSIDE" --procargs "$HOLD" --depth 2)

"$RUN/probe" "${ARGS[@]}" > "$OUT/control.txt" 2>&1; echo "exit=$?" >> "$OUT/control.txt"
sandbox-exec -f "$HERE/rejected-localhost.sb" "$RUN/probe" "${ARGS[@]}" > "$OUT/rejected-localhost.txt" 2>&1
echo "exit=$?" >> "$OUT/rejected-localhost.txt"
sandbox-exec -D SOCK="$RUN/engine.sock" -f "$HERE/deny-ip-uds.sb" "$RUN/probe" "${ARGS[@]}" > "$OUT/deny-ip-uds.txt" 2>&1
echo "exit=$?" >> "$OUT/deny-ip-uds.txt"
# deny-default: the probe is the "engine", so ENGINE, DATA and WORK are all the run dir.
sandbox-exec -D SOCK="$RUN/engine.sock" -D ENGINE="$RUN" -D DATA="$RUN" -D WORK="$RUN" -f "$HERE/deny-default.sb" \
  "$RUN/probe" "${ARGS[@]}" > "$OUT/deny-default.txt" 2>&1
echo "exit=$?" >> "$OUT/deny-default.txt"

# The shipped profiles. The probe is the "engine", alone in its bundle's MacOS folder
# (ENGINE). DATA, DRAFT and VAD name one file in OUTSIDE, so fixture.txt beside it must stay
# unreadable; sherpa-onnx's DATA and Qdrant's STORAGE are folders of their own.
SHIPPED="$HERE/../../../resources/sandbox"
B="$RUN/Probe.app"; mkdir -p "$B/Contents/MacOS" "$RUN/work" "$RUN/models" "$RUN/storage" "$RUN/cache"
cp "$RUN/probe" "$B/Contents/MacOS/probe"; echo model > "$OUTSIDE/model.bin"
SARGS=("${LAN[@]}" --sock "$RUN/work/engine.sock" --hostsock "$RUN/host.sock" --outside "$OUTSIDE" --procargs "$HOLD" --depth 2)
for p in llama-server whisper-server sherpa-onnx qdrant; do
  [ "$p" = sherpa-onnx ] && DATA="$RUN/models" || DATA="$OUTSIDE/model.bin"
  sandbox-exec -D ENGINE="$B/Contents/MacOS" -D BINARY="$B/Contents/MacOS/probe" -D BUNDLE="$B" -D CACHE="$RUN/cache" \
    -D DATA="$DATA" -D DRAFT="$DATA" -D VAD="$DATA" -D STORAGE="$RUN/storage" -D WORK="$RUN/work" \
    -D SOCK="$RUN/work/engine.sock" -f "$SHIPPED/$p.sb" "$B/Contents/MacOS/probe" "${SARGS[@]}" > "$OUT/shipped-$p.txt" 2>&1
  echo "exit=$?" >> "$OUT/shipped-$p.txt"
done

if [ -n "$MODEL" ]; then
  SOCK="$RUN/llama.sock"; L="$OUT/llama.txt"; : > "$L"
  PROFILE="${PROFILE:-deny-ip-uds}"; echo "profile=$PROFILE" >> "$L"
  SBX=(sandbox-exec -D SOCK="$SOCK" -D ENGINE="$(cd "$BIN" && pwd -P)" -D WORK="$RUN" \
    -D DATA="$(cd "$(dirname "$MODEL")" && pwd -P)/$(basename "$MODEL")" -f "$HERE/$PROFILE.sb")
  codesign -dv --verbose=2 "$BIN/llama-server-darwin-arm64" 2>&1 | grep -E "^(CodeDirectory|Signature|TeamIdentifier|Authority)" \
    | sed -E 's/^(Authority=Developer ID Application:).*/\1 REDACTED/; s/^TeamIdentifier=.*/TeamIdentifier=REDACTED/; s/^/codesign: /' >> "$L"
  spctl -a -vv -t exec "$(cd "$BIN/../../.." && pwd)" 2>&1 | grep -E "accepted|rejected|source=" | sed 's/^/gatekeeper: /' >> "$L"
  REQ='{"prompt":"Count from one to five:","n_predict":32,"temperature":0,"cache_prompt":false}'
  # Median of 5 timed requests after one warm-up; every request must return HTTP 200,
  # or the result is FAILED rather than a number.
  median() {
    local r ok=1 times=()
    for _ in 1 2 3 4 5 6; do
      # curl --fail would let 3xx through, so check the status code itself.
      r=$(curl -s -o /dev/null -w "%{http_code} %{time_total}" "$@" -H content-type:application/json -d "$REQ") || ok=0
      [ "${r%% *}" = 200 ] || ok=0
      times+=("${r#* }")
    done
    [ "$ok" = 1 ] && printf '%s\n' "${times[@]:1}" | sort -n | sed -n 3p || echo FAILED
  }
  now() { perl -MTime::HiRes=time -e 'printf "%.1f", time'; }
  T0=$(now)
  "${SBX[@]}" "$BIN/llama-server-darwin-arm64" \
    -m "$MODEL" --host "$SOCK" -ngl 99 -c 2048 > "$OUT/llama-server.log" 2>&1 &
  P=$!
  UP=FAILED
  for _ in $(seq 1 450); do curl -s --unix-socket "$SOCK" http://x/health | grep -q ok && { UP=$(echo "$(now) - $T0" | bc); break; }; sleep 0.2; done
  echo "startup_to_health_s sandboxed=$UP" >> "$L"
  echo "health=$(curl -s --unix-socket "$SOCK" http://x/health)" >> "$L"
  curl -s --unix-socket "$SOCK" http://x/completion -H content-type:application/json \
    -d '{"prompt":"The capital of France is","n_predict":12,"temperature":0}' \
    | python3 -c 'import sys,json; r=json.load(sys.stdin); print("completion=" + repr(r["content"])); print("predicted_per_second=%.1f" % r["timings"]["predicted_per_second"])' >> "$L"
  grep -E "MTL0|listening on" "$OUT/llama-server.log" | sed 's/^/log: /' >> "$L"
  "$RUN/verify" "$P" | sed 's/^/verify: /' >> "$L"
  echo "latency_median_s sandboxed_unix_socket=$(median --unix-socket "$SOCK" http://x/completion)" >> "$L"
  kill "$P"; wait "$P" 2>/dev/null
  if lsof -nP -iTCP:18556 -sTCP:LISTEN > /dev/null 2>&1; then
    echo "latency_median_s unsandboxed_tcp_loopback=SKIPPED (port 18556 already in use)" >> "$L"
  else
    "$BIN/llama-server-darwin-arm64" -m "$MODEL" --host 127.0.0.1 --port 18556 -ngl 99 -c 2048 > "$OUT/llama-server-control.log" 2>&1 &
    P=$!; T0=$(now)
    UP=FAILED
    for _ in $(seq 1 450); do curl -s http://127.0.0.1:18556/health | grep -q ok && { UP=$(echo "$(now) - $T0" | bc); break; }; sleep 0.2; done
    # Only measure the control if the listener on 18556 is the server this script started.
    if lsof -nP -a -p "$P" -iTCP:18556 -sTCP:LISTEN > /dev/null 2>&1; then
      echo "startup_to_health_s unsandboxed=$UP" >> "$L"
      "$RUN/verify" "$P" | sed 's/^/verify-control: /' >> "$L"
      echo "latency_median_s unsandboxed_tcp_loopback=$(median http://127.0.0.1:18556/completion)" >> "$L"
    else
      echo "latency_median_s unsandboxed_tcp_loopback=SKIPPED (control did not own port 18556)" >> "$L"
    fi
    kill "$P"; wait "$P" 2>/dev/null
  fi
  # The same binary, asked to listen on TCP inside the sandbox, must fail to bind.
  "${SBX[@]}" "$BIN/llama-server-darwin-arm64" \
    -m "$MODEL" --host 0.0.0.0 --port 18555 -c 512 > "$OUT/llama-server-tcp.log" 2>&1 &
  # Under deny-default, Metal initialization takes several seconds before the bind, so wait for it to exit.
  P=$!; for _ in $(seq 1 60); do kill -0 "$P" 2>/dev/null || break; sleep 1; done
  if kill -0 "$P" 2>/dev/null; then echo "tcp-bind: STILL RUNNING after 60 s" >> "$L"; kill "$P"; fi
  wait "$P" 2>/dev/null
  grep -E "couldn't bind" "$OUT/llama-server-tcp.log" | sed 's/^/tcp-bind: /' >> "$L"
fi
sleep 1
kill $(jobs -p) 2>/dev/null; wait 2>/dev/null
# Redact: host addresses, then user, host name and home directory.
i=1
# Longest first, so an address that is a prefix of another can't leave a fragment.
for a in $(tr ',' '\n' <<< "$ADDRS" | awk '{ print length, $0 }' | sort -rn | cut -d' ' -f2); do A="$a" N="IP_$i" perl -pi -e 's/\Q$ENV{A}\E/$ENV{N}/g' "$OUT"/*; i=$((i + 1)); done
U="$(id -un)" H="$(hostname -s)" perl -pi -e 's/\Q$ENV{HOME}\E/HOME/g; s/\b\Q$ENV{U}\E\b/USER/g; s/\b\Q$ENV{H}\E\b/HOST/gi' "$OUT"/*
echo "results in $OUT"
