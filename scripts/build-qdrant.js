#!/usr/bin/env node
// Builds Qdrant for macOS from the pinned source with
// resources/patches/qdrant-unix-socket.patch, in place of the upstream release
// build, which can only listen on TCP. The patch adds service.unix_socket_path:
// when it is set, the REST API listens on that Unix socket and opens no TCP
// port, so Qdrant can run where IP networking is denied. Without it Qdrant
// listens on TCP as before.
//
// The build is upstream's own macOS release build (.github/workflows/
// release-artifacts.yml at the pinned tag: `cargo build --release --target
// aarch64-apple-darwin` with the default features and Cargo.toml's release
// profile), plus:
//   - Cargo.lock enforced (--locked), with the Rust version Qdrant declares and
//     the protoc version its CI uses, both installed under the build cache so
//     nothing global changes;
//   - build-machine paths kept out of the binary.
// It keeps Rust's default minimum macOS (11.0), as upstream's build does: that
// is below the app's own minimum, and setting MACOSX_DEPLOYMENT_TARGET for the
// build breaks the compilation of Qdrant's procedural macros.
// Linux keeps the upstream build (scripts/download-qdrant.js).
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { downloadFile } = require("./lib/download-utils");
const { verifyStandaloneMacImage } = require("./lib/native-image");
const { isUnixSocketQdrantBinary } = require("../src/helpers/qdrantRelease");

const ROOT = path.join(__dirname, "..");
const MANIFEST = require("../runtime-assets.json");
// Linux downloads this same release; both platforms stay on one version.
const QDRANT_TAG = MANIFEST.releases["qdrant/qdrant"].tag;
// The commit each pinned tag names; the archive is pinned in runtime-assets.json.
const SOURCE_COMMITS = { "v1.19.1": "6ab21cac18ebb6f4ae29102c7f8f5cc11affd5de" };
const SOURCE_COMMIT = SOURCE_COMMITS[QDRANT_TAG];
const SOURCE_URL = `https://github.com/qdrant/qdrant/archive/${SOURCE_COMMIT}.tar.gz`;
// Qdrant's Cargo.toml rust-version at the pinned tag.
const RUST_TOOLCHAIN = "1.97.0";
// What Qdrant's own CI installs (.github/actions/setup-protoc).
const PROTOC_VERSION = "34.1";
const PROTOC_URL = `https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VERSION}/protoc-${PROTOC_VERSION}-osx-aarch_64.zip`;
const PATCH_PATH = path.join(ROOT, "resources", "patches", "qdrant-unix-socket.patch");
const BIN_DIR = path.join(ROOT, "resources", "bin");
const CACHE_DIR = path.join(ROOT, ".cache", "qdrant");
const PLATFORM_ARCH = "darwin-arm64";
const RUST_TARGET = "aarch64-apple-darwin";
const OUTPUT_NAME = `qdrant-${PLATFORM_ARCH}`;

function cargoBuildArgs(jobs) {
  return [
    "build",
    "--release",
    "--locked",
    "--bin",
    "qdrant",
    "--target",
    RUST_TARGET,
    "--jobs",
    String(jobs),
  ];
}

