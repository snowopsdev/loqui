// D16: Loqui's own LlamaServerManager, loaded from a packaged Loqui.app's
// app.asar and run by that app's Electron as Node, starting the packaged
// llama-server through the handshake. Checks the running engine from outside,
// asks it one question, and shows that a sandbox that is too loose is refused:
// not started once the engine has run sandboxed in this run or in required
// mode, and otherwise started unsandboxed with a notice. The sandboxed runs use
// required mode, so a silent fallback fails the run, and must not find main's
// credentials in the engine's environment.
//
//   ELECTRON_RUN_AS_NODE=1 Loqui.app/Contents/MacOS/Loqui \
//     scripts/spike/isolation/handshake/test-llama-manager-macos.cjs OUT_DIR APP MODEL.gguf
//
// Uses no Loqui profile: Electron's app is replaced by a stub whose userData is
// a temporary directory. The engine's shader cache
// (DARWIN_USER_CACHE_DIR/<bundle id>) must not exist yet; the run removes it at
// the end. Output paths, the user name and the host name are redacted.
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const [outDir, appArg, modelArg] = process.argv.slice(2);
if (!outDir || !appArg || !modelArg) {
  console.error("usage: test-llama-manager-macos.cjs OUT_DIR APP MODEL.gguf");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
if (fs.readdirSync(outDir).length > 0) throw new Error(`OUT_DIR must be empty: ${outDir}`);
const app = fs.realpathSync(appArg);
const model = fs.realpathSync(modelArg);
const resources = path.join(app, "Contents", "Resources");
const asar = path.join(resources, "app.asar");
const run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d16mgr-")));

const electronStub = {
  app: {
    isReady: () => false,
    isPackaged: true,
    getVersion: () => "0.0.0-d16",
    getLocale: () => "en",
    getAppPath: () => asar,
    getPath: (name) => {
      const dir = path.join(run, "userData", name);
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    },
  },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? electronStub : load.call(this, request, ...rest);
};
Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });

