const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { probeRuntimeVersion } = require("./lib/package-runtime-probe.cjs");
const mac = process.platform === "darwin";
const root = mac ? "dist/mac-arm64/Loqui.app/Contents" : "dist/linux-unpacked";
const resources = path.join(root, mac ? "Resources" : "resources");
const binary = path.join(root, mac ? "MacOS/Loqui" : "loqui-app");
const script = path.resolve(".cache/package-probe.cjs");
fs.mkdirSync(path.dirname(script), { recursive: true });
fs.writeFileSync(
  script,
  `const assert=require('node:assert/strict');
const Sqlite=require(${JSON.stringify(path.resolve(resources, "app.asar/node_modules/better-sqlite3"))});
const db=new Sqlite(':memory:');
assert.equal(db.prepare('select 42 as n').get().n,42);
db.close();
console.log('Packaged SQLite OK',process.arch);
const {Entry}=require(${JSON.stringify(path.resolve(resources, "app.asar/node_modules/@napi-rs/keyring"))});
assert.equal(typeof Entry,'function');
assert.equal(typeof Entry.prototype.getPassword,'function');
assert.equal(typeof Entry.prototype.setPassword,'function');
console.log('Packaged keyring binding OK',process.arch);
const {probeOnnxCpu}=require(${JSON.stringify(path.resolve(__dirname, "lib/onnx-cpu-probe.cjs"))});
probeOnnxCpu(${JSON.stringify(path.resolve(resources, "app.asar/node_modules/onnxruntime-node"))})
  .then(version=>console.log('Packaged ONNX CPU inference OK',version,process.arch))
  .catch(error=>{console.error(error);process.exitCode=1;});`
);
execFileSync(binary, [script], {
  stdio: "inherit",
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ORT_DISABLE_TELEMETRY: "1" },
  timeout: 30000,
  killSignal: "SIGKILL",
});
for (const asset of [
  "icon.png",
  "iconTemplate.png",
  "iconTemplate@2x.png",
  "iconTemplate@3x.png",
  "brand/mark.png",
]) {
  const file = path.join(resources, "src/assets", asset);
  if (!fs.existsSync(file) || fs.statSync(file).size === 0)
    throw Error(`Missing packaged Loqui artwork: ${asset}`);
  if (!fs.readFileSync(file).equals(fs.readFileSync(path.join("src/assets", asset))))
    throw Error(`Packaged Loqui artwork differs from the committed export: ${asset}`);
}
if (fs.existsSync(path.join(resources, "src/assets/brand/source")))
  throw Error("Source artwork and presentation sheets should not be bundled");
if (!mac) {
  const textMonitor = path.join(resources, "bin", "linux-text-monitor");
  if (!fs.existsSync(textMonitor) || fs.statSync(textMonitor).size === 0)
    throw Error("Missing packaged Linux text monitor");
}
const bin = path.join(resources, "bin");
// On macOS the Metal engines run from their own bundles, sealed with them;
// those come first, as they do for the app.
const engineDirs = [];
if (mac) {
  const { MAC_ENGINE_BUNDLES, macEngineBundleId } = require("../src/helpers/macEngineBundles");
  const appId = require("../src/config/product.json").appId;
  for (const [engine, bundleName] of Object.entries(MAC_ENGINE_BUNDLES)) {
    const bundle = path.join(bin, bundleName);
    const plist = path.join(bundle, "Contents", "Info.plist");
    if (!fs.existsSync(plist)) throw Error(`Missing packaged engine bundle: ${bundleName}`);
    const bundleId = execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", plist], {
      encoding: "utf8",
    }).trim();
    if (bundleId !== macEngineBundleId(appId, engine))
      throw Error(`${bundleName} has bundle identifier ${bundleId}`);
    execFileSync("codesign", ["--verify", "--strict", bundle], { stdio: "inherit" });
    engineDirs.push(path.join(bundle, "Contents", "MacOS"));
  }
}
engineDirs.push(bin);
const engines = engineDirs.flatMap((dir) => fs.readdirSync(dir).map((name) => ({ dir, name })));
for (const { dir, name } of engines) {
  if (
    name === "linux-text-monitor" ||
    /(whisper-server|llama-server|qdrant|meeting-aec-helper)-/.test(name) ||
    /^macos-(engine-launcher|sandbox-check)$/.test(name)
  ) {
    const description = execFileSync("file", [path.join(dir, name)], {
      encoding: "utf8",
    });
    if (!(mac ? /arm64/ : /x86-64/).test(description))
      throw Error(`Unexpected native architecture: ${description}`);
  }
}

for (const prefix of ["llama-server-", "qdrant-"]) {
  const found = engines.find(({ name }) => name.startsWith(prefix));
  if (!found) throw Error(`Missing packaged runtime: ${prefix}`);
  probeRuntimeVersion(path.resolve(found.dir, found.name));
}

// macOS: the shipped launcher, check and profile together. llama-server runs
// --version only after main's side of the handshake has checked its sandbox.
if (mac) {
  const { spawn } = require("node:child_process");
  const os = require("node:os");
  const { completeHandshake, launcherArgs } = require("../src/helpers/engineSandbox");
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loqui-smoke-")));
  const llama = path.join(bin, "llama-server.app");
  const plan = {
    launcher: path.resolve(bin, "macos-engine-launcher"),
    check: path.resolve(bin, "macos-sandbox-check"),
    profile: path.resolve(resources, "sandbox", "llama-server.sb"),
    params: {
      ENGINE: fs.realpathSync(path.join(llama, "Contents", "MacOS")),
      DATA: fs.realpathSync(path.resolve(resources, "sandbox", "llama-server.sb")),
      DRAFT: fs.realpathSync(path.resolve(resources, "sandbox", "llama-server.sb")),
      WORK: work,
      SOCK: path.join(work, "llama.sock"),
      BUNDLE: fs.realpathSync(llama),
      // A throwaway cache, so the smoke test leaves nothing in the user's.
      CACHE: path.join(work, "cache"),
    },
  };
  const engine = path.join(plan.params.ENGINE, "llama-server-darwin-arm64");
  const child = spawn(plan.launcher, launcherArgs(plan, engine, ["--version"]), {
    cwd: work,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  child.on("error", (error) => (output += error.message));
  const exited = new Promise((resolve) => child.on("close", resolve));
  const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
  completeHandshake(child, { check: plan.check })
    .then(() => exited)
    .then((code) => {
      if (code !== 0 || !/version: \d+/.test(output))
        throw Error(`sandboxed llama-server --version failed (exit ${code}): ${output}`);
      console.log(
        `Packaged llama-server ran inside its sandbox: ${output.match(/version: .*/)[0]}`
      );
    })
    .catch((error) => {
      child.kill("SIGKILL");
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => {
      clearTimeout(timer);
      fs.rmSync(work, { recursive: true, force: true });
    });
}
