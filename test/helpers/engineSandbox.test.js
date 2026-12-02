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

const engineSandbox = require("../../src/helpers/engineSandbox");
const LlamaServerManager = require("../../src/helpers/llamaServer.js");

test("the sandbox check must show the engine sandboxed with no network", () => {
  const strict = [
    "sandboxed=yes",
    "network-outbound(no filter)=denied",
    "network-bind(no filter)=denied",
    "network-inbound(no filter)=denied",
    "mach-lookup(no filter)=allowed",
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
});

// A packaged macOS Resources folder with stand-ins for the launcher, the check
// and llama-server. The stand-in launcher follows the real one's protocol on
// fd 3; FAKE_LAUNCHER, FAKE_CHECK and FAKE_ENGINE pick how each misbehaves.
const LAUNCHER = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG.launcher"
cd "$2" || exit 70
shift 3
while [ "$1" != "--" ]; do shift; done
shift
case "$FAKE_LAUNCHER" in
  no-sandbox) echo "launcher: sandbox_init_with_parameters failed: denied" >&2; exit 70 ;;
  wrong-pid) echo "sandboxed 1" >&3 ;;
  *) echo "sandboxed $$" >&3 ;;
esac
read -r line <&3 || exit 71
[ "$line" = exec ] || exit 71
if [ "$FAKE_LAUNCHER" = exec-fail ]; then echo "exec-failed No such file or directory" >&3; exit 72; fi
exec 3>&-
exec "$@"
`;
const CHECK = `#!/bin/sh
if [ "$FAKE_CHECK" = slow ]; then sleep 1; fi
echo "sandboxed=yes"
if [ "$FAKE_CHECK" = loose ]; then echo "network-outbound(no filter)=allowed"; else echo "network-outbound(no filter)=denied"; fi
echo "network-bind(no filter)=denied"
echo "network-inbound(no filter)=denied"
`;
const ENGINE = `#!${process.execPath}
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd() }) + "\\n");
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
  const manager = new LlamaServerManager();
  t.after(async () => {
    await manager.stop();
    Object.defineProperty(process, "platform", saved.platform);
    if (saved.resourcesPath) Object.defineProperty(process, "resourcesPath", saved.resourcesPath);
    else delete process.resourcesPath;
    engineSandbox.darwinUserCacheDir = saved.cacheDir;
    for (const key of ["FAKE_LOG", "FAKE_LAUNCHER", "FAKE_CHECK", "FAKE_ENGINE"]) {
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
  return { root, resources, bin, macos, model, manager, engineRuns, launches };
}

test("llama-server runs through the launcher once main has checked its sandbox", async (t) => {
  const env = macResources(t);
  await env.manager.start(env.model);

  assert.deepEqual(env.manager.getStatus().sandbox, { active: true });
  assert.equal(env.manager.getStatus().transport, "unix");
  const [launch] = env.launches();
  const params = Object.fromEntries(
    launch
      .split(" -- ")[0]
      .split(" ")
      .filter((arg) => /^[A-Z]+=/.test(arg))
      .map((arg) => arg.split(/=(.*)/s).slice(0, 2))
  );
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
});

test("an engine that fails inside its sandbox is not retried without it", async (t) => {
  const env = macResources(t);
  process.env.FAKE_ENGINE = "crash";
  await assert.rejects(env.manager.start(env.model), /died during startup/);
  assert.equal(env.launches().length, 1);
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