// Everything that shapes the binary, apart from the source and the patch.
function buildEnvironment({ sourceDir, cargoHome }) {
  return {
    // Separated by 0x1f, so paths with spaces stay whole. With --target these
    // apply to Qdrant's code only, as RUSTFLAGS would, not to build scripts.
    CARGO_ENCODED_RUSTFLAGS: [
      `--remap-path-prefix=${sourceDir}=qdrant`,
      `--remap-path-prefix=${cargoHome}=cargo`,
    ].join("\x1f"),
  };
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function computeBuildStamp({ cargoArgs, environment, patch, builder, sourceAsset, protocAsset }) {
  return sha256(
    JSON.stringify({
      tag: QDRANT_TAG,
      toolchain: RUST_TOOLCHAIN,
      sourceAsset,
      protocAsset,
      cargoArgs,
      environment,
      patch: sha256(patch),
      builder: sha256(builder),
    })
  );
}

function pinnedAsset(url) {
  const asset = MANIFEST.assets.find((entry) => entry.url === url);
  if (!asset) throw new Error(`runtime-assets.json does not pin ${url}`);
  return asset;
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

function findRustup() {
  for (const dir of [
    ...(process.env.PATH || "").split(path.delimiter),
    path.join(os.homedir(), ".cargo", "bin"),
  ]) {
    const candidate = path.join(dir, "rustup");
    if (dir && fs.existsSync(candidate)) return candidate;
  }
  throw new Error("rustup is required to build Qdrant: https://rustup.rs");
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

async function prepareProtoc(toolsDir) {
  const protoc = path.join(toolsDir, "protoc", "bin", "protoc");
  const archive = path.join(toolsDir, "protoc.zip");
  fs.rmSync(path.join(toolsDir, "protoc"), { recursive: true, force: true });
  // Verified against runtime-assets.json.
  await downloadFile(PROTOC_URL, archive);
  run("unzip", ["-q", "-o", archive, "-d", path.join(toolsDir, "protoc")]);
  fs.rmSync(archive, { force: true });
  return protoc;
}

async function buildQdrant({
  platformArch = `${process.platform}-${process.arch}`,
  binDir = BIN_DIR,
  cacheDir = CACHE_DIR,
  jobs = Number(process.env.LOQUI_QDRANT_BUILD_JOBS) || os.availableParallelism(),
} = {}) {
  if (platformArch !== PLATFORM_ARCH) {
    throw new Error(`Qdrant is built from source for ${PLATFORM_ARCH} only`);
  }
  if (!SOURCE_COMMIT) throw new Error(`No pinned source commit for Qdrant ${QDRANT_TAG}`);
  const workDir = path.join(cacheDir, platformArch);
  const sourceDir = path.join(workDir, "src");
  const toolsDir = path.join(workDir, "tools");
  const cargoHome = path.join(workDir, "cargo");
  const rustupHome = path.join(toolsDir, "rustup");
  // The source and target trees, several gigabytes, are removed after each
  // build. The toolchain, crate registry and protoc stay for the next local
  // build; CI caches only the result and its stamp.
  const outDir = path.join(workDir, "out");
  const stampPath = path.join(outDir, "stamp.json");
  const builtPath = path.join(outDir, "qdrant");
  const cargoArgs = cargoBuildArgs(jobs);
  const environment = buildEnvironment({ sourceDir, cargoHome });
  const stamp = computeBuildStamp({
    // The job count does not change the binary.
    cargoArgs: cargoArgs.slice(0, -2),
    environment,
    patch: fs.readFileSync(PATCH_PATH),
    builder: fs.readFileSync(__filename),
    sourceAsset: pinnedAsset(SOURCE_URL),
    protocAsset: pinnedAsset(PROTOC_URL),
  });

  console.log(`\nBuilding Qdrant ${QDRANT_TAG} with Unix socket support (${platformArch})...\n`);
  if (readJson(stampPath)?.stamp === stamp && fs.existsSync(builtPath)) {
    console.log("  Reusing the cached build");
  } else {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.mkdirSync(toolsDir, { recursive: true });
    await prepareSource(workDir, sourceDir);
    const protoc = await prepareProtoc(toolsDir);
    const rustup = findRustup();
    const toolEnv = { ...process.env, RUSTUP_HOME: rustupHome, CARGO_HOME: cargoHome };
    // Not even from the caller's shell: it breaks the proc-macro builds (see above).
    delete toolEnv.MACOSX_DEPLOYMENT_TARGET;
    // rustup checks each component against the release manifest's SHA-256.
    run(
      rustup,
      ["toolchain", "install", RUST_TOOLCHAIN, "--profile", "minimal", "--no-self-update"],
      {
        env: toolEnv,
      }
    );
    const started = Date.now();
    run(rustup, ["run", RUST_TOOLCHAIN, "cargo", ...cargoArgs], {
      cwd: sourceDir,
      env: {
        ...toolEnv,
        ...environment,
        PROTOC: protoc,
        CARGO_TARGET_DIR: path.join(sourceDir, "target"),
      },
    });
    console.log(`  Built in ${Math.round((Date.now() - started) / 1000)} s`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.copyFileSync(path.join(sourceDir, "target", RUST_TARGET, "release", "qdrant"), builtPath);
    fs.writeFileSync(stampPath, JSON.stringify({ stamp }));
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }

  if (!isUnixSocketQdrantBinary(builtPath)) {
    throw new Error("qdrant lacks the Unix socket patch");
  }
  try {
    verifyStandaloneMacImage(fs.readFileSync(builtPath));
  } catch (error) {
    throw new Error(`qdrant ${error.message}`, { cause: error });
  }

  const outputPath = path.join(binDir, OUTPUT_NAME);
  fs.mkdirSync(binDir, { recursive: true });
  fs.rmSync(outputPath, { force: true });
  fs.copyFileSync(builtPath, outputPath);
  fs.chmodSync(outputPath, 0o755);
  execFileSync("codesign", ["--force", "--sign", "-", outputPath], { stdio: "ignore" });
  const version = spawnSync(outputPath, ["--version"], { encoding: "utf8", timeout: 30000 });
  if (version.status !== 0 || version.stdout.trim() !== `qdrant ${QDRANT_TAG.replace(/^v/, "")}`) {
    throw new Error(
      `${OUTPUT_NAME} --version failed (${version.status}): ${(version.stdout + version.stderr).slice(-400)}`
    );
  }
  // As download-qdrant.js writes it, plus the commit it was built from.
  fs.writeFileSync(
    path.join(binDir, `.qdrant-${platformArch}.json`),
    JSON.stringify({ version: QDRANT_TAG, source: SOURCE_COMMIT })
  );
  console.log(`  ${platformArch}: Installed ${OUTPUT_NAME}, built from ${SOURCE_COMMIT}`);
}

module.exports = {
  PATCH_PATH,
  PROTOC_URL,
  QDRANT_TAG,
  RUST_TOOLCHAIN,
  SOURCE_COMMITS,
  SOURCE_URL,
  buildEnvironment,
  buildQdrant,
  cargoBuildArgs,
  computeBuildStamp,
};

if (require.main === module) {
  buildQdrant().catch((error) => {
    console.error(`Qdrant build failed: ${error.message}`);
    process.exitCode = 1;
  });
}
