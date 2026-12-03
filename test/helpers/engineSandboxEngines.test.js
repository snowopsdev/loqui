// whisper-server, the sherpa-onnx servers and Qdrant on macOS: each listens on
// a Unix socket in a per-launch directory and starts through the handshake,
// as llama-server does (engineSandbox.test.js). Runs on any platform with a
// stand-in launcher, check and engines.
const test = require("node:test");
require("./harness/inertElectron").install(test, [
  "whisperServer",
  "sidecarPidFile",
  "downloadUtils",
  "modelDirUtils",
  "gpuBinaryManager",
]);
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  CHECK,
  LAUNCHER,
  launchParams,
  passFakeSettings,
  resolveSandboxToolsFromResources,
  watchSocketDirs,
} = require("./harness/fakeEngineSandbox");
resolveSandboxToolsFromResources();

// Real path: the sandbox plan resolves STORAGE, and macOS /var is /private/var.
const cacheRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loqui-engine-cache-")));
process.env.LOQUI_CACHE_ROOT = cacheRoot;
test.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }));

const engineSandbox = require("../../src/helpers/engineSandbox");
passFakeSettings(engineSandbox);
const WhisperServerManager = require("../../src/helpers/whisperServer");
const ParakeetWsServer = require("../../src/helpers/parakeetWsServer");
const QdrantManager = require("../../src/helpers/qdrantManager");
const { QdrantRestClient } = require("../../src/helpers/qdrantRestClient");

const arch = process.arch;
const logLine = (engine) =>
  `fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ engine: "${engine}", cwd: process.cwd() }) + "\\n");`;

// Each stand-in carries its real build's Unix socket marker, which the managers
// look for in the binary, and listens where it is told to.
const WHISPER = `#!${process.execPath}
// whisper server listening at unix:
const fs = require("fs");
${logLine("whisper")}
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const server = require("http").createServer((req, res) => {
  req.resume();
  req.on("end", () => res.end(req.url === "/inference" ? '{"text":"over the socket"}' : "ok"));
});
const host = arg("--host");
if (host.endsWith(".sock")) server.listen(host);
else server.listen(Number(arg("--port")), host);
`;

const SHERPA = `#!${process.execPath}
// Listening on: 127.0.0.1: and Listening on: unix:
const fs = require("fs");
${logLine("sherpa")}
const { WebSocketServer } = require(${JSON.stringify(require.resolve("ws"))});
const arg = (name) => process.argv.find((a) => a.startsWith(name + "="))?.slice(name.length + 1);
const server = require("http").createServer();
new WebSocketServer({ server }).on("connection", (ws) =>
  ws.on("message", (data, binary) => (binary ? ws.send('{"text":"over the socket"}') : ws.close()))
);
const socket = arg("--unix-socket");
if (socket) server.listen(socket, () => console.error("Listening on: " + "unix:" + socket));
else server.listen(Number(arg("--port")), "127.0.0.1", () => console.error("Listening on: 127.0.0.1:" + arg("--port")));
`;

const QDRANT = `#!${process.execPath}
// Qdrant HTTP listening on unix:
const fs = require("fs");
${logLine("qdrant")}
const config = fs.readFileSync(process.argv[process.argv.indexOf("--config-path") + 1], "utf8");
fs.appendFileSync(process.env.FAKE_LOG + ".config", config + "\\n---\\n");
const socket = /unix_socket_path: (.*)/.exec(config);
const server = require("http").createServer((req, res) => {
  req.resume();
  req.on("end", () =>
    res.end(req.url === "/healthz" ? "ok" : '{"result":{"points":[{"id":7,"score":0.5}]},"status":"ok"}')
  );
});
if (socket) server.listen(JSON.parse(socket[1]));
else server.listen(Number(/http_port: (\\d+)/.exec(config)[1]), "127.0.0.1");
`;

