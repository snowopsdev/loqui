const test = require("node:test");
require("./harness/inertElectron").install(test, [
  "llamaServer",
  "sidecarPidFile",
  "gpuBinaryManager",
  "downloadUtils",
]);
const assert = require("node:assert/strict");
const { Duplex } = require("node:stream");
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
const engineSandbox = require("../../src/helpers/engineSandbox");
passFakeSettings(engineSandbox);
const LlamaServerManager = require("../../src/helpers/llamaServer.js");

test("the sandbox check must show the engine sandboxed with no network, services, files or new processes", () => {
  const strict = [
    "sandboxed=yes",
    "network-outbound(no filter)=denied",
    "network-bind(no filter)=denied",
    "network-inbound(no filter)=denied",
    "mach-lookup(no filter)=denied",
    "file-read-data(no filter)=denied",
    "file-write-data(no filter)=denied",
    "process-fork(no filter)=denied",
  ].join("\n");
  assert.deepEqual(engineSandbox.policyProblems(strict), []);
  assert.deepEqual(
    engineSandbox.policyProblems(strict.replace("network-bind(no filter)=denied", "")),
    ["network-bind=missing"]
  );
  assert.deepEqual(
    engineSandbox.policyProblems(
      strict
        .replace("sandboxed=yes", "sandboxed=no")
        .replace("outbound(no filter)=denied", "outbound(no filter)=allowed")
    ),
    ["sandboxed=no", "network-outbound=allowed"]
  );
  // A profile whose default leaves IPC or files open is too loose.
  assert.deepEqual(
    engineSandbox.policyProblems(
      strict
        .replace("mach-lookup(no filter)=denied", "mach-lookup(no filter)=allowed")
        .replace("file-read-data(no filter)=denied", "")
    ),
    ["mach-lookup=allowed", "file-read-data=missing"]
  );
  // So is one that leaves writing or starting processes open.
  assert.deepEqual(
    engineSandbox.policyProblems(
      strict
        .replace("file-write-data(no filter)=denied", "file-write-data(no filter)=allowed")
        .replace("process-fork(no filter)=denied", "process-fork(no filter)=allowed")
    ),
    ["file-write-data=allowed", "process-fork=allowed"]
  );
});

// A packaged macOS Resources folder with stand-ins for the launcher, the check
// (see harness/fakeEngineSandbox.js) and llama-server. FAKE_ENGINE picks how
// the engine misbehaves. Each run leaves the names in its environment in
// $FAKE_LOG.env.
const ENGINE = `#!${process.execPath}
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd() }) + "\\n");
fs.writeFileSync(process.env.FAKE_LOG + ".env", Object.keys(process.env).sort().join("\\n"));
if (process.env.FAKE_ENGINE === "crash") process.exit(3);
const host = process.argv[process.argv.indexOf("--host") + 1];
require("http").createServer((req, res) => res.end("{}")).listen(host);
`;

