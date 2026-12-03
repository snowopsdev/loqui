// electron-builder afterPack hook
//
// Runs after electron-builder assembles the output directory but before the
// final installer (DMG/NSIS/AppImage) is created. Operates only on the output
// directory — never touches source node_modules/.
//
// 1. Strips non-target platform/arch binaries from onnxruntime-node
//    (saves 150–180 MB per build).
// 2. Wraps the Linux binary in a shell script that forces XWayland, reads
//    user flags from ~/.config/loqui-snowopsdev-flags.conf, and falls back to
//    --no-sandbox where the Chromium sandbox cannot work (AppImage/tar.gz
//    on distros that restrict unprivileged user namespaces).
// 3. Fails the build if required binaries (ffmpeg-static, onnx worker script)
//    are missing from app.asar.unpacked/, or if the Parakeet servers are not
//    the loopback-only build.
// 4. Fails the build if any native image under resources/ can load a library
//    from outside the app (RPATH/RUNPATH/LC_RPATH or a dylib path), or if a
//    Linux sherpa-onnx executable needs a newer glibc than whisper and llama.
// 5. On macOS, moves each Metal engine into its own app bundle so it gets a
//    shader cache of its own (src/helpers/macEngineBundles.js).
// 6. On macOS, signs the engine sandbox's code ad hoc with its own
//    entitlements (scripts/lib/mac-engine-code.cjs) and keeps electron-builder
//    from signing it again with the app's.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { Arch } = require("app-builder-lib");
const { buildLinuxWrapperScript } = require("./lib/linux-launcher");
const {
  isLoopbackSherpaBinary,
  isUnixSocketSherpaBinary,
} = require("../src/helpers/sherpaLoopback");
const { isUnixSocketWhisperBinary } = require("../src/helpers/whisperCppRelease");
const { isUnixSocketQdrantBinary } = require("../src/helpers/qdrantRelease");
const { readNativeImage } = require("./lib/native-image");
const { enforceGlibcFloor, findBundleSearchPathEscapes } = require("./lib/bundle-native-checks");
const { buildMacEngineBundle } = require("./lib/mac-engine-bundles");
const {
  macEngineCode,
  macEngineSignIgnore,
  signMacEngineCodeAdHoc,
} = require("./lib/mac-engine-code.cjs");
const { MAC_ENGINE_BUNDLES } = require("../src/helpers/macEngineBundles");

// ---------------------------------------------------------------------------
// macOS resource binary signing
// ---------------------------------------------------------------------------

function resolveAppPath(context) {
  if (context.electronPlatformName !== "darwin") {
    return context.appOutDir;
  }

  if (context.appOutDir.endsWith(".app")) {
    return context.appOutDir;
  }

  return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
}

function resolveResourcesDir(context) {
  return context.electronPlatformName === "darwin"
    ? path.join(resolveAppPath(context), "Contents", "Resources")
    : path.join(context.appOutDir, "resources");
}

function collectFiles(rootDir, skipDirs = new Set()) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }

  const files = [];
  const queue = [rootDir];

  while (queue.length > 0) {
    const currentDir = queue.pop();
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (skipDirs.has(fullPath)) continue;
        queue.push(fullPath);
        continue;
      }

      if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }

  return files;
}

function collectFrameworks(rootDir) {
  if (!fs.existsSync(rootDir)) return [];

  const out = [];
  const queue = [rootDir];

  while (queue.length > 0) {
    const currentDir = queue.pop();
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.name.endsWith(".framework") || entry.name.endsWith(".app")) {
        out.push(fullPath);
        // Don't descend into a bundle — it is signed as a unit.
        continue;
      }
      queue.push(fullPath);
    }
  }

  return out;
}

function isMachOBinary(filePath) {
  try {
    const description = execFileSync("file", ["-b", filePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });

    return description.includes("Mach-O");
  } catch {
    return false;
  }
}

