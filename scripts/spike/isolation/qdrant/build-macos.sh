#!/bin/bash
# D16 spike (Plan 07, Task 0): build Qdrant v1.19.1 on macOS arm64 with the
# resources/patches/qdrant-unix-socket.patch REST-over-Unix-socket option
# (service.unix_socket_path).
#
#   scripts/spike/isolation/qdrant/build-macos.sh [WORK_DIR] [JOBS]
#
# WORK_DIR defaults to ~/Projects/d16-spike/qdrant; JOBS defaults to 8.
# Needs: curl, shasum, unzip, patch and rustup. Qdrant 1.19.1 declares
# rust-version 1.97, so the pinned toolchain and protoc are installed into
# WORK_DIR/tools (RUSTUP_HOME there; nothing global changes). The binary ends up
# at WORK_DIR/src/target/release/qdrant.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PATCH="$(cd "$HERE/../../../.." && pwd)/resources/patches/qdrant-unix-socket.patch"
WORK="${1:-$HOME/Projects/d16-spike/qdrant}"
JOBS="${2:-8}"
QDRANT_TAG=v1.19.1
QDRANT_SHA256=ca9f0cb5a6954d253b51f249161cb63e2c3fee2a3bf360056cf01f0e70b2b878
PROTOC_VERSION=34.1   # what qdrant's own CI pins (.github/actions/setup-protoc)
PROTOC_SHA256=2c7e92b8b578916937df132b3032e2e8e6c170862ecf7a8333094a6f3d03650c
RUST_TOOLCHAIN=1.97.0  # qdrant's Cargo.toml rust-version
RUSTUP="$(command -v rustup || echo "$HOME/.cargo/bin/rustup")"

mkdir -p "$WORK/tools/protoc"
cd "$WORK"

# Source tarball, not git clone: the repo uses git-lfs for test data, which a
# clone without git-lfs installed fails to check out.
if [ ! -f "qdrant-$QDRANT_TAG.tar.gz" ]; then
  curl -fsSL -o "qdrant-$QDRANT_TAG.tar.gz" \
    "https://github.com/qdrant/qdrant/archive/refs/tags/$QDRANT_TAG.tar.gz"
fi
echo "$QDRANT_SHA256  qdrant-$QDRANT_TAG.tar.gz" | shasum -a 256 -c -

if [ ! -x tools/protoc/bin/protoc ]; then
  curl -fsSL -o tools/protoc/protoc.zip \
    "https://github.com/protocolbuffers/protobuf/releases/download/v$PROTOC_VERSION/protoc-$PROTOC_VERSION-osx-aarch_64.zip"
  echo "$PROTOC_SHA256  tools/protoc/protoc.zip" | shasum -a 256 -c -
  (cd tools/protoc && unzip -oq protoc.zip)
fi

# src/.d16-patched marks a tree this script created. It holds either the line
# "extracted-unpatched" or the exact patch applied to the tree. The script never
# deletes src.
MARK=src/.d16-patched
UNPATCHED=extracted-unpatched
if [ -e src ] && [ ! -f "$MARK" ]; then
  echo "refusing: $WORK/src exists but was not created by this script (no $MARK)." >&2
  echo "Move it away or pass another WORK_DIR." >&2
  exit 1
fi
if [ -f "$MARK" ] && [ ! -s "$MARK" ]; then
  # An older version of this script left an empty marker after patching, so the
  # tree's state is unknown. Don't guess.
  echo "refusing: $MARK is empty (left by an older build-macos.sh); the patch state is unknown." >&2
  echo "Use a fresh WORK_DIR." >&2
  exit 1
fi
if [ ! -e src ]; then
  mkdir src && echo "$UNPATCHED" > "$MARK"
  tar -xzf "qdrant-$QDRANT_TAG.tar.gz" -C src --strip-components 1
fi
# Swap in a changed patch in place (reverse the old one) so target/ stays incremental.
if ! cmp -s "$MARK" "$PATCH"; then
  if [ "$(cat "$MARK")" != "$UNPATCHED" ]; then (cd src && patch -R -p1 < .d16-patched); fi
  (cd src && patch -p1 < "$PATCH")
  cp "$PATCH" "$MARK"
fi

export RUSTUP_HOME="$WORK/tools/rustup"
"$RUSTUP" toolchain install "$RUST_TOOLCHAIN" --profile minimal --no-self-update
cd src
"$RUSTUP" run "$RUST_TOOLCHAIN" rustc --version
START=$(date +%s)
PROTOC="$WORK/tools/protoc/bin/protoc" "$RUSTUP" run "$RUST_TOOLCHAIN" \
  cargo build --release --bin qdrant -j "$JOBS"
echo "build_seconds=$(( $(date +%s) - START ))"
./target/release/qdrant --version