// A packaged macOS Resources folder holding the stand-ins, with process.platform
// reporting darwin until the test ends.
function macResources(t, { socketBuilds = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loqui-engines-")));
  const resources = path.join(root, "Resources");
  const bin = path.join(resources, "bin");
  const whisperMacos = path.join(bin, "whisper-server.app", "Contents", "MacOS");
  fs.mkdirSync(whisperMacos, { recursive: true });
  fs.mkdirSync(path.join(resources, "sandbox"));
  const write = (file, text) => fs.writeFileSync(file, text, { mode: 0o755 });
  // A build without the socket patch lacks the marker the managers look for.
  const build = (text) => (socketBuilds ? text : text.replace(/^\/\/ .*\n/m, ""));
  write(path.join(bin, "macos-engine-launcher"), LAUNCHER);
  write(path.join(bin, "macos-sandbox-check"), CHECK);
  for (const engine of ["whisper-server", "sherpa-onnx", "qdrant"]) {
    write(path.join(resources, "sandbox", `${engine}.sb`), "(version 1)\n");
  }
  const binaries = {
    whisper: path.join(whisperMacos, `whisper-server-darwin-${arch}`),
    sherpa: path.join(bin, `sherpa-onnx-ws-darwin-${arch}`),
    qdrant: path.join(bin, `qdrant-darwin-${arch}`),
  };
  write(binaries.whisper, build(WHISPER));
  // The loopback marker stays: an upstream sherpa build is refused outright.
  write(binaries.sherpa, socketBuilds ? SHERPA : SHERPA.replace(" and Listening on: unix:", ""));
  write(binaries.qdrant, build(QDRANT));
  const model = path.join(root, "ggml-base.bin");
  fs.writeFileSync(model, "");
  const modelDir = path.join(root, "parakeet");
  fs.mkdirSync(modelDir);
  const log = path.join(root, "engine.log");

  const saved = {
    platform: Object.getOwnPropertyDescriptor(process, "platform"),
    resourcesPath: Object.getOwnPropertyDescriptor(process, "resourcesPath"),
    cacheDir: engineSandbox.darwinUserCacheDir,
    env: { ...process.env },
  };
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
  engineSandbox.darwinUserCacheDir = () => path.join(root, "caches");
  process.env.FAKE_LOG = log;
  engineSandbox.sandboxNotices.clear();
  engineSandbox.sandboxedEngines.clear();
  const managers = [];
  t.after(async () => {
    for (const manager of managers) await manager.stop();
    Object.defineProperty(process, "platform", saved.platform);
    if (saved.resourcesPath) Object.defineProperty(process, "resourcesPath", saved.resourcesPath);
    else delete process.resourcesPath;
    engineSandbox.darwinUserCacheDir = saved.cacheDir;
    engineSandbox.sandboxNotices.clear();
    engineSandbox.sandboxedEngines.clear();
    for (const key of ["FAKE_LOG", "FAKE_LAUNCHER", "FAKE_CHECK", "LOQUI_ENGINE_SANDBOX"]) {
      if (key in saved.env) process.env[key] = saved.env[key];
      else delete process.env[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const lines = (file) =>
    fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
  return {
    root,
    resources,
    bin,
    binaries,
    whisperMacos,
    model,
    modelDir,
    manage: (manager) => (managers.push(manager), manager),
    engineRuns: () => lines(log).map(JSON.parse),
    launches: () => lines(`${log}.launcher`),
    qdrantConfigs: () =>
      fs.existsSync(`${log}.config`) ? fs.readFileSync(`${log}.config`, "utf8") : "",
  };
}

// 0.1 s of silence as 16 kHz mono PCM16, which whisper-server takes as is.
function silentWav() {
  const data = Buffer.alloc(3200);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const LOQUI = "io.github.snowopsdev.loqui";
const NO_SOCKET = "the engine has no Unix socket to listen on";

// Asserts that a start in required mode was refused before any engine ran,
// leaving no process or socket directory behind.
async function assertRequiredRefusal(env, manager, starting, reason) {
  await assert.rejects(starting, (error) => {
    assert.equal(error.code, "ENGINE_SANDBOX_REQUIRED");
    assert.match(error.reason, reason);
    return true;
  });
  assert.deepEqual(env.engineRuns(), []);
  assert.equal(manager.process, null);
  assert.equal(manager.getStatus().running, false);
  assert.equal(manager.getStatus().sandbox, null);
  assert.equal(manager.socketDir, null);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
}

test("whisper-server listens on a socket and runs inside its sandbox", async (t) => {
  const env = macResources(t);
  const manager = env.manage(new WhisperServerManager());
  await manager.start(env.model);

  const status = manager.getStatus();
  assert.deepEqual(status.sandbox, { active: true });
  assert.equal(status.transport, "unix");
  assert.equal(status.port, null);
  const [launch] = env.launches();
  assert.deepEqual(launchParams(launch), {
    ENGINE: env.whisperMacos,
    DATA: env.model,
    VAD: env.model,
    WORK: manager.socketDir,
    SOCK: manager.socketPath,
    BUNDLE: path.join(env.bin, "whisper-server.app"),
    CACHE: path.join(env.root, "caches", `${LOQUI}.whisper-server`),
  });
  assert.ok(
    launch.includes(
      ` -- ${env.binaries.whisper} --model ${env.model} --host ${manager.socketPath} `
    )
  );
  assert.deepEqual(env.engineRuns(), [{ engine: "whisper", cwd: manager.socketDir }]);
  assert.deepEqual(await manager.transcribe(silentWav()), { text: "over the socket" });

  const socketDir = manager.socketDir;
  await manager.stop();
  assert.equal(fs.existsSync(socketDir), false);
  assert.equal(manager.getStatus().sandbox, null);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
});

test("whisper-server's sandbox may read the voice activity model it was given", async (t) => {
  const env = macResources(t);
  const vad = path.join(env.root, "ggml-silero.bin");
  fs.writeFileSync(vad, "");
  const manager = env.manage(new WhisperServerManager());
  await manager.start(env.model, { vadEnabled: true, vadModelPath: vad });
  assert.equal(launchParams(env.launches()[0]).VAD, vad);
});

test("a refused whisper-server sandbox starts the engine once, unsandboxed, on a fresh socket", async (t) => {
  const env = macResources(t);
  process.env.FAKE_CHECK = "loose";
  const manager = env.manage(new WhisperServerManager());
  await manager.start(env.model);

  const { sandbox, transport } = manager.getStatus();
  assert.equal(sandbox.active, false);
  assert.match(sandbox.reason, /too loose: network-outbound=allowed/);
  assert.equal(transport, "unix");
  assert.equal(env.launches().length, 1);
  const refusedWork = launchParams(env.launches()[0]).WORK;
  assert.notEqual(manager.socketDir, refusedWork);
  assert.equal(fs.existsSync(refusedWork), false);
  // Only the unsandboxed start ran the engine.
  assert.equal(env.engineRuns().length, 1);
  assert.deepEqual(await manager.transcribe(silentWav()), { text: "over the socket" });
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "whisper-server", reason: sandbox.reason },
  ]);
});

test("a whisper-server build without socket support keeps a loopback port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  const manager = env.manage(new WhisperServerManager());
  await manager.start(env.model);
  const status = manager.getStatus();
  assert.equal(status.transport, "tcp");
  assert.equal(typeof status.port, "number");
  assert.deepEqual(status.sandbox, { active: false, reason: NO_SOCKET });
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "whisper-server", reason: NO_SOCKET },
  ]);
  assert.deepEqual(env.launches(), []);
});