// electron-builder signs every nested file with entitlementsInherit. The
// engine sandbox's code is already signed with its own entitlements
// (signMacEngineCode), so it stays out of `binaries` and goes into signIgnore,
// which electron-builder tests against each absolute path it would sign.
function registerMacResourceBinariesForSigning(context, engineCode = []) {
  if (context.electronPlatformName !== "darwin") {
    return;
  }

  const signIgnore = macEngineSignIgnore(engineCode);
  const patterns = signIgnore.map((pattern) => new RegExp(pattern));
  const signedByElectronBuilder = (file) => !patterns.some((pattern) => pattern.test(file));
  const resourcesDir = resolveResourcesDir(context);
  const frameworks = collectFrameworks(resourcesDir);
  const skipDirs = new Set(frameworks);
  const machOFiles = collectFiles(resourcesDir, skipDirs)
    .filter(signedByElectronBuilder)
    .filter(isMachOBinary);
  const bundles = frameworks.filter(signedByElectronBuilder);
  const toRegister = [...bundles, ...machOFiles];
  const macConfig = context.packager.platformSpecificBuildOptions;

  if (signIgnore.length > 0) {
    const existing = macConfig.signIgnore == null ? [] : [macConfig.signIgnore].flat();
    macConfig.signIgnore = [...existing, ...signIgnore];
  }

  if (toRegister.length === 0) {
    return;
  }

  const existingBinaries = Array.isArray(macConfig.binaries) ? macConfig.binaries : [];

  macConfig.binaries = [...new Set([...existingBinaries, ...toRegister])];

  console.log(
    `  afterPack: registered ${bundles.length} bundle(s) and ${machOFiles.length} loose Mach-O file(s) under Contents/Resources for signing`
  );
}

// ---------------------------------------------------------------------------
// onnxruntime-node binary stripping
// ---------------------------------------------------------------------------

function stripOnnxruntimeBinaries(context) {
  const platform = context.electronPlatformName; // darwin | linux
  const archName = Arch[context.arch]; // x64 (linux) | arm64 (darwin)

  // Resolve the resources directory inside the packed output
  const resourcesDir = resolveResourcesDir(context);

  const onnxBinDir = path.join(
    resourcesDir,
    "app.asar.unpacked",
    "node_modules",
    "onnxruntime-node",
    "bin",
    "napi-v6"
  );

  if (!fs.existsSync(onnxBinDir)) return;

  const keepArchs = [archName];

  const platformDirs = fs.readdirSync(onnxBinDir);
  let totalRemoved = 0;

  for (const dir of platformDirs) {
    const fullPath = path.join(onnxBinDir, dir);
    if (!fs.statSync(fullPath).isDirectory()) continue;

    if (dir !== platform) {
      // Wrong platform — remove entirely
      fs.rmSync(fullPath, { recursive: true, force: true });
      totalRemoved++;
      continue;
    }

    // Right platform — strip non-target architectures
    const archDirs = fs.readdirSync(fullPath);
    for (const arch of archDirs) {
      const archPath = path.join(fullPath, arch);
      if (!fs.statSync(archPath).isDirectory()) continue;
      if (!keepArchs.includes(arch)) {
        fs.rmSync(archPath, { recursive: true, force: true });
        totalRemoved++;
      }
    }
  }

  if (totalRemoved > 0) {
    console.log(
      `  afterPack: stripped ${totalRemoved} non-target onnxruntime-node directories (keeping ${platform}/${keepArchs.join(",")})`
    );
  }
}

// ---------------------------------------------------------------------------
// Linux XWayland wrapper
// ---------------------------------------------------------------------------

function wrapLinuxBinary(context) {
  if (context.electronPlatformName !== "linux") return;

  const appDir = context.appOutDir;
  const binaryName = context.packager.executableName;
  const binaryPath = path.join(appDir, binaryName);
  const realBinaryPath = path.join(appDir, binaryName + "-app");

  fs.renameSync(binaryPath, realBinaryPath);

  fs.writeFileSync(binaryPath, buildLinuxWrapperScript(binaryName), { mode: 0o755 });
}

function verifyMeetingAecHelper(context) {
  const platform = context.electronPlatformName;
  const archName = Arch[context.arch];

  if (!["darwin", "linux"].includes(platform)) {
    return;
  }

  const binaryName = `meeting-aec-helper-${platform}-${archName}`;
  const resourcesDir = resolveResourcesDir(context);
  const binaryPath = path.join(resourcesDir, "bin", binaryName);

  if (!fs.existsSync(binaryPath)) {
    console.warn(`  afterPack: missing optional meeting AEC helper (${binaryName})`);
    return;
  }

  fs.chmodSync(binaryPath, 0o755);
}

