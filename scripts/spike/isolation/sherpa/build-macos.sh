#!/bin/bash
# D16 spike (Plan 07, Task 0): build the sherpa-onnx online and offline
# WebSocket servers with Loqui's loopback patch plus sherpa-onnx-unix-socket.patch,
# which adds --unix-socket=PATH. macOS arm64 only. Research build: it does not
# touch resources/bin or any Loqui build output.
#
#   scripts/spike/isolation/sherpa/build-macos.sh [WORK_DIR]
#
# WORK_DIR defaults to ~/Projects/d16-spike/sherpa. Output: WORK_DIR/bin with
# both servers and the libonnxruntime.dylib they load (@loader_path).
# Needs: git, cmake, make, clang. JOBS sets build parallelism (default 6).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
WORK="${1:-$HOME/Projects/d16-spike/sherpa}"
JOBS="${JOBS:-6}"
# As scripts/build-sherpa-websocket.js: the commit tagged v1.13.8.
SOURCE_COMMIT=11afbd009a7f8c08f4bcf2fc1b265d0df4670fbf
MIN_MACOS=15.5  # PARAKEET_MINIMUM_MACOS_VERSION
SRC="$WORK/src"; BUILD="$WORK/build"; OUT="$WORK/bin"
mkdir -p "$WORK"

if [ ! -d "$SRC/.git" ]; then
  # A depth-1 fetch by commit id, so git checks the tree against the pin.
  git init -q "$SRC"
  git -C "$SRC" fetch -q --depth 1 https://github.com/k2-fsa/sherpa-onnx "$SOURCE_COMMIT"
  git -C "$SRC" checkout -q FETCH_HEAD
  git -C "$SRC" apply "$ROOT/resources/patches/sherpa-onnx-loopback.patch"
  git -C "$SRC" apply "$ROOT/resources/patches/sherpa-onnx-unix-socket.patch"
fi
test "$(git -C "$SRC" rev-parse HEAD)" = "$SOURCE_COMMIT"

# The configure arguments of scripts/build-sherpa-websocket.js for darwin-arm64.
cmake -S "$SRC" -B "$BUILD" -G "Unix Makefiles" \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=ON \
  -DSHERPA_ONNX_ENABLE_WEBSOCKET=ON \
  -DSHERPA_ONNX_ENABLE_BINARY=ON \
  -DSHERPA_ONNX_ENABLE_TTS=OFF \
  -DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=OFF \
  -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF \
  -DSHERPA_ONNX_ENABLE_PYTHON=OFF \
  -DSHERPA_ONNX_ENABLE_TESTS=OFF \
  -DSHERPA_ONNX_ENABLE_C_API=OFF \
  -DSHERPA_ONNX_ENABLE_JNI=OFF \
  -DSHERPA_ONNX_BUILD_C_API_EXAMPLES=OFF \
  -DSHERPA_ONNX_USE_PRE_INSTALLED_ONNXRUNTIME_IF_AVAILABLE=OFF \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  "-DCMAKE_C_FLAGS=-ffile-prefix-map=$SRC=sherpa-onnx -ffile-prefix-map=$BUILD=build" \
  "-DCMAKE_CXX_FLAGS=-ffile-prefix-map=$SRC=sherpa-onnx -ffile-prefix-map=$BUILD=build" \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_MACOS"
cmake --build "$BUILD" --parallel "$JOBS" \
  --target sherpa-onnx-online-websocket-server sherpa-onnx-offline-websocket-server

mkdir -p "$OUT"
for b in sherpa-onnx-online-websocket-server sherpa-onnx-offline-websocket-server; do
  cp -f "$BUILD/bin/$b" "$OUT/$b"
  codesign --force --sign - "$OUT/$b"
done
# The pinned ONNX Runtime the build linked (the arm64 1.28.2 zip Loqui ships).
cp -f "$BUILD/_deps/onnxruntime-src/lib/libonnxruntime.dylib" "$OUT/"
for b in "$OUT"/sherpa-onnx-*-websocket-server; do
  help="$("$b" --help 2>&1 || true)"
  [[ $help == *--unix-socket* ]] || { echo "$b lacks --unix-socket" >&2; exit 1; }
  grep -q "Listening on: 127.0.0.1:" "$b" || { echo "$b lacks the loopback patch" >&2; exit 1; }
done
echo "built: $OUT"
