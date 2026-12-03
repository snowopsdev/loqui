const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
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

// macOS: the engine sandbox's code has the hardened runtime and exactly the
// entitlements scripts/lib/mac-engine-code.cjs gives it, not the app's.
if (mac) {
  const { macEngineCode } = require("./lib/mac-engine-code.cjs");
  const codesign = (args) => {
    const result = spawnSync("codesign", args, { encoding: "utf8" });
    if (result.status !== 0) throw Error(`codesign ${args.join(" ")} failed: ${result.stderr}`);
    return result;
  };
  const entitlementKeys = (xml, source) => {
    const keys = [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]).sort();
    const granted = [...xml.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]);
    if (granted.length !== keys.length) throw Error(`${source} has non-boolean entitlements`);
    return keys;
  };
  for (const { path: file, entitlements } of macEngineCode(path.dirname(root))) {
    const flags = codesign(["-dv", file]).stderr.match(/flags=0x[0-9a-f]+\(([^)]*)\)/)?.[1];
    if (!flags?.split(",").includes("runtime"))
      throw Error(`${file} is not signed with the hardened runtime (flags: ${flags})`);
    const actual = entitlementKeys(
      codesign(["-d", "--entitlements", "-", "--xml", file]).stdout,
      file
    );
    const expected = entitlements
      ? entitlementKeys(fs.readFileSync(entitlements, "utf8"), entitlements)
      : [];
    if (actual.join("\n") !== expected.join("\n"))
      throw Error(`${file} has entitlements [${actual}], expected [${expected}]`);
  }
  console.log("Packaged engine sandbox code has the hardened runtime and its own entitlements");
}

// macOS: the shipped launcher, check and profiles together. Each engine runs
// only after main's side of the handshake has checked its sandbox, with the
// profile the app gives it: llama-server --version, whisper-server --help,
// qdrant --version and both sherpa-onnx servers --help.
if (mac) {
  const os = require("node:os");
  const { runHandshake, spawnEngine } = require("../src/helpers/engineSandbox");
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loqui-smoke-")));
  const real = (file) => fs.realpathSync(path.resolve(file));
  const bundle = (engine) => {
    const app = path.join(bin, `${engine}.app`);
    return {
      ENGINE: real(path.join(app, "Contents", "MacOS")),
      BUNDLE: real(app),
      // A throwaway cache, so the smoke test leaves nothing in the user's.
      CACHE: path.join(work, `${engine}-cache`),
    };
  };
  const anyFile = real(path.join(resources, "sandbox", "llama-server.sb"));
  fs.mkdirSync(path.join(work, "storage"));
  const runs = [
    {
      engine: "llama-server",
      executable: "llama-server-darwin-arm64",
      params: { ...bundle("llama-server"), DATA: anyFile, DRAFT: anyFile },
      args: ["--version"],
      expect: /version: \d+/,
    },
    {
      engine: "whisper-server",
      executable: "whisper-server-darwin-arm64",
      params: { ...bundle("whisper-server"), DATA: anyFile, VAD: anyFile },
      args: ["--help"],
      expect: /--host HOST.*Unix socket/,
    },
    {
      engine: "qdrant",
      executable: "qdrant-darwin-arm64",
      params: {
        ENGINE: real(bin),
        BINARY: real(path.join(bin, "qdrant-darwin-arm64")),
        STORAGE: path.join(work, "storage"),
      },
      args: ["--version"],
      expect: /^qdrant \d+\.\d+\.\d+/m,
    },
    // Both servers share one profile. Loading their ONNX Runtime is what
    // their entitlements are for.
    ...["sherpa-onnx-ws", "sherpa-onnx-online-ws"].map((name) => ({
      engine: "sherpa-onnx",
      name,
      executable: `${name}-darwin-arm64`,
      params: {
        ENGINE: real(bin),
        BINARY: real(path.join(bin, `${name}-darwin-arm64`)),
        DATA: anyFile,
      },
      args: ["--help"],
      expect: /--unix-socket/,
    })),
  ];
  const runSandboxed = async ({ engine, name = engine, executable, params, args, expect }) => {
    const plan = {
      launcher: path.resolve(bin, "macos-engine-launcher"),
      check: path.resolve(bin, "macos-sandbox-check"),
      profile: path.resolve(resources, "sandbox", `${engine}.sb`),
      params: { ...params, WORK: work, SOCK: path.join(work, `${name}.sock`) },
    };
    const child = spawnEngine(plan, path.join(params.ENGINE, executable), args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => (output += error.message));
    const exited = new Promise((resolve) => child.on("close", resolve));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
    try {
      await runHandshake(child, plan, { output: () => output });
      const code = await exited;
      if (code !== 0 || !expect.test(output))
        throw Error(`sandboxed ${name} ${args.join(" ")} failed (exit ${code}): ${output}`);
      console.log(
        `Packaged ${name} ran inside its sandbox: ${output.match(expect)[0].replace(/\s+/g, " ")}`
      );
    } finally {
      clearTimeout(timer);
      child.kill("SIGKILL");
    }
  };
  (async () => {
    for (const run of runs) await runSandboxed(run);
  })()
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    })
    .finally(() => fs.rmSync(work, { recursive: true, force: true }));
}