// The ONNX Runtime file names a sherpa-onnx image loads: ELF NEEDED names, or
// Mach-O @rpath/ install names, which resolve beside it through @loader_path.
function onnxRuntimeDependencies(image) {
  const names =
    image.format === "elf"
      ? image.needed
      : image.slices.flatMap((slice) =>
          slice.dylibs
            .map((dylib) => dylib.name)
            .filter((name) => name.startsWith("@rpath/"))
            .map((name) => name.slice("@rpath/".length))
        );
  return [...new Set(names.filter((name) => name.startsWith("libonnxruntime")))];
}

// Upstream sherpa-onnx WebSocket servers listen on every IPv4 interface. The
// app refuses to start them, so shipping one would silently break Parakeet.
// Each server must also find the ONNX Runtime it loads, under that name.
function verifyLoopbackSherpaServers(binDir, platformArch) {
  for (const prefix of ["sherpa-onnx-ws", "sherpa-onnx-online-ws"]) {
    const binaryPath = path.join(binDir, `${prefix}-${platformArch}`);
    if (!fs.existsSync(binaryPath)) {
      throw new Error(`afterPack: missing ${binaryPath} — the Parakeet server did not ship`);
    }
    if (!isLoopbackSherpaBinary(binaryPath)) {
      throw new Error(
        `afterPack: ${binaryPath} is the upstream wildcard-listening build; run scripts/build-sherpa-websocket.js after the sherpa-onnx download`
      );
    }
    if (!isUnixSocketSherpaBinary(binaryPath)) {
      throw new Error(
        `afterPack: ${binaryPath} has no --unix-socket; rebuild it with scripts/build-sherpa-websocket.js`
      );
    }
    const image = readNativeImage(fs.readFileSync(binaryPath));
    const runtimes = image ? onnxRuntimeDependencies(image) : [];
    if (runtimes.length === 0) {
      throw new Error(`afterPack: ${binaryPath} does not load an ONNX Runtime library`);
    }
    for (const name of runtimes) {
      if (!fs.existsSync(path.join(binDir, name))) {
        throw new Error(`afterPack: ${binaryPath} loads ${name}, which did not ship beside it`);
      }
    }
  }
}

// A search path outside the app lets whoever can write there supply a library
// (upstream sherpa-onnx's $ORIGIN/../../../sherpa_onnx/lib is /tmp in an
// AppImage). `scanDirs` are relative to `bundleRoot`.
function verifyBundledSearchPaths(bundleRoot, scanDirs, options) {
  const findings = findBundleSearchPathEscapes(bundleRoot, scanDirs, options);
  if (findings.length > 0) {
    throw new Error(
      `afterPack: native images can load libraries from outside the app:\n${findings
        .map(({ file, problems }) => `  ${file}: ${problems.join("; ")}`)
        .join("\n")}`
    );
  }
}

const LINUX_SHERPA_EXECUTABLES = [
  "sherpa-onnx-ws-linux-x64",
  "sherpa-onnx-online-ws-linux-x64",
  "sherpa-onnx-diarize-linux-x64",
];

function verifyNativeImages(context) {
  const platform = context.electronPlatformName;
  if (platform === "linux") {
    const resourcesDir = resolveResourcesDir(context);
    verifyBundledSearchPaths(context.appOutDir, [path.relative(context.appOutDir, resourcesDir)]);
    const binDir = path.join(resourcesDir, "bin");
    enforceGlibcFloor(
      binDir,
      LINUX_SHERPA_EXECUTABLES.filter((name) => fs.existsSync(path.join(binDir, name))),
      { strict: process.env.LOQUI_RELEASE_BUILD === "1", label: "  afterPack" }
    );
  } else if (platform === "darwin") {
    const appPath = resolveAppPath(context);
    verifyBundledSearchPaths(appPath, [path.relative(appPath, resolveResourcesDir(context))], {
      appExecutableDir: "Contents/MacOS",
    });
  }
}

