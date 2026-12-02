#!/bin/bash
# D16 spike: why Metal engines start slowly under deny-default, and whether a
# private shader cache fixes it. Runs the packaged llama-server
#   - as shipped (a bare executable, so Metal uses the shared per-user cache), and
#   - from a minimal bundle with its own CFBundleIdentifier, ad-hoc signed here
#     (a shipped bundle would be Developer ID-signed), so Metal uses a private cache,
# under deny-default.sb alone and with metal-cache.sb added.
#
#   scripts/spike/isolation/metal/test-macos.sh OUT_DIR MODEL.gguf
#
# Needs: codesign, curl, perl, python3, /usr/bin/sandbox-exec, and a packaged
# /Applications/Loqui.app (override with LOQUI_BIN=<dir with llama-server>).
# Uses no Loqui profile; the model is only read. Creates, then removes, the test
# bundle's own cache directory. Results are redacted at the end.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
ISO="$(cd "$HERE/.." && pwd)"
[ $# -eq 2 ] || { echo "usage: $0 OUT_DIR MODEL.gguf" >&2; exit 2; }
[ -e "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ] && { echo "OUT_DIR must be new or empty: $1" >&2; exit 2; }
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
MODEL="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
BIN="$(cd "${LOQUI_BIN:-/Applications/Loqui.app/Contents/Resources/bin}" && pwd -P)"
BUNDLE_ID=io.github.snowopsdev.loqui.d16-spike.llama
CACHE_ROOT="$(cd "$(getconf DARWIN_USER_CACHE_DIR)" && pwd -P)"
CACHE="$CACHE_ROOT/$BUNDLE_ID"
RUN="$(mktemp -d /tmp/d16metal.XXXXXX)"; RUN="$(cd "$RUN" && pwd -P)"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "${RUN:?}" "${CACHE:?}"' EXIT
[ -e "$CACHE" ] && { echo "test cache already exists: $CACHE" >&2; exit 2; }

# The bundle: llama-server and its dylibs in Contents/MacOS, plus an Info.plist.
APP="$RUN/LlamaSpike.app"; mkdir -p "$APP/Contents/MacOS"
cp -p "$BIN"/llama-server-darwin-arm64 "$BIN"/*.dylib "$APP/Contents/MacOS/"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
<key>CFBundleExecutable</key><string>llama-server-darwin-arm64</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
# A copied binary is sealed alone, not with the bundle; macOS kills such a
# bundle on launch and moves it to the Trash. Sealing the whole bundle avoids that.
for f in "$APP"/Contents/MacOS/*.dylib; do codesign --force --sign - "$f" 2>/dev/null; done
codesign --force --sign - "$APP" 2>/dev/null && codesign --verify --strict "$APP" || { echo "bundle signing failed" >&2; exit 1; }

DD="$ISO/deny-default.sb"
DDM="$RUN/deny-default-metal-cache.sb"; cat "$DD" "$HERE/metal-cache.sb" > "$DDM"
CACHE_ONLY="$RUN/cache-without-lookup.sb"; { cat "$DD"; grep -v opendirectoryd "$HERE/metal-cache.sb"; } > "$CACHE_ONLY"
{ sw_vers; uname -m; date -u; "$BIN/llama-server-darwin-arm64" --version 2>&1 | head -1; } > "$OUT/host.txt"

now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }
L="$OUT/metal.txt"; : > "$L"
# run LABEL EXE PROFILE|- : time from launch to a healthy socket, one completion,
# and this run's sandbox denials.
run() {
  local label=$1 exe=$2 profile=$3 w s p t0 up r since
  w="$(mktemp -d "$RUN/w.XXXXXX")"; s="$w/l.sock"
  local engine; engine="$(cd "$(dirname "$exe")" && pwd -P)"
  since=$(date '+%Y-%m-%d %H:%M:%S'); t0=$(now)
  if [ "$profile" = - ]; then
    (cd "$w" && exec "$exe" -m "$MODEL" --host "$s" -ngl 99 -c 2048) > "$w/server.log" 2>&1 &
  else
    (cd "$w" && exec sandbox-exec -D ENGINE="$engine" -D DATA="$MODEL" -D WORK="$w" -D SOCK="$s" \
      -D BUNDLE="$APP" -D CACHE="$CACHE" -f "$profile" "$exe" -m "$MODEL" --host "$s" -ngl 99 -c 2048) > "$w/server.log" 2>&1 &
  fi
  p=$!; up=FAILED
  for _ in $(seq 1 300); do
    curl -s --unix-socket "$s" http://x/health 2>/dev/null | grep -q ok && { up=$(echo "$(now) - $t0" | bc); break; }
    kill -0 "$p" 2>/dev/null || break; sleep 0.1
  done
  r=$(curl -s --unix-socket "$s" http://x/completion -H content-type:application/json \
    -d '{"prompt":"The capital of France is","n_predict":6,"temperature":0}' \
    | python3 -c 'import sys,json; print(repr(json.load(sys.stdin)["content"]))' 2>/dev/null)
  kill "$p" 2>/dev/null; wait "$p" 2>/dev/null
  echo "$label startup_to_health_s=$up completion=${r:-FAILED}" >> "$L"
  if [ "$profile" != - ]; then
    sleep 1
    log show --start "$since" --style compact --predicate "sender == \"Sandbox\" AND eventMessage CONTAINS \"($p)\"" 2>/dev/null \
      | grep -o 'deny(1) .*' | sort | uniq -c | sort -rn > "$OUT/denials-$label.txt"
  fi
}
PLAIN="$BIN/llama-server-darwin-arm64"
INB="$APP/Contents/MacOS/llama-server-darwin-arm64"

run unsandboxed-plain "$PLAIN" -
run deny-default-plain "$PLAIN" "$DD"
run deny-default-bundle "$INB" "$DD"
run cache-without-lookup-bundle "$INB" "$CACHE_ONLY"
rm -rf "$CACHE"  # cold: nothing an earlier case may have cached
run metal-cache-bundle-cold "$INB" "$DDM"
find "$CACHE" -type f | sed "s#^$CACHE_ROOT#CACHE_ROOT#" | sort > "$OUT/cache-files.txt"
du -sk "$CACHE" | awk '{print "cache_kib=" $1}' >> "$L"
for i in 1 2 3; do run "metal-cache-bundle-warm$i" "$INB" "$DDM"; done
# Whether the cached runs still reached for the shared per-user cache, which
# sits directly under DARWIN_USER_CACHE_DIR rather than under the bundle id.
grep -hF "$CACHE_ROOT/com.apple.metal" "$OUT"/denials-metal-cache-bundle-*.txt \
  > "$OUT/shared-cache-denials-with-private-cache.txt"
echo "shared_cache_denials_with_private_cache=$(wc -l < "$OUT/shared-cache-denials-with-private-cache.txt" | tr -d ' ')" >> "$L"

U="$(id -un)" H="$(hostname -s)" perl -pi -e 's/\Q$ENV{HOME}\E/HOME/g; s/\b\Q$ENV{U}\E\b/USER/g; s/\b\Q$ENV{H}\E\b/HOST/gi' "$OUT"/*
perl -pi -e 's#/private/var/folders/[^/]+/[^/]+/#USER_DIRS/#g; s#/var/folders/[^/]+/[^/]+/#USER_DIRS/#g' "$OUT"/*
cat "$L"