test("in required mode a whisper-server build without socket support does not start on a port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  const manager = env.manage(new WhisperServerManager());
  await assertRequiredRefusal(env, manager, manager.start(env.model), new RegExp(NO_SOCKET));
  assert.deepEqual(env.launches(), []);
});

test("a refused whisper-server sandbox in required mode is not retried, and a later start works", async (t) => {
  const env = macResources(t);
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  process.env.FAKE_CHECK = "loose";
  const manager = env.manage(new WhisperServerManager());
  const socketDirs = watchSocketDirs(manager);
  // Auto-tuned threads, so a thread retry would follow any other failure.
  await assertRequiredRefusal(env, manager, manager.start(env.model), /too loose/);
  assert.equal(env.launches().length, 1);
  assert.equal(socketDirs.length, 1);
  assert.equal(fs.existsSync(socketDirs[0]), false);

  delete process.env.FAKE_CHECK;
  await manager.start(env.model);
  assert.deepEqual(manager.getStatus().sandbox, { active: true });
  assert.equal(env.engineRuns().length, 1);
});

test("a remote whisper-server has no local sandbox", async (t) => {
  const env = macResources(t);
  const remote = require("node:http").createServer((req, res) => res.end("ok"));
  await new Promise((resolve) => remote.listen(0, "127.0.0.1", resolve));
  t.after(() => remote.close());
  const manager = env.manage(new WhisperServerManager());
  await manager.connectRemote(`http://127.0.0.1:${remote.address().port}`);
  assert.equal(manager.getStatus().isRemote, true);
  assert.equal(manager.getStatus().sandbox, null);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
});

