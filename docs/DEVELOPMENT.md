# Developing Loqui

Loqui uses one React renderer in an Electron application, with native helpers for desktop integration. Build desktop packages on the target platform: Linux x86_64 or Apple Silicon macOS. Browser preview work can be done without preparing the native runtime.

## Prerequisites

- Git and the exact Node version in [`.node-version`](../.node-version), with npm.
- For native builds: Python 3, a C/C++ toolchain, CMake, Ninja, and network access for pinned runtime sources and archives.
- On macOS: Xcode and its command-line tools, with the SDK expected by [`assert-toolchain.cjs`](../scripts/assert-toolchain.cjs), and [`rustup`](https://rustup.rs) for the Qdrant build. The release workflow records and checks the actual toolchain.
- On Linux: compiler tools, `pkg-config`, X11/XTest, evdev, PipeWire, AT-SPI2, and GLib development headers. AppImage launch needs FUSE support or extraction support in your environment.

On Ubuntu 22.04, the native dependencies used by CI can be installed with:

```sh
sudo apt-get update
sudo apt-get install -y build-essential python3 pkg-config libx11-dev libxtst-dev libevdev-dev libpipewire-0.3-dev libatspi2.0-dev libglib2.0-dev libfuse2 clang cmake ninja-build
```

Use your distribution's equivalent packages elsewhere. A graphical session and a usable OS credential store are needed for desktop testing; never run Loqui as root.

## Renderer preview

From the repository root:

```sh
npm ci --ignore-scripts
npm run dev:renderer
```

Open `http://127.0.0.1:5183/`. The browser preview uses sample content and simulated desktop services. It does not authenticate providers, record a real microphone, or download models. [Onboarding preview](ONBOARDING_PREVIEW.md) documents repeatable scenarios, direct links, and platform simulation.

The development server binds to loopback. To review from another computer, use an SSH tunnel, or explicitly bind with `npm run dev:renderer -- --host 0.0.0.0` on a trusted network. Use the development host's address on the client; the client's `127.0.0.1` points at the client unless tunneled. Do not expose a Vite development server to the public internet.

## Desktop development

After installing dependencies:

```sh
node scripts/install-platform-deps.cjs
npm run prepare:platform
npm run native:electron
npm run dev
```

Platform preparation compiles native helpers and obtains the runtime binaries and support models needed for meetings and search. It may take several minutes and consume substantial disk space. It does not download the user-selected dictation or cleanup models.

Upstream sherpa-onnx WebSocket servers listen on every IPv4 interface, so platform preparation rebuilds the two Parakeet servers from the pinned source with `resources/patches/sherpa-onnx-loopback.patch` and `sherpa-onnx-unix-socket.patch` (`npm run build:sherpa-websocket`, which needs CMake and Make). A third patch, `sherpa-onnx-cohere-nano.patch`, adds Cohere Transcribe 2 Nano decoding and automatic language selection while preserving the original Transcribe decoder. The second patch adds `--unix-socket=PATH`, for running a server where IP networking is denied. Loqui refuses to start a Parakeet server that is not this loopback-only build. After running `npm run download:sherpa-onnx` on its own, run `npm run build:sherpa-websocket` again. `LOQUI_SHERPA_LOOPBACK_TEST=1 node --test test/native/sherpaLoopback.test.js` starts both servers with small pinned models and checks that the only listener is `127.0.0.1`, or, with `--unix-socket`, the socket alone. Every bundled native binary and library must find its libraries inside the app: `afterPack` refuses any RPATH/RUNPATH/LC_RPATH entry or dylib path that is absolute (macOS `/usr/lib` and `/System/Library` excepted) or climbs out of the bundle, and `download:sherpa-onnx` drops upstream's escaping entry from the Linux binaries. Release builds (`LOQUI_RELEASE_BUILD=1`) also fail if a Linux sherpa-onnx executable needs a newer `GLIBC_`/`GLIBCXX_` symbol version than the bundled whisper-server and llama-server already do.

On macOS, platform preparation builds whisper-server from the pinned OpenWhispr whisper.cpp source with `resources/patches/whisper-server-unix-socket.patch` (`npm run build:whisper-server`, which needs CMake and Xcode's command line tools), instead of downloading OpenWhispr's build, which can only listen on TCP. With the patch, a `--host` ending in `.sock` is a Unix socket path. The build cache is `.cache/whisper-server`. `LOQUI_WHISPER_SOCKET_TEST=1 node --test test/native/whisperServerSocket.test.js` starts it on a socket with whisper.cpp's own small test model and checks that it holds no TCP listener. Linux still downloads OpenWhispr's build.

On macOS, platform preparation also builds Qdrant from the pinned source with `resources/patches/qdrant-unix-socket.patch` (`npm run build:qdrant`, which needs `rustup`), instead of downloading the upstream build, which can only listen on TCP. The script installs the Rust version Qdrant declares and the protoc version its CI uses under `.cache/qdrant`, so nothing global changes. A first build takes about ten minutes on an M-series Mac. The result, in `.cache/qdrant/darwin-arm64/out`, is reused until the source pin, the patch or the script changes; the source and target trees are removed after each build. With the patch, `service.unix_socket_path` makes the REST API listen on that socket and open no TCP port. `LOQUI_QDRANT_SOCKET_TEST=1 node --test test/native/qdrantSocket.test.js` starts it on a socket with gRPC off, checks that it holds no TCP listener, and stores and queries vectors through the socket. Linux still downloads the upstream build.

The Linux text monitor is compiled from the checked-in C source. CI and release builds fail if the source, headers, compiler, or output are missing. Development without native AT-SPI2 headers can use the existing Python fallback when Python AT-SPI bindings are installed; no upstream application helper is downloaded.

`npm ci --ignore-scripts` intentionally separates dependency installation from Electron installation, native compilation, renderer compilation, and packaging. Follow the explicit steps above instead of relying on npm lifecycle scripts.

Development profiles and model caches are isolated from packaged Loqui. Use `LOQUI_PROFILE_DIR` and `LOQUI_CACHE_ROOT` only when deliberately choosing test directories; the cache override selects a location without migrating existing data. See [privacy](PRIVACY.md).

## Checks

After `npm ci --ignore-scripts`, install the pinned Electron binary before running tests. Some Node tests import desktop helpers that resolve the Electron package; its installer generates the executable path those imports require. This step downloads only Electron, using the checksums shipped with the pinned package, and does not download application models.

Quality CI also installs FFmpeg and Xvfb with X11/XTest/Xext development headers so media-conversion and isolated native-input tests execute. To run those checks on Ubuntu locally, install `ffmpeg xvfb libx11-dev libxtst-dev libxext-dev`. The native-input fixture starts its own virtual display and never injects input into your desktop.

SQLite bindings are specific to their runtime. Run the Node rebuild before Node tests, and rebuild for Electron again before desktop launch or packaging:

```sh
node node_modules/electron/install.js
npm run native:node
npm test
npm run lint
npm run typecheck
npm run i18n:check
npm run publication:check
npm run build:renderer
npm run native:electron
```

`npm run i18n:check` always fails on English errors and on mismatched placeholders or plural forms in any translated key. A key missing from another locale only warns, because i18next falls back to English; tagging a release and the release workflow both run `npm run i18n:check -- --strict` (the release also runs `npm test` with `I18N_STRICT=1`), which fails until every locale is complete.

Use the repository's Prettier configuration for changed files. `npm run format:check` checks formatting as well as lint. Add focused tests for changed behavior; browser simulations do not validate microphones, global shortcuts, automatic paste, or meeting capture.

Maintainers can run the **Quality** workflow manually to check the full source and both platform packages, including after repository import. Pull requests skip compilation for documentation-only changes, and run the Linux and macOS platform builds only when they touch packaging inputs (`native/`, `resources/`, `scripts/`, `test/native/`, `src/assets/`, `src/config/`, the runtime helpers those scripts load, `package*.json`, `electron-builder.*`, `runtime-assets.json`, `.node-version`, `platform.yml`, or `quality.yml`). Pushes to `main` that change code, and manual runs, always run the complete checks. Superseded pull-request runs are canceled, while an in-progress `main` validation is allowed to finish.

### Optional local inference checks

Run `LOQUI_CATALOG_FIXTURES=/absolute/path node --test test/native/localCatalog.test.js` after platform preparation. The test uses an explicit fixture directory, opens local servers and makes no downloads. Supply the following files and directories from the revisions in `src/models/modelRegistryData.json` under their original names.

- The Qwen3.5 2B, Muesli v12, LFM2.5 2.6B and Gemma 4 12B IT QAT GGUF files
- The Whisper large-v3 Turbo Q5_0 binary
- The extracted sherpa-onnx directories for Parakeet Ultra, Qwen3-ASR 0.6B, Cohere Transcribe 2 Nano and Cohere Transcribe March 2026, including the latter's `test_wavs/en.wav`

Use `--test-name-pattern` to select a subset. Each speech test needs the same reference WAV. The checks cover startup, warm calls, names, numbers, negation, quoted commands and a short meeting summary. They report self-correction separately because some models preserve spoken revisions. The timings describe the current computer and workload. The single English clip cannot establish multilingual accuracy.

## Development packages

After platform preparation, the Electron native rebuild, and the renderer build:

```sh
npm run pack
node scripts/package-smoke.cjs
```

Then run the command for the current platform:

```sh
# Linux x86_64: AppImage and tar.gz
npm run build:linux

# Apple Silicon macOS: DMG and ZIP
npm run build:mac
```

Outputs are written to `dist/`. Development macOS packages use ad-hoc signing; they do not satisfy Developer ID, notarization, or Gatekeeper acceptance. `afterPack` signs the engine sandbox's code itself (the engines, their dylibs, `macos-engine-launcher` and `macos-sandbox-check`, listed in `scripts/lib/mac-engine-code.cjs`) with the hardened runtime and its own entitlements: `resources/mac/entitlements.engine.plist` (only `disable-library-validation`) for llama-server and the sherpa-onnx servers, none for the rest. It adds those files to `mac.signIgnore`, so electron-builder does not sign them again with the app's entitlements. On macOS, `package-smoke.cjs` checks each one's entitlements and runs every engine, both sherpa-onnx servers included, through the sandbox handshake. Public releases must use the protected [release workflow](RELEASING.md).

Do not commit generated packages, native build outputs, downloaded models, test profiles, recordings, or credentials. Regenerate distributable artwork from the committed source PNGs with `npm run assets:generate`, then verify it with `npm run assets:check`; retain its license and provenance information.
