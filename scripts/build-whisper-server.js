#!/usr/bin/env node
// Builds whisper-server for macOS from the pinned OpenWhispr whisper.cpp
// source with resources/patches/whisper-server-unix-socket.patch, in place of
// OpenWhispr's release build, which can only listen on TCP. The patch lets a
// --host ending in ".sock" name a Unix socket, so the server can run where IP
// networking is denied. Without it the server listens on TCP as before.
//
// The configure arguments are OpenWhispr's own darwin-arm64 release flags
// (.github/workflows/build-binaries.yml at the pinned tag), plus:
//   - GGML_NATIVE=OFF: their runner was an M1, so "native" meant the M1. Ours
//     may be newer, and a native build could use instructions an M1 lacks.
//   - GGML_OPENMP=OFF: Apple's clang has no OpenMP, so their build had none;
//     a Homebrew libomp on the build machine must not be linked by path.
//   - the app's minimum macOS, and source paths kept out of the binary.
// Linux keeps OpenWhispr's build (scripts/download-whisper-cpp.js).
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { downloadFile } = require("./lib/download-utils");
const { readNativeImage } = require("./lib/native-image");
const { WHISPER_CPP_TAG, isUnixSocketWhisperBinary } = require("../src/helpers/whisperCppRelease");

const ROOT = path.join(__dirname, "..");
// The commit each pinned OpenWhispr tag names; the archive is pinned in runtime-assets.json.
const SOURCE_COMMITS = { "0.0.10": "6ac14546046ffb17d144a08bcad65337e535cf5f" };
const SOURCE_COMMIT = SOURCE_COMMITS[WHISPER_CPP_TAG];
const SOURCE_URL = `https://github.com/OpenWhispr/whisper.cpp/archive/${SOURCE_COMMIT}.tar.gz`;
const PATCH_PATH = path.join(ROOT, "resources", "patches", "whisper-server-unix-socket.patch");
const BIN_DIR = path.join(ROOT, "resources", "bin");
const CACHE_DIR = path.join(ROOT, ".cache", "whisper-server");
const PLATFORM_ARCH = "darwin-arm64";
const OUTPUT_NAME = `whisper-server-${PLATFORM_ARCH}`;
// electron-builder.json mac.minimumSystemVersion.
const MINIMUM_MACOS = "14.2";

