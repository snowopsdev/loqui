#!/bin/bash
# D16: the Metal engines as a packaged Loqui.app ships them, each in its own
# bundle under Contents/Resources/bin (scripts/lib/mac-engine-bundles.js).
# Checks each bundle's identifier and signature, then measures launch to a
# first answer:
#   - llama-server from its packaged bundle, unsandboxed (first launch, then
#     warm), and under
#     deny-default.sb + metal-cache.sb with an empty, then a warm, private cache;
#   - whisper-server from its packaged bundle, unsandboxed over TCP loopback (the
#     shipped build can't listen on a Unix socket), with an empty, then a warm,
#     private cache;
#   - optionally, the patched socket whisper-server (whisper/build-macos.sh)
#     sealed into a copy of that bundle, under deny-default.sb + metal-cache.sb.
#
#   scripts/spike/isolation/metal/test-packaged-macos.sh OUT_DIR APP LLAMA.gguf WHISPER.bin [PATCHED_WHISPER]
#
# Needs: codesign, curl, perl, python3, say, afconvert, plutil, sandbox-exec.
# Uses no Loqui profile; models are only read. The engines' private caches
# (DARWIN_USER_CACHE_DIR/<bundle id>) must not exist yet; the run removes them
# when it ends. TCP port: WHISPER_PORT (default 19300). Results are redacted.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ISO="$(cd "$HERE/.." && pwd)"
[ $# -ge 4 ] || { echo "usage: $0 OUT_DIR APP LLAMA.gguf WHISPER.bin [PATCHED_WHISPER]" >&2; exit 2; }
[ -e "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ] && { echo "OUT_DIR must be new or empty: $1" >&2; exit 2; }
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
APP="$(cd "$2" && pwd -P)"
abs() { echo "$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")"; }
LLAMA_MODEL="$(abs "$3")"; WHISPER_MODEL="$(abs "$4")"
PATCHED="${5:+$(abs "$5")}"
PORT="${WHISPER_PORT:-19300}"
BIN="$APP/Contents/Resources/bin"
LB="$BIN/llama-server.app"; WB="$BIN/whisper-server.app"
LEXE="$LB/Contents/MacOS/llama-server-darwin-arm64"; WEXE="$WB/Contents/MacOS/whisper-server-darwin-arm64"
CACHE_ROOT="$(cd "$(getconf DARWIN_USER_CACHE_DIR)" && pwd -P)"
LID="$(plutil -extract CFBundleIdentifier raw "$LB/Contents/Info.plist")" || exit 1
WID="$(plutil -extract CFBundleIdentifier raw "$WB/Contents/Info.plist")" || exit 1
LCACHE="$CACHE_ROOT/$LID"; WCACHE="$CACHE_ROOT/$WID"
# Checked before the cleanup trap exists, so a cache this run didn't make is never removed.
for c in "$LCACHE" "$WCACHE"; do [ -e "$c" ] && { echo "engine cache already exists: $c" >&2; exit 2; }; done
RUN="$(mktemp -d /tmp/d16pkg.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "${RUN:?}" "${LCACHE:?}" "${WCACHE:?}"' EXIT
L="$OUT/packaged.txt"; : > "$L"
say_() { echo "$*" >> "$L"; }
now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }
since() { echo "$(now) - $1" | bc; }
empty_cache() { rm -rf "$1" && [ ! -e "$1" ] || { echo "could not empty $1" >&2; exit 1; }; }

{ sw_vers; uname -m; date -u; "$LEXE" --version 2>&1 | grep -m1 version; } > "$OUT/host.txt"

# 1. The bundles as packaged.
for b in "$LB" "$WB"; do
  name="$(basename "$b")"
  say_ "$name: CFBundleIdentifier=$(plutil -extract CFBundleIdentifier raw "$b/Contents/Info.plist")"
  say_ "$name: contents=$(ls "$b/Contents/MacOS" | tr '\n' ' ' | sed 's/ $//')"
  codesign --verify --strict "$b" 2>/dev/null && say_ "$name: codesign_verify_strict=ok" || say_ "$name: codesign_verify_strict=FAILED"
  sig="$(codesign -dvv "$b" 2>&1)"
  say_ "$name: signature=$(echo "$sig" | grep -q 'Signature=adhoc' && echo adhoc || echo "$sig" | sed -n 's/^Authority=\(Developer ID Application\):.*/\1: <signer>/p' | head -1) runtime=$(echo "$sig" | grep -q 'flags=.*runtime' && echo yes || echo no)"
done
codesign --verify --deep --strict "$APP" 2>/dev/null && say_ "Loqui.app: codesign_verify_deep_strict=ok" || say_ "Loqui.app: codesign_verify_deep_strict=FAILED"
spctl --assess --type execute "$APP" 2>/dev/null && say_ "Loqui.app: spctl=accepted" || say_ "Loqui.app: spctl=rejected (expected for an unsigned or unnotarized build)"

DDM="$RUN/deny-default-metal-cache.sb"; cat "$ISO/deny-default.sb" "$HERE/metal-cache.sb" > "$DDM"
# sandboxed BUNDLE CACHE DATA WORK SOCK EXE ARGS...
sandboxed() {
  local bundle=$1 cache=$2 data=$3 work=$4 sock=$5 exe=$6; shift 6
  exec sandbox-exec -D ENGINE="$(dirname "$exe")" -D DATA="$data" -D WORK="$work" -D SOCK="$sock" \
    -D BUNDLE="$bundle" -D CACHE="$cache" -f "$DDM" "$exe" "$@"
}
denials() { # $1 = label, $2 = pid, $3 = start time
  sleep 1
  if log show --start "$3" --style compact --predicate "sender == \"Sandbox\" AND eventMessage CONTAINS \"($2)\"" > "$RUN/log.txt" 2>/dev/null; then
    grep -o 'deny(1) .*' "$RUN/log.txt" | sort | uniq -c | sort -rn > "$OUT/denials-$1.txt"
    say_ "$1: sandbox_denials=$(wc -l < "$OUT/denials-$1.txt" | tr -d ' ') shared_cache_denials=$(grep -cF -e "$CACHE_ROOT/com.apple.metal" -e "$CACHE_ROOT/com.apple.gpuarchiver" "$OUT/denials-$1.txt")"
  else
    say_ "$1: sandbox_denials=UNKNOWN (log collection failed)"
  fi
}

# 2. llama-server: launch to a healthy server, then one completion.
llama() { # $1 = label, $2 = sandbox|plain
  local w s p t0 up=FAILED r ts
  w="$(mktemp -d "$RUN/w.XXXXXX")"; s="$w/l.sock"
  ts=$(date '+%Y-%m-%d %H:%M:%S'); t0=$(now)
  if [ "$2" = sandbox ]; then
    (cd "$w" && sandboxed "$LB" "$LCACHE" "$LLAMA_MODEL" "$w" "$s" "$LEXE" -m "$LLAMA_MODEL" --host "$s" -ngl 99 -c 2048) > "$w/log" 2>&1 &
  else
    (cd "$w" && exec "$LEXE" -m "$LLAMA_MODEL" --host "$s" -ngl 99 -c 2048) > "$w/log" 2>&1 &
  fi
  p=$!
  for _ in $(seq 1 300); do
    [ "$(curl -s -m 2 -o "$w/h" -w '%{http_code}' --unix-socket "$s" http://x/health 2>/dev/null)" = 200 ] \
      && grep -q '"status":"ok"' "$w/h" && { up=$(since "$t0"); break; }
    kill -0 "$p" 2>/dev/null || break; sleep 0.1
  done
  r=$(curl -s --unix-socket "$s" http://x/completion -H content-type:application/json \
    -d '{"prompt":"The capital of France is","n_predict":6,"temperature":0}' \
    | python3 -c 'import sys,json; print(repr(json.load(sys.stdin)["content"]))' 2>/dev/null)
  kill "$p" 2>/dev/null; wait "$p" 2>/dev/null
  say_ "$1: launch_to_health_s=$up completion=${r:-FAILED}"
  [ "$2" = sandbox ] && denials "$1" "$p" "$ts"
}
# The cache doesn't exist yet, so the first launch is the one after an install.
llama llama-unsandboxed-cold plain
llama llama-unsandboxed-warm plain
empty_cache "$LCACHE"
llama llama-sandboxed-cold sandbox
say_ "llama private cache: files=$(find "$LCACHE" -type f 2>/dev/null | wc -l | tr -d ' ') kib=$(du -sk "$LCACHE" 2>/dev/null | cut -f1)"
for i in 1 2 3; do llama "llama-sandboxed-warm$i" sandbox; done

# 3. whisper-server: launch to the first transcript of a short spoken clip.
TEXT="The quick brown fox jumps over the lazy dog."
say -o "$RUN/speech.aiff" "$TEXT" && afconvert -f WAVE -d LEI16@16000 "$RUN/speech.aiff" "$RUN/speech.wav" || exit 1
whisper() { # $1 = label, $2 = plain|sandbox, $3 = bundle, $4 = executable
  local w s p t0 health=FAILED first=FAILED text="" ts target
  w="$(mktemp -d "$RUN/w.XXXXXX")"; s="$w/w.sock"
  ts=$(date '+%Y-%m-%d %H:%M:%S'); t0=$(now)
  if [ "$2" = sandbox ]; then
    (cd "$w" && sandboxed "$3" "$WCACHE" "$WHISPER_MODEL" "$w" "$s" "$4" -m "$WHISPER_MODEL" --host "$s") > "$w/log" 2>&1 &
    target=(--unix-socket "$s" http://x)
  else
    (cd "$w" && exec "$4" -m "$WHISPER_MODEL" --host 127.0.0.1 --port "$PORT") > "$w/log" 2>&1 &
    target=("http://127.0.0.1:$PORT")
  fi
  p=$!
  local n=${#target[@]} url="${target[${#target[@]}-1]}"; local pre=("${target[@]:0:n-1}")
  for _ in $(seq 1 600); do
    curl -s -m 2 --noproxy "*" ${pre[@]+"${pre[@]}"} "$url/health" 2>/dev/null | grep -q '"status":"ok"' && { health=$(since "$t0"); break; }
    kill -0 "$p" 2>/dev/null || break; sleep 0.1
  done
  if [ "$health" != FAILED ] && curl -s --noproxy "*" -o "$w/r.json" ${pre[@]+"${pre[@]}"} "$url/inference" \
      -F file=@"$RUN/speech.wav" -F response_format=json -F temperature=0; then
    first=$(since "$t0")
    text=$(python3 -c 'import sys,json; print(" ".join(json.load(open(sys.argv[1]))["text"].split()))' "$w/r.json" 2>/dev/null)
  fi
  kill "$p" 2>/dev/null; wait "$p" 2>/dev/null
  say_ "$1: launch_to_health_s=$health launch_to_first_transcript_s=$first transcript=${text:-FAILED}"
  [ "$2" = sandbox ] && denials "$1" "$p" "$ts"
}
empty_cache "$WCACHE"
whisper whisper-unsandboxed-cold plain "$WB" "$WEXE"
say_ "whisper private cache: files=$(find "$WCACHE" -type f 2>/dev/null | wc -l | tr -d ' ') kib=$(du -sk "$WCACHE" 2>/dev/null | cut -f1)"
for i in 1 2 3; do whisper "whisper-unsandboxed-warm$i" plain "$WB" "$WEXE"; done

if [ -n "$PATCHED" ]; then
  # The packaged bundle with the patched socket build in place of the shipped one.
  PB="$RUN/whisper-server.app"; cp -Rp "$WB" "$PB"
  cp -p "$PATCHED" "$PB/Contents/MacOS/whisper-server-darwin-arm64"
  codesign --force --sign - "$PB" 2>/dev/null && codesign --verify --strict "$PB" || { echo "could not seal the patched bundle" >&2; exit 1; }
  empty_cache "$WCACHE"
  whisper whisper-patched-sandboxed-cold sandbox "$PB" "$PB/Contents/MacOS/whisper-server-darwin-arm64"
  for i in 1 2 3; do whisper "whisper-patched-sandboxed-warm$i" sandbox "$PB" "$PB/Contents/MacOS/whisper-server-darwin-arm64"; done
fi

U="$(id -un)" H="$(hostname -s)" perl -pi -e 's/\Q$ENV{HOME}\E/HOME/g; s/\b\Q$ENV{U}\E\b/USER/g; s/\b\Q$ENV{H}\E\b/HOST/gi' "$OUT"/*
perl -pi -e 's#/private/var/folders/[^/]+/[^/]+/#USER_DIRS/#g; s#/var/folders/[^/]+/[^/]+/#USER_DIRS/#g' "$OUT"/*
cat "$L"