function verifyUnpackedBinaries(context) {
  const unpackedDir = path.join(resolveResourcesDir(context), "app.asar.unpacked");
  const unpackedModulesDir = path.join(unpackedDir, "node_modules");

  const ffmpegPath = path.join(unpackedModulesDir, "ffmpeg-static", "ffmpeg");
  if (!fs.existsSync(ffmpegPath)) {
    throw new Error(
      `afterPack: missing ${ffmpegPath} — ffmpeg-static was not unpacked from app.asar (asarUnpack/packaging failure); the packed app cannot spawn FFmpeg`
    );
  }

  const onnxWorkerPath = path.join(unpackedDir, "src", "workers", "onnxWorker.js");
  if (!fs.existsSync(onnxWorkerPath)) {
    throw new Error(
      `afterPack: missing ${onnxWorkerPath} — src/workers was not unpacked from app.asar (asarUnpack/packaging failure); the ONNX utility process would crash-loop in the packed app`
    );
  }

  verifyLoopbackSherpaServers(
    path.join(resolveResourcesDir(context), "bin"),
    `${context.electronPlatformName}-${Arch[context.arch]}`
  );

  console.log("  afterPack: verified unpacked bundled binaries");
}

// ---------------------------------------------------------------------------
// macOS Metal engine bundles
// ---------------------------------------------------------------------------

// macOS ships whisper-server built from source with the Unix socket patch,
// not OpenWhispr's release build.
function verifyMacWhisperServer(binDir, platformArch) {
  const binaryPath = path.join(binDir, `whisper-server-${platformArch}`);
  if (!isUnixSocketWhisperBinary(binaryPath)) {
    throw new Error(
      `afterPack: ${binaryPath} is missing or not the Unix socket build; run scripts/build-whisper-server.js`
    );
  }
}

function verifyMacQdrant(binDir, platformArch) {
  const binaryPath = path.join(binDir, `qdrant-${platformArch}`);
  if (!isUnixSocketQdrantBinary(binaryPath)) {
    throw new Error(
      `afterPack: ${binaryPath} is missing or not the Unix socket build; run scripts/build-qdrant.js`
    );
  }
}

function bundleMacMetalEngines(context) {
  if (context.electronPlatformName !== "darwin") return;
  const binDir = path.join(resolveResourcesDir(context), "bin");
  const platformArch = `darwin-${Arch[context.arch]}`;
  verifyMacWhisperServer(binDir, platformArch);
  verifyMacQdrant(binDir, platformArch);
  for (const engine of Object.keys(MAC_ENGINE_BUNDLES)) {
    const built = buildMacEngineBundle(binDir, {
      engine,
      executable: `${engine}-${platformArch}`,
      appId: context.packager.appInfo.id,
    });
    console.log(
      `  afterPack: bundled ${engine} as ${built.bundleId} with ${built.libraries.length} librar${
        built.libraries.length === 1 ? "y" : "ies"
      }`
    );
  }
}

// Signs the engine sandbox's code ad hoc, inside out, with the hardened runtime
// and its own entitlements. Returns the entries, which electron-builder must
// leave alone.
function signMacEngineCode(context) {
  if (context.electronPlatformName !== "darwin") return [];
  const entries = macEngineCode(path.resolve(resolveAppPath(context)), {
    platformArch: `darwin-${Arch[context.arch]}`,
  });
  signMacEngineCodeAdHoc(entries);
  console.log(`  afterPack: signed ${entries.length} file(s) of the engine sandbox`);
  return entries;
}

// ---------------------------------------------------------------------------
// Main hook
// ---------------------------------------------------------------------------

exports.default = async function (context) {
  stripOnnxruntimeBinaries(context);
  wrapLinuxBinary(context);
  verifyMeetingAecHelper(context);
  verifyUnpackedBinaries(context);
  bundleMacMetalEngines(context);
  verifyNativeImages(context);
  registerMacResourceBinariesForSigning(context, signMacEngineCode(context));
};

exports.registerMacResourceBinariesForSigning = registerMacResourceBinariesForSigning;
exports.verifyBundledSearchPaths = verifyBundledSearchPaths;
exports.verifyLoopbackSherpaServers = verifyLoopbackSherpaServers;
exports.verifyMacWhisperServer = verifyMacWhisperServer;
exports.verifyMacQdrant = verifyMacQdrant;