function macResources(t, { launcher = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loqui-engine-sandbox-")));
  const resources = path.join(root, "Resources");
  const bin = path.join(resources, "bin");
  const macos = path.join(bin, "llama-server.app", "Contents", "MacOS");
  fs.mkdirSync(macos, { recursive: true });
  fs.mkdirSync(path.join(resources, "sandbox"));
  const write = (file, text) => fs.writeFileSync(file, text, { mode: 0o755 });
  if (launcher) write(path.join(bin, "macos-engine-launcher"), LAUNCHER);
  write(path.join(bin, "macos-sandbox-check"), CHECK);
  write(path.join(resources, "sandbox", "llama-server.sb"), "(version 1)\n");
  write(path.join(macos, `llama-server-darwin-${process.arch}`), ENGINE);
  const model = path.join(root, "model.gguf");
  fs.writeFileSync(model, "");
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
  const manager = new LlamaServerManager();
  const socketDirs = watchSocketDirs(manager);
  t.after(async () => {
    await manager.stop();
    Object.defineProperty(process, "platform", saved.platform);
    if (saved.resourcesPath) Object.defineProperty(process, "resourcesPath", saved.resourcesPath);
    else delete process.resourcesPath;
    engineSandbox.darwinUserCacheDir = saved.cacheDir;
    engineSandbox.sandboxNotices.clear();
    engineSandbox.sandboxedEngines.clear();
    for (const key of [
      "FAKE_LOG",
      "FAKE_LAUNCHER",
      "FAKE_CHECK",
      "FAKE_ENGINE",
      "LOQUI_ENGINE_SANDBOX",
    ]) {
      if (key in saved.env) process.env[key] = saved.env[key];
      else delete process.env[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const engineRuns = () =>
    fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  const launches = () =>
    fs.existsSync(`${log}.launcher`)
      ? fs.readFileSync(`${log}.launcher`, "utf8").trim().split("\n")
      : [];
  return { root, resources, bin, macos, model, manager, socketDirs, engineRuns, launches };
}

test("llama-server runs through the launcher once main has checked its sandbox", async (t) => {
  const env = macResources(t);
  await env.manager.start(env.model);

  assert.deepEqual(env.manager.getStatus().sandbox, { active: true });
  assert.equal(env.manager.getStatus().transport, "unix");
  const [launch] = env.launches();
  const params = launchParams(launch);
  const work = env.manager.socketDir;
  assert.deepEqual(params, {
    ENGINE: env.macos,
    DATA: env.model,
    DRAFT: env.model,
    WORK: work,
    SOCK: env.manager.socketPath,
    BUNDLE: path.join(env.bin, "llama-server.app"),
    CACHE: path.join(env.root, "caches", "io.github.snowopsdev.loqui.llama-server"),
  });
  assert.ok(
    launch.startsWith(`-C ${work} ${path.join(env.resources, "sandbox", "llama-server.sb")} `)
  );
  // The engine runs in the per-launch directory, as the profile requires.
  assert.deepEqual(env.engineRuns(), [{ cwd: work }]);
});

for (const [name, setup, reason] of [
  [
    "the check finds the sandbox too loose",
    { FAKE_CHECK: "loose" },
    /too loose: network-outbound=allowed/,
  ],
  ["the launcher reports another PID", { FAKE_LAUNCHER: "wrong-pid" }, /reported another process/],
  [
    "the sandbox can't be applied",
    { FAKE_LAUNCHER: "no-sandbox" },
    /exited before the engine ran.*sandbox_init_with_parameters failed/s,
  ],
  [
    "the launcher can't exec the engine",
    { FAKE_LAUNCHER: "exec-fail" },
    /could not be started: No such file/,
  ],
]) {
  test(`when ${name}, the engine starts once, without the sandbox, and says why`, async (t) => {
    const env = macResources(t);
    Object.assign(process.env, setup);
    await env.manager.start(env.model);

    const { sandbox } = env.manager.getStatus();
    assert.equal(sandbox.active, false);
    assert.match(sandbox.reason, reason);
    assert.equal(env.launches().length, 1);
    // Only the unsandboxed start ran the engine; the refused launcher never did.
    assert.equal(env.engineRuns().length, 1);
    assert.equal(env.manager.getStatus().running, true);
    assert.deepEqual(engineSandbox.sandboxNotices.list(), [
      { engine: "llama-server", reason: sandbox.reason },
    ]);
  });
}

test("without the launcher, the engine starts unsandboxed and says why", async (t) => {
  const env = macResources(t, { launcher: false });
  await env.manager.start(env.model);
  assert.deepEqual(env.manager.getStatus().sandbox, {
    active: false,
    reason: "the engine sandbox is not installed",
  });
  assert.equal(env.engineRuns().length, 1);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [
    { engine: "llama-server", reason: "the engine sandbox is not installed" },
  ]);
});

test("a sandboxed engine gets none of main's credentials; an unsandboxed one starts as before", async (t) => {
  const env = macResources(t);
  process.env.OPENAI_API_KEY = "sk-test";
  t.after(() => delete process.env.OPENAI_API_KEY);
  const names = () => fs.readFileSync(path.join(env.root, "engine.log.env"), "utf8").split("\n");

  await env.manager.start(env.model);
  assert.equal(names().includes("OPENAI_API_KEY"), false);
  // What the manager sets for its engine still arrives.
  assert.equal(names().includes("LLAMA_ARG_FIT"), true);

  // In a new run of the app, with the sandbox refused.
  await env.manager.stop();
  engineSandbox.sandboxedEngines.clear();
  process.env.FAKE_CHECK = "loose";
  await env.manager.start(env.model);
  assert.equal(env.manager.getStatus().sandbox.active, false);
  assert.equal(names().includes("OPENAI_API_KEY"), true);
});

test("an engine that has run in its sandbox is not started without it later in the run", async (t) => {
  const env = macResources(t);
  await env.manager.start(env.model);
  await env.manager.stop();

  // Whatever now gets in the sandbox's way, the engine does not run without it.
  process.env.FAKE_CHECK = "loose";
  await assert.rejects(env.manager.start(env.model), { code: "ENGINE_SANDBOX_REQUIRED" });
  assert.equal(env.engineRuns().length, 1);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
  assert.deepEqual(
    env.socketDirs.filter((dir) => fs.existsSync(dir)),
    []
  );

  delete process.env.FAKE_CHECK;
  await env.manager.start(env.model);
  assert.deepEqual(env.manager.getStatus().sandbox, { active: true });
});

test("a sandboxed start records no notice", async (t) => {
  const env = macResources(t);
  await env.manager.start(env.model);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
});

// Required mode: each way the sandbox can be refused before the engine runs.
for (const [name, setup, reason] of [
  ["the launcher is missing", { launcher: false }, /^the engine sandbox is not installed$/],
  ["the sandbox can't be applied", { FAKE_LAUNCHER: "no-sandbox" }, /exited before the engine/],
  ["the check finds the sandbox too loose", { FAKE_CHECK: "loose" }, /too loose/],
  ["the launcher reports another PID", { FAKE_LAUNCHER: "wrong-pid" }, /another process/],
  ["the check fails", { FAKE_CHECK: "fail" }, /the sandbox check failed/],
  ["the launcher can't exec the engine", { FAKE_LAUNCHER: "exec-fail" }, /could not be started/],
]) {
  test(`in required mode, when ${name}, nothing starts and a later start works`, async (t) => {
    const { launcher = true, ...vars } = setup;
    const env = macResources(t, { launcher });
    Object.assign(process.env, vars, { LOQUI_ENGINE_SANDBOX: "required" });
    const announced = [];
    engineSandbox.sandboxNotices.on("notice", (notice) => announced.push(notice));
    t.after(() => engineSandbox.sandboxNotices.removeAllListeners("notice"));

    await assert.rejects(env.manager.start(env.model), (error) => {
      assert.equal(error.code, "ENGINE_SANDBOX_REQUIRED");
      assert.match(error.reason, reason);
      assert.ok(error.message.includes(error.reason));
      return true;
    });
    assert.deepEqual(env.engineRuns(), []);
    assert.equal(env.launches().length, launcher ? 1 : 0);
    assert.equal(env.manager.process, null);
    assert.equal(env.manager.getStatus().running, false);
    assert.equal(env.manager.getStatus().sandbox, null);
    assert.equal(env.manager.socketDir, null);
    assert.equal(env.socketDirs.length, 1);
    assert.equal(fs.existsSync(env.socketDirs[0]), false);
    assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
    assert.deepEqual(announced, []);

    for (const key of Object.keys(vars)) delete process.env[key];
    if (!launcher) {
      fs.writeFileSync(path.join(env.bin, "macos-engine-launcher"), LAUNCHER, { mode: 0o755 });
    }
    await env.manager.start(env.model);
    assert.deepEqual(env.manager.getStatus().sandbox, { active: true });
    assert.equal(env.engineRuns().length, 1);
  });
}

test("an unsandboxed start is announced before the engine is ready, so a failed one counts", async (t) => {
  const env = macResources(t, { launcher: false });
  process.env.FAKE_ENGINE = "crash";
  const announced = [];
  engineSandbox.sandboxNotices.on("notice", (notice) => announced.push(notice));
  t.after(() => engineSandbox.sandboxNotices.removeAllListeners("notice"));
  await assert.rejects(env.manager.start(env.model), /died during startup/);
  const notice = { engine: "llama-server", reason: "the engine sandbox is not installed" };
  assert.deepEqual(announced, [notice]);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), [notice]);
});

test("a notice listener that throws does not stop the unsandboxed start", async (t) => {
  const env = macResources(t, { launcher: false });
  engineSandbox.sandboxNotices.on("notice", () => {
    throw new Error("no window");
  });
  t.after(() => engineSandbox.sandboxNotices.removeAllListeners("notice"));
  await env.manager.start(env.model);
  assert.equal(env.manager.getStatus().sandbox.active, false);
  assert.equal(engineSandbox.sandboxNotices.list().length, 1);
});

test("an engine started unsandboxed again keeps its one notice", async (t) => {
  const env = macResources(t);
  process.env.FAKE_CHECK = "loose";
  const announced = [];
  engineSandbox.sandboxNotices.on("notice", (notice) => announced.push(notice));
  t.after(() => engineSandbox.sandboxNotices.removeAllListeners("notice"));
  await env.manager.start(env.model);
  await env.manager.stop();
  process.env.FAKE_CHECK = "fail";
  await env.manager.start(env.model);
  assert.match(env.manager.getStatus().sandbox.reason, /the sandbox check failed/);
  assert.equal(announced.length, 1);
  assert.match(announced[0].reason, /too loose/);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), announced);
});

