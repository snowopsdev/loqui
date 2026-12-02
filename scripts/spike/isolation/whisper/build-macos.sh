#!/bin/bash
# D16 spike (Plan 07, Task 0, macOS): build whisper-server with Unix socket
# support. Clones the OpenWhispr whisper.cpp fork at the tag Loqui pins
# (src/helpers/whisperCppRelease.js), applies resources/patches/whisper-server-unix-socket.patch, and
# builds with Metal using the fork's own arm64 release flags
# (.github/workflows/build-binaries.yml, minus ccache).
#
#   scripts/spike/isolation/whisper/build-macos.sh [WORK_DIR]
#
# WORK_DIR defaults to ~/d16-spike-whisper. Result: WORK_DIR/src/build/bin/whisper-server
# Needs: git, clang (Xcode command line tools), python3. If cmake is not on PATH,
# it is installed with pip into WORK_DIR/tools (nothing global).
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../../../.." && pwd)"
WORK="${1:-$HOME/d16-spike-whisper}"
mkdir -p "$WORK"; WORK="$(cd "$WORK" && pwd -P)"
TAG="${WHISPER_CPP_TAG:-$(sed -n 's/.*WHISPER_CPP_VERSION || "\([^"]*\)".*/\1/p' "$REPO_ROOT/src/helpers/whisperCppRelease.js")}"
[ -n "$TAG" ] || { echo "could not read WHISPER_CPP_TAG" >&2; exit 1; }
echo "tag=$TAG work=$WORK"

if [ ! -d "$WORK/src/.git" ]; then
  git -c advice.detachedHead=false clone -q --depth 1 --branch "$TAG" \
    https://github.com/OpenWhispr/whisper.cpp "$WORK/src"
fi
cd "$WORK/src"
echo "commit=$(git rev-parse HEAD)"
if git apply --reverse --check "$REPO_ROOT/resources/patches/whisper-server-unix-socket.patch" 2>/dev/null; then
  echo "patch already applied"
else
  git apply "$REPO_ROOT/resources/patches/whisper-server-unix-socket.patch"
fi

CMAKE="$(command -v cmake || true)"
if [ -z "$CMAKE" ]; then
  if [ ! -x "$WORK/tools/bin/cmake" ]; then
    python3 -m venv "$WORK/tools"
    "$WORK/tools/bin/pip" install -q cmake
  fi
  CMAKE="$WORK/tools/bin/cmake"
fi
"$CMAKE" --version | head -1

"$CMAKE" -B build \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0 \
  -DGGML_BLAS=OFF \
  -DWHISPER_METAL=ON \
  -DGGML_METAL=ON \
  -DBUILD_SHARED_LIBS=OFF
"$CMAKE" --build build --config Release --target whisper-server -j "$(sysctl -n hw.logicalcpu)"
ls -l build/bin/whisper-server