const LlamaServerManager = require(path.join(asar, "src/helpers/llamaServer.js"));
const { sandboxNotices, sandboxedEngines } = require(
  path.join(asar, "src/helpers/engineSandbox.js")
);
const { macEngineBundleId } = require(path.join(asar, "src/helpers/macEngineBundles.js"));
const product = require(path.join(asar, "src/config/product.json"));
const cacheRoot = fs.realpathSync(
  execFileSync("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).trim()
);
const cache = path.join(cacheRoot, macEngineBundleId(product.appId, "llama-server"));
if (fs.existsSync(cache)) throw new Error(`engine cache already exists: ${cache}`);

const lines = [];
const say = (line) => {
  lines.push(line);
  console.log(line);
};
const check = (pid) =>
  execFileSync(path.join(resources, "bin", "macos-sandbox-check"), [String(pid)], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .join(" ");
const networkSockets = (pid) => {
  try {
    return execFileSync("lsof", ["-a", "-p", String(pid), "-i", "-n", "-P"], { encoding: "utf8" })
      .trim()
      .split("\n")
      .slice(1).length;
  } catch {
    return 0; // lsof exits 1 when nothing matches
  }
};
// Processes whose command line names a file under `dir`.
const processesUnder = (dir) => {
  try {
    return execFileSync("pgrep", ["-f", dir], { encoding: "utf8" }).trim().split("\n").length;
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
};
// Whether the engine's environment holds the credential this run put in main's.
const CREDENTIAL = "d16-harness-credential";
const hasCredential = (pid) =>
  execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).includes(CREDENTIAL);
const question = [{ role: "user", content: "What is the capital of France? One word." }];

async function launch(label, manager, sandboxed = true) {
  const started = Date.now();
  await manager.start(model);
  const seconds = ((Date.now() - started) / 1000).toFixed(2);
  const status = manager.getStatus();
  const pid = manager.process.pid;
  say(
    `${label}: start_s=${seconds} sandbox=${JSON.stringify(status.sandbox)} transport=${status.transport}`
  );
  say(
    `${label}: process=${execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim()}`
  );
  say(`${label}: macos-sandbox-check ${check(pid)}`);
  say(`${label}: inet_sockets=${networkSockets(pid)}`);
  const credential = hasCredential(pid);
  say(`${label}: main_credential_in_env=${credential ? "yes" : "no"}`);
  say(`${label}: answer=${JSON.stringify(await manager.inference(question, { maxTokens: 8 }))}`);
  await manager.stop();
  if (status.sandbox?.active !== sandboxed) {
    throw new Error(`${label}: expected sandbox.active=${sandboxed}`);
  }
  // A sandboxed engine gets none; an unsandboxed one shows that ps would see it.
  if (credential === sandboxed) throw new Error(`${label}: unexpected environment`);
}

// The start must fail before the engine runs, leaving no launcher or engine
// from `bin` running.
async function refused(label, manager, bin) {
  try {
    await manager.start(model);
  } catch (error) {
    if (error.code !== "ENGINE_SANDBOX_REQUIRED") throw error;
    const left = processesUnder(bin);
    say(`${label}: refused code=${error.code} reason=${error.reason} processes_left=${left}`);
    if (manager.process || left > 0) throw new Error(`${label}: a process was left running`);
    return;
  }
  await manager.stop();
  throw new Error(`${label}: started without its sandbox`);
}

async function main() {
  say(
    `macos=${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} electron_node=${process.versions.node}`
  );
  say(`code=${path.relative(app, require.resolve(path.join(asar, "src/helpers/llamaServer.js")))}`);
  process.env.OPENAI_API_KEY = CREDENTIAL;
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  const manager = new LlamaServerManager();
  await launch("sandboxed-cold", manager);
  for (let i = 1; i <= 3; i++) await launch(`sandboxed-warm${i}`, manager);

  // The same app with a profile that allows everything: the check must refuse
  // it before llama-server runs. The engine has run sandboxed in this run, so
  // it does not start. In a new run it starts without a sandbox and a notice is
  // recorded; in required mode it does not start.
  const loose = path.join(run, "Resources");
  fs.mkdirSync(path.join(loose, "bin"), { recursive: true });
  for (const name of ["llama-server.app", "macos-engine-launcher", "macos-sandbox-check"]) {
    execFileSync("ditto", [path.join(resources, "bin", name), path.join(loose, "bin", name)]);
  }
  fs.mkdirSync(path.join(loose, "sandbox"));
  fs.writeFileSync(
    path.join(loose, "sandbox", "llama-server.sb"),
    "(version 1)\n(allow default)\n"
  );
  Object.defineProperty(process, "resourcesPath", { value: loose, configurable: true });
  delete process.env.LOQUI_ENGINE_SANDBOX;
  const bin = path.join(loose, "bin");
  await refused("allow-all-profile-after-sandboxed", new LlamaServerManager(), bin);
  sandboxedEngines.clear(); // as in a new run of the app
  await launch("allow-all-profile", new LlamaServerManager(), false);
  const notices = sandboxNotices.list();
  say(`allow-all-profile: notices=${JSON.stringify(notices)}`);
  if (notices.length !== 1 || notices[0].engine !== "llama-server") {
    throw new Error("allow-all-profile: expected one llama-server notice");
  }
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  await refused("allow-all-profile-required", new LlamaServerManager(), bin);
}

main()
  .catch((error) => {
    say(`FAILED ${error.stack || error}`);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(run, { recursive: true, force: true });
    const user = os.userInfo().username;
    const host = os.hostname().split(".")[0];
    const text = lines
      .join("\n")
      .split(os.homedir())
      .join("HOME")
      .replace(new RegExp(`\\b${user}\\b`, "g"), "USER")
      // Case-sensitive: a host named "Mac" must not rewrite "mac-arm64".
      .replace(new RegExp(`\\b${host}\\b`, "g"), "HOST")
      .replace(/\/private\/var\/folders\/[^/]+\/[^/]+\//g, "USER_DIRS/");
    fs.writeFileSync(path.join(outDir, "manager.txt"), `${text}\n`);
  });
