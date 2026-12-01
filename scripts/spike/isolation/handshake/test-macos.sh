#!/bin/bash
# D16 spike: the pre-exec handshake on macOS. main.js (Node, as Loqui's main)
# spawns launcher.c, which sandboxes itself and waits; main checks the PID with
# sandbox_check and only then lets it exec the engine.
#
#   scripts/spike/isolation/handshake/test-macos.sh OUT_DIR MODEL.gguf
#
# Needs: clang, node, /usr/bin/sandbox-exec (for the comparison run), and a
# packaged /Applications/Loqui.app (override with LOQUI_BIN=<dir with llama-server>).
# Uses no Loqui profile; the model is only read. Results are redacted at the end.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ISO="$(cd "$HERE/.." && pwd)"
[ $# -eq 2 ] || { echo "usage: $0 OUT_DIR MODEL.gguf" >&2; exit 2; }
[ -e "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ] && { echo "OUT_DIR must be new or empty: $1" >&2; exit 2; }
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
MODEL="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
BIN="$(cd "${LOQUI_BIN:-/Applications/Loqui.app/Contents/Resources/bin}" && pwd -P)"
RUN="$(mktemp -d /tmp/d16hs.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"  # Seatbelt matches real paths
OUTSIDE="$(mktemp -d /tmp/d16hs-outside.XXXXXX)"; OUTSIDE="$(cd "$OUTSIDE" && pwd -P)"; echo fixture > "$OUTSIDE/fixture.txt"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "${RUN:?}" "${OUTSIDE:?}"' EXIT

clang -O1 -Wall -o "$RUN/launcher" "$HERE/launcher.c" && clang -O1 -o "$RUN/probe" "$ISO/probe.c" \
  && clang -O1 -o "$RUN/verify" "$ISO/verify.c" || exit 1
{ sw_vers; uname -m; date -u; echo "node $(node --version)"; } > "$OUT/host.txt"

ALL=network-outbound,network-bind,network-inbound,mach-lookup,file-read-data
DD="$ISO/deny-default.sb"
# The probe is the engine: ENGINE, DATA and WORK are all the run directory.
PARAMS=(-D ENGINE="$RUN" -D DATA="$RUN" -D WORK="$RUN" -D SOCK="$RUN/engine.sock")
PROBE=("$RUN/probe" --sock "$RUN/engine.sock" --outside "$OUTSIDE")
SUMMARY="$OUT/summary.txt"; : > "$SUMMARY"
FAILS=0

# main NAME [main.js args...]: runs one handshake; output in NAME.txt, engine output in NAME.log.
main() {
  local name=$1; shift
  rm -f "$RUN/engine.sock"
  node "$HERE/main.js" --verify "$RUN/verify" --work "$RUN" --log "$OUT/$name.log" "$@" > "$OUT/$name.txt" 2>&1
  echo "main.exit=$?" >> "$OUT/$name.txt"
}
has() { grep -qxF "$2" "$OUT/$1.txt"; }
check() {  # check NAME DESCRIPTION CONDITION...
  local name=$1 desc=$2; shift 2
  if "$@"; then echo "PASS $name: $desc" >> "$SUMMARY"; else echo "FAIL $name: $desc" >> "$SUMMARY"; FAILS=$((FAILS + 1)); fi
}
probe_ran() { grep -q '^udp4=' "$OUT/$1.log"; }
probe_ok() { probe_ran "$1" && has "$1" "$2"; }  # probe_ok NAME EXIT_LINE
no_exec() { grep -q no-exec "$OUT/$1.txt" && has "$1" launcher.exit=71; }
not() { ! "$@"; }

# 1. Probe through the handshake under deny-default, against the same probe under sandbox-exec.
main probe-deny-default --launcher "$RUN/launcher" --profile "$DD" --require "$ALL" "${PARAMS[@]}" -- "${PROBE[@]}"
rm -f "$RUN/engine.sock"
(cd "$RUN" && sandbox-exec "${PARAMS[@]}" -f "$DD" "${PROBE[@]}") > "$OUT/probe-sandbox-exec.log" 2>&1
SBX_EXIT=$?
check probe-deny-default "main verified and sent the go-ahead" has probe-deny-default "decision=go"
check probe-deny-default "the probe ran and exited 0" probe_ok probe-deny-default "engine.exit=0"
check probe-deny-default "the sandbox-exec comparison run exited 0" test "$SBX_EXIT" = 0
check probe-deny-default "exec reported by EOF on fd 3" has probe-deny-default "exec=ok"
check probe-deny-default "probe output identical to the sandbox-exec run" \
  diff -q "$OUT/probe-deny-default.log" "$OUT/probe-sandbox-exec.log"
check probe-deny-default "main exit 0" has probe-deny-default "main.exit=0"

# 2. llama-server through the handshake under deny-default, over its Unix socket, with Node's socketPath.
W="$(mktemp -d "$RUN/llama.XXXXXX")"; W="$(cd "$W" && pwd -P)"
printf '%s' '{"prompt":"The capital of France is","n_predict":12,"temperature":0,"cache_prompt":false}' > "$RUN/req.json"
node "$HERE/main.js" --launcher "$RUN/launcher" --verify "$RUN/verify" --work "$W" --log "$OUT/llama-deny-default.log" \
  --profile "$DD" --require "$ALL" -D ENGINE="$BIN" -D DATA="$MODEL" -D WORK="$W" -D SOCK="$W/llama.sock" \
  --sock "$W/llama.sock" --health /health --request POST /completion "$RUN/req.json" \
  -- "$BIN/llama-server-darwin-arm64" -m "$MODEL" --host "$W/llama.sock" -ngl 99 -c 2048 > "$OUT/llama-deny-default.txt" 2>&1
echo "main.exit=$?" >> "$OUT/llama-deny-default.txt"
check llama-deny-default "health and completion over the socket, engine verified" has llama-deny-default "main.exit=0"
check llama-deny-default "completion returned HTTP 200" has llama-deny-default "request.status=200"
check llama-deny-default "after exec: same PID, still sandboxed with every checked operation denied" \
  has llama-deny-default "engine.verify=ok"
check llama-deny-default "after exec: the engine holds no copy of the control channel" \
  has llama-deny-default "engine.controlChannel=released (EOF while the engine runs)"
check llama-deny-default "after exec: the PID runs llama-server" grep -q "^engine.image=.*llama-server-darwin-arm64$" "$OUT/llama-deny-default.txt"
check llama-deny-default "engine wrote its log through Node's stdio pipes" grep -q "listening on" "$OUT/llama-deny-default.log"

# 3. The weaker deny-IP profile passes the network-only requirement and fails the full one.
main probe-deny-ip-uds --launcher "$RUN/launcher" --profile "$ISO/deny-ip-uds.sb" -D SOCK="$RUN/engine.sock" -- "${PROBE[@]}"
check probe-deny-ip-uds "network-only requirement: go" has probe-deny-ip-uds "decision=go"
check probe-deny-ip-uds "the probe ran and exited 0" probe_ok probe-deny-ip-uds "main.exit=0"
main probe-deny-ip-uds-strict --launcher "$RUN/launcher" --profile "$ISO/deny-ip-uds.sb" --require "$ALL" \
  -D SOCK="$RUN/engine.sock" -- "${PROBE[@]}"
check probe-deny-ip-uds-strict "full requirement: refused (mach-lookup, file-read-data allowed)" \
  has probe-deny-ip-uds-strict "decision=refused mach-lookup=allowed file-read-data=allowed"
check probe-deny-ip-uds-strict "engine never ran" not probe_ran probe-deny-ip-uds-strict

# 4. Sandboxed but permissive: refused.
main allow-all --launcher "$RUN/launcher" --profile "$HERE/allow-all.sb" -- "${PROBE[@]}"
check allow-all "refused although sandboxed=yes" has allow-all "decision=refused network-outbound=allowed network-bind=allowed network-inbound=allowed"
check allow-all "engine never ran" not probe_ran allow-all
check allow-all "main exit 3" has allow-all "main.exit=3"

# 5. A launcher that claims to be sandboxed but isn't: refused from main's own check.
main fake-launcher --launcher "$HERE/fake-launcher.sh" --profile "$DD" "${PARAMS[@]}" -- "${PROBE[@]}"
check fake-launcher "refused: sandboxed=no" grep -q "^decision=refused sandboxed=no" "$OUT/fake-launcher.txt"
check fake-launcher "engine never ran" not probe_ran fake-launcher

# 6. A missing profile parameter: the profile doesn't load, the launcher never reports ready.
main missing-param --launcher "$RUN/launcher" --profile "$DD" -D ENGINE="$RUN" -D DATA="$RUN" -D WORK="$RUN" -- "${PROBE[@]}"
check missing-param "launcher exit 70 before ready" has missing-param "launcher.exit=70"
check missing-param "engine never ran" not probe_ran missing-param

# 7. Main closes the channel without the go-ahead, or sends the wrong bytes: no exec.
main no-ack --launcher "$RUN/launcher" --profile "$DD" "${PARAMS[@]}" --no-ack -- "${PROBE[@]}"
check no-ack "launcher exit 71" has no-ack "launcher.exit=71"
check no-ack "engine never ran" not probe_ran no-ack
for c in "bad-ack:nope" "short-ack:ex" "long-ack:exec-now"; do
  name=${c%%:*}
  main "$name" --launcher "$RUN/launcher" --profile "$DD" "${PARAMS[@]}" --ack "${c#*:}\\n" -- "${PROBE[@]}"
  check "$name" "launcher replies no-exec and exits 71" no_exec "$name"
  check "$name" "engine never ran" not probe_ran "$name"
done

# 8. An engine outside ENGINE: the sandbox denies the exec, and main hears why.
main exec-outside --launcher "$RUN/launcher" --profile "$DD" "${PARAMS[@]}" -- /usr/bin/true
check exec-outside "exec failed with EPERM" has exec-outside "exec=failed Operation not permitted"
check exec-outside "launcher exit 72" has exec-outside "launcher.exit=72"

U="$(id -un)" H="$(hostname -s)" perl -pi -e 's/\Q$ENV{HOME}\E/HOME/g; s/\b\Q$ENV{U}\E\b/USER/g; s/\b\Q$ENV{H}\E\b/HOST/gi' "$OUT"/*
echo "failed=$FAILS" >> "$SUMMARY"
cat "$SUMMARY"
[ "$FAILS" = 0 ]