test("required mode is a replaceable policy", async (t) => {
  const env = macResources(t, { launcher: false });
  const required = engineSandbox.sandboxPolicy.required;
  engineSandbox.sandboxPolicy.required = () => true;
  t.after(() => (engineSandbox.sandboxPolicy.required = required));
  assert.equal(required(), false);
  await assert.rejects(env.manager.start(env.model), { code: "ENGINE_SANDBOX_REQUIRED" });
  assert.deepEqual(env.engineRuns(), []);
});

test("off macOS an engine starts as before: no sandbox, no notice, no required mode", async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux", configurable: true });
  process.env.LOQUI_ENGINE_SANDBOX = "required";
  engineSandbox.sandboxNotices.clear();
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    delete process.env.LOQUI_ENGINE_SANDBOX;
  });
  const plan = engineSandbox.planEngineSandbox({ engine: "qdrant", binaryPath: "/bin/true" });
  const launched = [];
  const status = await engineSandbox.startInSandbox("qdrant", plan, {
    launch: async (sandbox) => launched.push(sandbox),
    relaunch: async () => assert.fail("no relaunch off macOS"),
    stopped: () => false,
  });
  assert.equal(status, null);
  assert.deepEqual(launched, [null]);
  assert.deepEqual(engineSandbox.sandboxNotices.list(), []);
});

