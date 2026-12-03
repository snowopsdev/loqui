// D16: Loqui's own whisper-server, sherpa-onnx and Qdrant managers, loaded from
// a packaged Loqui.app's app.asar and run by that app's Electron as Node, each
// starting its packaged engine through the handshake on a Unix socket. Checks
// each running engine from outside and has it do its real work, then shows
// that a sandbox that is too loose is refused: no engine starts once it has
// run sandboxed in this run or in required mode, and otherwise each starts
// unsandboxed with a notice. The sandboxed runs use required mode, so a silent
// fallback fails the run, and must not find main's credentials in the
// engine's environment.
//
//   ELECTRON_RUN_AS_NODE=1 Loqui.app/Contents/MacOS/Loqui \
//     scripts/spike/isolation/handshake/test-engine-managers-macos.cjs OUT_DIR APP \
//     WHISPER_MODEL.bin SPEECH.wav OFFLINE_MODEL_DIR ONLINE_MODEL_DIR
//
// SPEECH.wav is 16 kHz mono PCM16. OFFLINE_MODEL_DIR holds orukeet-v0.1.0 and
// ONLINE_MODEL_DIR nemotron-speech-streaming-en-0.6b; both are only read.
// Uses no Loqui profile: Electron's app is replaced by a stub whose userData is
// a temporary directory, and Qdrant's storage is in a temporary cache root.
// whisper-server's shader cache (DARWIN_USER_CACHE_DIR/<bundle id>) must not
// exist yet; the run removes it at the end. Output paths, the user name and
// the host name are redacted.
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const [outDir, appArg, whisperArg, speechArg, offlineArg, onlineArg] = process.argv.slice(2);
if (!onlineArg) {
  console.error(
    "usage: test-engine-managers-macos.cjs OUT_DIR APP WHISPER_MODEL SPEECH.wav OFFLINE_DIR ONLINE_DIR"
  );
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
if (fs.readdirSync(outDir).length > 0) throw new Error(`OUT_DIR must be empty: ${outDir}`);
const app = fs.realpathSync(appArg);
const [whisperModel, speech, offlineModel, onlineModel] = [
  whisperArg,
  speechArg,
  offlineArg,
  onlineArg,
].map((file) => fs.realpathSync(file));
const resources = path.join(app, "Contents", "Resources");
const asar = path.join(resources, "app.asar");
const run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "d16eng-")));
// Read when qdrantManager loads: Qdrant's storage goes here, not the user's.
process.env.LOQUI_CACHE_ROOT = path.join(run, "cache");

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
const setResources = (dir) =>
  Object.defineProperty(process, "resourcesPath", { value: dir, configurable: true });
setResources(resources);