test("the sherpa-onnx server listens on a socket and runs inside its sandbox", async (t) => {
  const env = macResources(t);
  const server = env.manage(new ParakeetWsServer());
  await server.start("parakeet-tdt-0.6b-v3", env.modelDir, "offline");

  const status = server.getStatus();
  assert.deepEqual(status.sandbox, { active: true });
  assert.equal(status.transport, "unix");
  assert.equal(status.port, null);
  const [launch] = env.launches();
  assert.deepEqual(launchParams(launch), {
    ENGINE: env.bin,
    BINARY: env.binaries.sherpa,
    DATA: env.modelDir,
    WORK: server.socketDir,
    SOCK: server.socketPath,
  });
  assert.ok(launch.includes(` --unix-socket=${server.socketPath} `));
  assert.ok(!launch.includes("--port="));
  assert.deepEqual(env.engineRuns(), [{ engine: "sherpa", cwd: server.socketDir }]);
  const result = await server.transcribe(Buffer.alloc(16000 * 4), 16000);
  assert.equal(result.text, "over the socket");

  const socketDir = server.socketDir;
  await server.stop();
  assert.equal(fs.existsSync(socketDir), false);
});

test("a model folder that is a link is not handed to the sherpa-onnx sandbox", async (t) => {
  const env = macResources(t);
  const server = env.manage(new ParakeetWsServer());
  const link = path.join(env.root, "linked-model");
  fs.symlinkSync(os.homedir(), link);
  await assert.rejects(server.start("parakeet-tdt-0.6b-v3", link, "offline"), /is a link/);
  await assert.rejects(server.start("parakeet-tdt-0.6b-v3", `${link}/`, "offline"), /is a link/);
  assert.deepEqual(env.launches(), []);
  assert.deepEqual(env.engineRuns(), []);
});

test("a refused sherpa-onnx sandbox starts the server once, unsandboxed, on a fresh socket", async (t) => {
  const env = macResources(t);
  process.env.FAKE_LAUNCHER = "no-sandbox";
  const server = env.manage(new ParakeetWsServer());
  await server.start("parakeet-tdt-0.6b-v3", env.modelDir, "offline");

  const { sandbox, transport, running } = server.getStatus();
  assert.equal(sandbox.active, false);
  assert.match(sandbox.reason, /sandbox_init_with_parameters failed/);
  assert.equal(transport, "unix");
  assert.equal(running, true);
  assert.equal(env.engineRuns().length, 1);
  assert.notEqual(server.socketDir, launchParams(env.launches()[0]).WORK);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "sherpa-onnx-offline", reason: sandbox.reason },
  ]);
});

test("a refused sherpa-onnx sandbox in required mode starts nothing, and a later start works", async (t) => {
  const env = macResources(t);
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  process.env.FAKE_LAUNCHER = "no-sandbox";
  const server = env.manage(new ParakeetWsServer());
  const socketDirs = watchSocketDirs(server);
  const start = () => server.start("parakeet-tdt-0.6b-v3", env.modelDir, "offline");
  await assertRequiredRefusal(env, server, start(), /sandbox_init_with_parameters failed/);
  assert.equal(env.launches().length, 1);
  assert.equal(fs.existsSync(socketDirs[0]), false);

  delete process.env.FAKE_LAUNCHER;
  await start();
  assert.deepEqual(server.getStatus().sandbox, { active: true });
});

test("a sherpa-onnx build without socket support keeps its loopback port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  const server = env.manage(new ParakeetWsServer());
  await server.start("parakeet-tdt-0.6b-v3", env.modelDir, "offline");
  assert.equal(server.getStatus().transport, "tcp");
  assert.deepEqual(server.getStatus().sandbox, { active: false, reason: NO_SOCKET });
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "sherpa-onnx-offline", reason: NO_SOCKET },
  ]);
  assert.deepEqual(env.launches(), []);
});

test("in required mode a sherpa-onnx build without socket support does not start on a port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  const server = env.manage(new ParakeetWsServer());
  const starting = server.start("parakeet-tdt-0.6b-v3", env.modelDir, "offline");
  await assertRequiredRefusal(env, server, starting, new RegExp(NO_SOCKET));
});