test("an engine that fails inside its sandbox is not retried without it", async (t) => {
  const env = macResources(t);
  process.env.FAKE_ENGINE = "crash";
  await assert.rejects(env.manager.start(env.model), /died during startup/);
  assert.equal(env.launches().length, 1);
  assert.equal(env.engineRuns().length, 1);

  // Nor on the next start, if its sandbox is then refused: it ran sandboxed.
  process.env.FAKE_CHECK = "loose";
  await assert.rejects(env.manager.start(env.model), { code: "ENGINE_SANDBOX_REQUIRED" });
  assert.equal(env.engineRuns().length, 1);
});

test("stopping during the handshake does not start the engine without its sandbox", async (t) => {
  const env = macResources(t);
  process.env.FAKE_CHECK = "slow";
  const starting = env.manager.start(env.model);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await env.manager.stop();
  await assert.rejects(starting, { code: "ENGINE_SANDBOX_REFUSED" });
  assert.equal(env.manager.getStatus().running, false);
  assert.deepEqual(env.engineRuns(), []);
});

test("once exec is sent, the ready timeout can no longer refuse the launch", async () => {
  let control;
  const sent = new Promise((resolve) => {
    control = new Duplex({
      read() {},
      write(chunk, encoding, done) {
        resolve(chunk.toString());
        done();
      },
    });
  });
  const handshake = engineSandbox.completeHandshake(
    { pid: 42, stdio: [null, null, null, control] },
    { check: "check", checkPolicy: async () => [], readyTimeoutMs: 50 }
  );
  control.push("sandboxed 42\n");
  assert.equal(await sent, "exec\n");
  // The engine takes longer than the ready timeout to close fd 3 on exec.
  await new Promise((resolve) => setTimeout(resolve, 150));
  control.destroy();
  await handshake;
});