const fromAsar = (file) => require(path.join(asar, file));
const WhisperServerManager = fromAsar("src/helpers/whisperServer.js");
const ParakeetWsServer = fromAsar("src/helpers/parakeetWsServer.js");
const QdrantManager = fromAsar("src/helpers/qdrantManager.js");
const { QdrantRestClient } = fromAsar("src/helpers/qdrantRestClient.js");
const { sandboxNotices, sandboxedEngines } = fromAsar("src/helpers/engineSandbox.js");
const { macEngineBundleId } = fromAsar("src/helpers/macEngineBundles.js");
const product = fromAsar("src/config/product.json");
const cacheRoot = fs.realpathSync(
  execFileSync("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).trim()
);
const whisperCache = path.join(cacheRoot, macEngineBundleId(product.appId, "whisper-server"));
if (fs.existsSync(whisperCache)) throw new Error(`engine cache already exists: ${whisperCache}`);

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
const seconds = (since) => ((Date.now() - since) / 1000).toFixed(2);
const required = () => process.env.LOQUI_ENGINE_SANDBOX === "required";

const wav = fs.readFileSync(speech);
// The PCM16 samples of a WAV's data chunk, as float32.
function float32Samples(buffer) {
  let offset = 12;
  while (buffer.toString("ascii", offset, offset + 4) !== "data") {
    offset += 8 + buffer.readUInt32LE(offset + 4);
  }
  const data = buffer.subarray(offset + 8, offset + 8 + buffer.readUInt32LE(offset + 4));
  const out = Buffer.alloc((data.length / 2) * 4);
  for (let i = 0; i < data.length / 2; i++) {
    out.writeFloatLE(data.readInt16LE(i * 2) / 32768, i * 4);
  }
  return out;
}
const samples = float32Samples(wav);

async function inspect(label, started, manager, work) {
  const status = manager.getStatus();
  const pid = manager.process.pid;
  say(
    `${label}: start_s=${seconds(started)} sandbox=${JSON.stringify(status.sandbox)} transport=${status.transport} port=${status.port}`
  );
  say(
    `${label}: process=${execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim()}`
  );
  say(`${label}: macos-sandbox-check ${check(pid)}`);
  say(`${label}: inet_sockets=${networkSockets(pid)}`);
  const credential = hasCredential(pid);
  say(`${label}: main_credential_in_env=${credential ? "yes" : "no"}`);
  const t = Date.now();
  say(`${label}: result=${JSON.stringify(await work())} work_s=${seconds(t)}`);
  await manager.stop();
  // Sandboxed in required mode; the allow-all runs in default mode are not.
  if (status.sandbox?.active !== required()) {
    throw new Error(`${label}: expected sandbox.active=${required()}`);
  }
  // A sandboxed engine gets none; an unsandboxed one shows that ps would see it.
  if (credential === required()) throw new Error(`${label}: unexpected environment`);
}

// The start must fail before the engine runs, leaving no launcher or engine
// from `bin` running.
async function refused(label, manager, start, bin) {
  try {
    await start();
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

async function whisper(label) {
  const manager = new WhisperServerManager();
  const started = Date.now();
  await manager.start(whisperModel, { language: "en" });
  await inspect(label, started, manager, async () => (await manager.transcribe(wav)).text.trim());
}

async function sherpa(label, runtime) {
  const server = new ParakeetWsServer();
  const started = Date.now();
  if (runtime === "offline") await server.start("orukeet-v0.1.0", offlineModel, "offline");
  else await server.start("nemotron-speech-streaming-en-0.6b", onlineModel, "online");
  await inspect(label, started, server, async () =>
    (await server.transcribe(samples, 16000)).text.trim()
  );
}

async function qdrant(label) {
  const manager = new QdrantManager();
  const started = Date.now();
  await manager.start();
  await inspect(label, started, manager, async () => {
    const client = new QdrantRestClient(manager.getEndpoint());
    const name = `d16_${label.replace(/\W/g, "_")}`;
    await client.createCollection(name, { vectors: { size: 4, distance: "Cosine" } });
    await client.upsert(name, {
      points: [
        { id: 1, vector: [1, 0, 0, 0], payload: { space_id: 1 } },
        { id: 2, vector: [0, 1, 0, 0], payload: { space_id: 2 } },
        { id: 3, vector: [0, 0.9, 0.1, 0], payload: { space_id: 1 } },
      ],
    });
    const all = await client.query(name, { query: [0, 1, 0, 0], limit: 2 });
    const filtered = await client.query(name, {
      query: [0, 1, 0, 0],
      limit: 1,
      filter: { must: [{ key: "space_id", match: { value: 1 } }] },
    });
    await client.delete(name, { points: [3] });
    const after = await client.query(name, { query: [0, 1, 0, 0], limit: 3 });
    return {
      query: all.points.map((p) => p.id),
      filtered: filtered.points.map((p) => p.id),
      after_delete: after.points.map((p) => p.id),
    };
  });
}

async function main() {
  say(
    `macos=${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} electron_node=${process.versions.node}`
  );
  process.env.OPENAI_API_KEY = CREDENTIAL;
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  await whisper("whisper-cold");
  for (let i = 1; i <= 2; i++) await whisper(`whisper-warm${i}`);
  await sherpa("sherpa-offline", "offline");
  await sherpa("sherpa-online", "online");
  await qdrant("qdrant");
  await qdrant("qdrant-again");
  const storage = path.join(process.env.LOQUI_CACHE_ROOT, "qdrant-data");
  say(`qdrant storage: ${fs.readdirSync(storage).sort().join(" ")}`);

  // The same engines with profiles that allow everything: the check must
  // refuse them before they run. Each has run sandboxed in this run, so none
  // starts. In a new run each starts without a sandbox and a notice is
  // recorded; in required mode none starts.
  const loose = path.join(run, "Resources");
  fs.mkdirSync(path.join(loose, "bin"), { recursive: true });
  for (const name of [
    "whisper-server.app",
    "sherpa-onnx-ws-darwin-arm64",
    "sherpa-onnx-online-ws-darwin-arm64",
    "libonnxruntime.dylib",
    "qdrant-darwin-arm64",
    "macos-engine-launcher",
    "macos-sandbox-check",
  ]) {
    execFileSync("ditto", [path.join(resources, "bin", name), path.join(loose, "bin", name)]);
  }
  fs.mkdirSync(path.join(loose, "sandbox"));
  for (const engine of ["whisper-server", "sherpa-onnx", "qdrant"]) {
    fs.writeFileSync(path.join(loose, "sandbox", `${engine}.sb`), "(version 1)\n(allow default)\n");
  }
  setResources(loose);
  delete process.env.LOQUI_ENGINE_SANDBOX;
  const bin = path.join(loose, "bin");
  const refusals = async (suffix) => {
    const whisperManager = new WhisperServerManager();
    await refused(
      `whisper-allow-all-profile-${suffix}`,
      whisperManager,
      () => whisperManager.start(whisperModel, { language: "en" }),
      bin
    );
    const sherpaServer = new ParakeetWsServer();
    await refused(
      `sherpa-offline-allow-all-profile-${suffix}`,
      sherpaServer,
      () => sherpaServer.start("orukeet-v0.1.0", offlineModel, "offline"),
      bin
    );
    const onlineServer = new ParakeetWsServer();
    await refused(
      `sherpa-online-allow-all-profile-${suffix}`,
      onlineServer,
      () => onlineServer.start("nemotron-speech-streaming-en-0.6b", onlineModel, "online"),
      bin
    );
    const qdrantManager = new QdrantManager();
    await refused(
      `qdrant-allow-all-profile-${suffix}`,
      qdrantManager,
      () => qdrantManager.start(),
      bin
    );
  };
  await refusals("after-sandboxed");
  sandboxedEngines.clear(); // as in a new run of the app
  await whisper("whisper-allow-all-profile");
  await sherpa("sherpa-offline-allow-all-profile", "offline");
  await sherpa("sherpa-online-allow-all-profile", "online");
  await qdrant("qdrant-allow-all-profile");
  const notices = sandboxNotices.list();
  say(`allow-all-profile: notices=${JSON.stringify(notices)}`);
  const engines = notices.map((notice) => notice.engine).join(" ");
  if (engines !== "whisper-server sherpa-onnx-offline sherpa-onnx-online qdrant") {
    throw new Error(`allow-all-profile: unexpected notices: ${engines}`);
  }

  process.env.LOQUI_ENGINE_SANDBOX = "required";
  await refusals("required");
}

main()
  .catch((error) => {
    say(`FAILED ${error.stack || error}`);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(whisperCache, { recursive: true, force: true });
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
    fs.writeFileSync(path.join(outDir, "managers.txt"), `${text}\n`);
  });