test("Qdrant serves REST on a socket, gRPC off, inside its sandbox", async (t) => {
  const env = macResources(t);
  const manager = env.manage(new QdrantManager());
  await manager.start();

  const status = manager.getStatus();
  assert.deepEqual(status.sandbox, { active: true });
  assert.equal(status.transport, "unix");
  const endpoint = manager.getEndpoint();
  assert.deepEqual(endpoint, { socketPath: manager.socketPath });
  const storage = path.join(cacheRoot, "qdrant-data");
  const [launch] = env.launches();
  assert.deepEqual(launchParams(launch), {
    ENGINE: env.bin,
    BINARY: env.binaries.qdrant,
    STORAGE: storage,
    WORK: manager.socketDir,
    SOCK: manager.socketPath,
  });
  // Its config is in the launch's directory, which the sandbox lets it read.
  assert.ok(launch.endsWith(` --config-path ${path.join(manager.socketDir, "config.yaml")}`));
  const config = env.qdrantConfigs();
  assert.match(config, /^ {2}grpc_port: null$/m);
  assert.match(config, new RegExp(`^ {2}unix_socket_path: "${manager.socketPath}"$`, "m"));
  assert.match(config, new RegExp(`^ {2}storage_path: "${path.join(storage, "storage")}"$`, "m"));
  assert.match(
    config,
    new RegExp(`^ {2}snapshots_path: "${path.join(storage, "snapshots")}"$`, "m")
  );
  assert.doesNotMatch(config, /http_port/);
  assert.deepEqual(env.engineRuns(), [{ engine: "qdrant", cwd: manager.socketDir }]);

  const result = await new QdrantRestClient(endpoint).query("notes", { query: [1], limit: 1 });
  assert.deepEqual(result.points, [{ id: 7, score: 0.5 }]);

  const socketDir = manager.socketDir;
  await manager.stop();
  assert.equal(fs.existsSync(socketDir), false);
  assert.equal(manager.getEndpoint(), null);
});

test("a refused Qdrant sandbox starts Qdrant once, unsandboxed, with a fresh socket and config", async (t) => {
  const env = macResources(t);
  process.env.FAKE_LAUNCHER = "wrong-pid";
  const manager = env.manage(new QdrantManager());
  await manager.start();

  const { sandbox, transport, running } = manager.getStatus();
  assert.equal(sandbox.active, false);
  assert.match(sandbox.reason, /reported another process/);
  assert.equal(transport, "unix");
  assert.equal(running, true);
  assert.equal(env.engineRuns().length, 1);
  assert.match(env.qdrantConfigs(), new RegExp(`unix_socket_path: "${manager.socketPath}"`));
  assert.ok(fs.existsSync(path.join(manager.socketDir, "config.yaml")));
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "qdrant", reason: sandbox.reason },
  ]);
});

test("a refused Qdrant sandbox in required mode starts nothing, and a later start works", async (t) => {
  const env = macResources(t);
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  process.env.FAKE_LAUNCHER = "wrong-pid";
  const manager = env.manage(new QdrantManager());
  const socketDirs = watchSocketDirs(manager);
  await assertRequiredRefusal(env, manager, manager.start(), /reported another process/);
  assert.equal(env.launches().length, 1);
  assert.equal(fs.existsSync(socketDirs[0]), false);

  delete process.env.FAKE_LAUNCHER;
  await manager.start();
  assert.deepEqual(manager.getStatus().sandbox, { active: true });
});

test("stopping Qdrant during the handshake does not start it without its sandbox", async (t) => {
  const env = macResources(t);
  process.env.FAKE_CHECK = "slow";
  const manager = env.manage(new QdrantManager());
  const starting = manager.start();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await manager.stop();
  await assert.rejects(starting, { code: "ENGINE_SANDBOX_REFUSED" });
  assert.equal(manager.getStatus().running, false);
  assert.deepEqual(env.engineRuns(), []);
});

test("a storage folder that is a link is not handed to the Qdrant sandbox", async (t) => {
  const env = macResources(t);
  const storage = path.join(cacheRoot, "qdrant-data");
  fs.rmSync(storage, { recursive: true, force: true });
  fs.symlinkSync(env.root, storage);
  t.after(() => fs.rmSync(storage, { force: true }));
  const manager = env.manage(new QdrantManager());
  await assert.rejects(manager.start(), /is a link/);
  assert.equal(manager.socketDir, null);
  assert.deepEqual(env.launches(), []);
  assert.deepEqual(env.engineRuns(), []);
});

test("an upstream Qdrant build keeps its loopback port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  const manager = env.manage(new QdrantManager());
  await manager.start();
  assert.equal(manager.getStatus().transport, "tcp");
  assert.equal(typeof manager.getEndpoint().port, "number");
  assert.deepEqual(manager.getStatus().sandbox, { active: false, reason: NO_SOCKET });
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [{ engine: "qdrant", reason: NO_SOCKET }]);
  assert.deepEqual(env.launches(), []);
});

test("in required mode an upstream Qdrant build does not start on a port", async (t) => {
  const env = macResources(t, { socketBuilds: false });
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  const manager = env.manage(new QdrantManager());
  await assertRequiredRefusal(env, manager, manager.start(), new RegExp(NO_SOCKET));
});
