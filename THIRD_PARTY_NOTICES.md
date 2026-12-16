# Third-party notices

Loqui derives from OpenWhispr, copyright 2024 OpenWhispr Team, MIT licensed. LICENSE retains the full notice. Loqui changes are copyright 2026 Loqui contributors, MIT licensed.

Loqui's current artwork was supplied by the maintainer as `Loqui-Asset-Pack.zip` on 2026-09-24 and is distributed under the project's MIT terms. The pack contains PNGs, with no editable vector masters or separate creator/license metadata. Unchanged originals and archive/file SHA-256 records are retained in `src/assets/brand/source/`; distributable assets derive from those originals. See [artwork provenance and generation instructions](src/assets/README.md). No external creator attribution or vector origin is asserted.

UI icons: Lucide, ISC, https://github.com/lucide-icons/lucide/blob/main/LICENSE. Inter, Caveat, and Noto Sans: SIL Open Font License 1.1. Fontsource distributions and font source projects retain their notices; these interface-font notices do not identify the font used in the supplied raster wordmark. Nucleo icons and paid Yowza assets must not appear in publication history or release artifacts.

Electron includes Chromium and other components under their own licenses; retain its shipped notices. better-sqlite3 is MIT; SQLite is public domain. The release CycloneDX SBOM records resolved npm dependencies. Each package's license is authoritative.

Exact runtime sources, versions, hashes, and license identifiers are in runtime-assets.json. The sherpa-onnx online and offline WebSocket servers are built from the pinned sherpa-onnx source with Loqui's modifications in resources/patches/sherpa-onnx-loopback.patch, which makes them listen on 127.0.0.1 only and drops their upstream library search path outside the install directory (`../../../sherpa_onnx/lib`), and resources/patches/sherpa-onnx-unix-socket.patch, which adds a `--unix-socket` option to listen on a Unix domain socket instead. On macOS, whisper-server is built from the pinned OpenWhispr whisper.cpp source with resources/patches/whisper-server-unix-socket.patch, which lets a `--host` ending in `.sock` name a Unix domain socket to listen on. On macOS, Qdrant is built from the pinned Qdrant source with resources/patches/qdrant-unix-socket.patch, which adds a `service.unix_socket_path` setting to serve the REST API on a Unix domain socket instead of TCP. On Linux, Loqui removes that same search-path entry from the bundled sherpa-onnx diarization binary. whisper.cpp/llama.cpp/ONNX Runtime use MIT; sherpa-onnx/Qdrant/CAMPPlus/MiniLM use Apache-2.0; WebRTC audio processing uses BSD-3-Clause with upstream third-party notices, and Abseil uses Apache-2.0. Retain model-specific notices for Silero and pyannote segmentation.

yt-dlp source uses Unlicense; executable dependencies have additional licenses. FFmpeg platform builds have GPL/LGPL obligations: retain ffmpeg-static's platform LICENSE and README. Sources/build information: https://github.com/eugeneware/ffmpeg-static and https://ffmpeg.org/legal.html. MediaRemote adapter's license remains in resources/mediaremote-adapter/LICENSE.

Downloaded speech/text model licenses are independent of Loqui's MIT license. Their source model cards apply. Codex is an external user-installed CLI, not bundled. Provider logos identify interoperability, not endorsement.

### Optional local models

Loqui downloads weights only when requested. The model registry identifies the upstream repositories and file hashes.

- [Muesli HQ, Muesli v12](https://huggingface.co/Muesli-HQ/qwen35-2b-muesli-cleanup-v12-gguf/tree/e35af097be4f17d3673515fb321ce19aa300faf6) is based on Qwen3.5 2B. The bundled prompt preset comes from its model card under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0).
- [Liquid AI, LFM2.5 2.6B](https://huggingface.co/LiquidAI/LFM2.5-2.6B-GGUF/blob/e7caca5d835a3901a8e0d63e94009429bafafdfc/LICENSE) is subject to the LFM Open License v1.0. See its terms for commercial use.
- [Google, Gemma 4 12B IT QAT](https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/tree/29d097773436b69ff9feafd636ab4cf873786537), [Qwen3-ASR](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) and [Cohere Labs, Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) use Apache 2.0. The Qwen3-ASR ONNX conversion is by [Wasser1462](https://github.com/Wasser1462/Qwen3-ASR-onnx).
- [Moondream, Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) adapts NVIDIA Parakeet TDT 0.6B v3 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The sherpa-onnx project exported and quantized the ONNX files. Loqui does not modify those weights.
- [Whisper large-v3 Turbo](https://huggingface.co/openai/whisper-large-v3-turbo) is provided in Q5_0 format by [whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp).

The patch in resources/patches/sherpa-onnx-cohere-nano.patch adapts the [sherpa-onnx Cohere Transcribe 2 implementation](https://github.com/k2-fsa/sherpa-onnx/pull/4481) under Apache 2.0 to the pinned source. Loqui uses verbatim decoding and adds automatic language selection for the v2 checkpoint.