function cmakeConfigureArgs(sourceDir, buildDir) {
  const prefixMaps = `-ffile-prefix-map=${sourceDir}=whisper.cpp -ffile-prefix-map=${buildDir}=build`;
  return [
    "-S",
    sourceDir,
    "-B",
    buildDir,
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MINIMUM_MACOS}`,
    "-DGGML_BLAS=OFF",
    "-DWHISPER_METAL=ON",
    "-DGGML_METAL=ON",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DGGML_NATIVE=OFF",
    "-DGGML_OPENMP=OFF",
    `-DCMAKE_C_FLAGS=${prefixMaps}`,
    `-DCMAKE_CXX_FLAGS=${prefixMaps}`,
  ];
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function computeBuildStamp({ configureArgs, patch, builder, sourceAsset }) {
  return sha256(
    JSON.stringify({
      tag: WHISPER_CPP_TAG,
      sourceAsset,
      configureArgs,
      patch: sha256(patch),
      builder: sha256(builder),
    })
  );
}

// The server must be a single arm64 executable that loads only the OS's own
// libraries and frameworks: nothing beside it, nothing from the build machine.
function verifyImage(buffer) {
  const image = readNativeImage(buffer);
  if (image?.format !== "macho") throw new Error("is not a Mach-O image");
  if (image.slices.length !== 1 || image.slices[0].arch !== "arm64") {
    throw new Error(`has architectures ${image.slices.map((slice) => slice.arch).join(", ")}`);
  }
  const [slice] = image.slices;
  for (const { name } of slice.dylibs) {
    if (!name.startsWith("/usr/lib/") && !name.startsWith("/System/Library/")) {
      throw new Error(`loads ${name}, which is not part of macOS`);
    }
  }
  if (slice.rpath.length > 0) throw new Error(`has search paths ${slice.rpath.join(":")}`);
}

function run(command, args, options = {}) {
  console.log(`  $ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit", ...options });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

async function prepareSource(workDir, sourceDir) {
  const archive = path.join(workDir, "source.tar.gz");
  // Verified against runtime-assets.json, paths included, before extraction.
  await downloadFile(SOURCE_URL, archive);
  fs.mkdirSync(sourceDir, { recursive: true });
  run("tar", ["-xzf", archive, "-C", sourceDir, "--strip-components=1"]);
  fs.rmSync(archive, { force: true });
  // Its own repository, so git apply resolves the patch here and not against Loqui's checkout.
  run("git", ["init", "-q"], { cwd: sourceDir });
  run("git", ["apply", "--check", PATCH_PATH], { cwd: sourceDir });
  run("git", ["apply", PATCH_PATH], { cwd: sourceDir });
}

async function buildWhisperServer({
  platformArch = `${process.platform}-${process.arch}`,
  binDir = BIN_DIR,
  cacheDir = CACHE_DIR,
  jobs = Number(process.env.LOQUI_WHISPER_BUILD_JOBS) || os.availableParallelism(),
} = {}) {
  if (platformArch !== PLATFORM_ARCH) {
    throw new Error(`whisper-server is built from source for ${PLATFORM_ARCH} only`);
  }
  if (!SOURCE_COMMIT) {
    throw new Error(`No pinned source commit for OpenWhispr whisper.cpp ${WHISPER_CPP_TAG}`);
  }
  const workDir = path.join(cacheDir, platformArch);
  const sourceDir = path.join(workDir, "src");
  const buildDir = path.join(workDir, "build");
  const stampPath = path.join(workDir, "stamp.json");
  const builtPath = path.join(buildDir, "bin", "whisper-server");
  const configureArgs = cmakeConfigureArgs(sourceDir, buildDir);
  const sourceAsset = require("../runtime-assets.json").assets.find(
    (asset) => asset.url === SOURCE_URL
  );
  if (!sourceAsset) throw new Error(`runtime-assets.json does not pin ${SOURCE_URL}`);
  const stamp = computeBuildStamp({
    configureArgs,
    patch: fs.readFileSync(PATCH_PATH),
    builder: fs.readFileSync(__filename),
    sourceAsset,
  });

  console.log(
    `\nBuilding whisper-server ${WHISPER_CPP_TAG} with Unix socket support (${platformArch})...\n`
  );
  if (readJson(stampPath)?.stamp === stamp && fs.existsSync(builtPath)) {
    console.log("  Reusing the cached build");
  } else {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });
    await prepareSource(workDir, sourceDir);
    run("cmake", configureArgs);
    run("cmake", ["--build", buildDir, "--target", "whisper-server", "--parallel", String(jobs)]);
    fs.writeFileSync(stampPath, JSON.stringify({ stamp }));
  }

  if (!isUnixSocketWhisperBinary(builtPath)) {
    throw new Error("whisper-server lacks the Unix socket patch");
  }
  try {
    verifyImage(fs.readFileSync(builtPath));
  } catch (error) {
    throw new Error(`whisper-server ${error.message}`, { cause: error });
  }

  const outputPath = path.join(binDir, OUTPUT_NAME);
  fs.mkdirSync(binDir, { recursive: true });
  fs.rmSync(outputPath, { force: true });
  fs.copyFileSync(builtPath, outputPath);
  fs.chmodSync(outputPath, 0o755);
  execFileSync("codesign", ["--force", "--sign", "-", outputPath], { stdio: "ignore" });
  const help = spawnSync(outputPath, ["--help"], { encoding: "utf8", timeout: 30000 });
  if (help.status !== 0 || !help.stderr.includes("--host")) {
    throw new Error(`${OUTPUT_NAME} --help failed (${help.status}): ${help.stderr.slice(-400)}`);
  }
  // As download-whisper-cpp.js writes it, so the install reads the same either way.
  fs.writeFileSync(
    path.join(binDir, `.whisper-cpp-${platformArch}.json`),
    JSON.stringify({ version: WHISPER_CPP_TAG, libraries: [], source: SOURCE_COMMIT })
  );
  console.log(`  ${platformArch}: Installed ${OUTPUT_NAME}, built from ${SOURCE_COMMIT}`);
}

module.exports = {
  PATCH_PATH,
  SOURCE_COMMITS,
  SOURCE_URL,
  buildWhisperServer,
  cmakeConfigureArgs,
  computeBuildStamp,
  verifyImage,
};

if (require.main === module) {
  buildWhisperServer().catch((error) => {
    console.error(`whisper-server build failed: ${error.message}`);
    process.exitCode = 1;
  });
}
