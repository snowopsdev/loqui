const { execFile, execFileSync, spawn } = require("child_process");
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const { resolveBundledBinary } = require("./binaryResolver");
const debugLogger = require("./debugLogger");
const { killProcess } = require("../utils/process");
const { macEngineBundleId } = require("./macEngineBundles");
const product = require("../config/product.json");

// On macOS a local engine runs inside a Seatbelt sandbox (resources/sandbox)
// that denies it the network, every file outside its own, and every service it
// could ask to reach the network for it. Main does not take that on trust:
//
//   1. it spawns macos-engine-launcher, which applies the profile to itself and
//      reports "sandboxed PID" on fd 3;
//   2. main checks that PID from outside with macos-sandbox-check;
//   3. only then does it write "exec", and the launcher becomes the engine.
//
// A refusal happens before the engine has read anything, so no model or input
// can cause one. See docs/security/native-isolation-spike.md.

// What the kernel must deny the engine before main lets it run. These are the
// profile's defaults for the network, services, files and new processes, not
// every address, service or path a profile allows by rule.
const REQUIRED_DENIED = [
  "network-outbound",
  "network-bind",
  "network-inbound",
  "mach-lookup",
  "file-read-data",
  "file-write-data",
  "process-fork",
];
const READY_TIMEOUT_MS = 10000;
const CHECK_TIMEOUT_MS = 5000;

class EngineSandboxRefused extends Error {
  constructor(message) {
    super(message);
    this.code = "ENGINE_SANDBOX_REFUSED";
  }
}

// In required mode nothing starts unsandboxed; startInSandbox throws this
// instead, with why the sandbox could not be had.
class EngineSandboxRequired extends Error {
  constructor(engine, reason) {
    super(`${engine} was not started: it needs its sandbox, and ${reason}`);
    this.code = "ENGINE_SANDBOX_REQUIRED";
    this.reason = reason;
  }
}

// Whether an engine that can't have its sandbox must not start (macOS only).
// Sealed mode will replace this; until then the environment turns it on.
const sandboxPolicy = {
  required: () => process.env.LOQUI_ENGINE_SANDBOX === "required",
};

// The engines started without their sandbox during this run, one notice per
// engine; "notice" is emitted for each new one.
class SandboxNotices extends EventEmitter {
  #byEngine = new Map();

  record(engine, reason) {
    if (this.#byEngine.has(engine)) return;
    const notice = { engine, reason };
    this.#byEngine.set(engine, notice);
    // A listener that fails must not decide whether the engine starts.
    try {
      this.emit("notice", notice);
    } catch (error) {
      debugLogger.warn("engine sandbox notice not delivered", { engine, error: error.message });
    }
  }

  list() {
    return [...this.#byEngine.values()];
  }

  // For tests: a new run of the app starts with none.
  clear() {
    this.#byEngine.clear();
  }
}
const sandboxNotices = new SandboxNotices();

// The engines whose handshake completed during this run, whether or not they
// then came up (a launcher killed between the go-ahead and its exec counts
// too). For those the sandbox is known to work here, so a later refusal means
// something got in its way, perhaps the engine itself (a full disk, a starved
// check), and is no reason to run the engine without one.
const sandboxedEngines = new Set();

function resolveSandboxProfile(name) {
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, "sandbox", name));
  candidates.push(path.join(__dirname, "..", "..", "resources", "sandbox", name));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

let userCacheDir = null;
function darwinUserCacheDir() {
  userCacheDir ??= fs.realpathSync(
    execFileSync("/usr/bin/getconf", ["DARWIN_USER_CACHE_DIR"], { encoding: "utf8" }).trim()
  );
  return userCacheDir;
}

/**
 * The launcher, check, profile and profile parameters for running `binaryPath`
 * sandboxed, or `{ reason }` when it can't be.
 *
 * `files` maps the profile's other path parameters (models, storage) to the
 * paths they name. A Metal engine (`bundled`) must run from its own bundle, so
 * it can keep a Metal shader cache only it can write; its ENGINE is the
 * bundle's MacOS folder. Any other engine gets the folder its binary is in as
 * ENGINE, and BINARY, the one file it may run.
 */
function planEngineSandbox({
  engine,
  binaryPath,
  files = {},
  bundled = false,
  workDir,
  socketPath,
}) {
  if (process.platform !== "darwin") return { reason: "engines are sandboxed on macOS only" };
  if (!workDir || !socketPath) return { reason: "the engine has no Unix socket to listen on" };
  const engineDir = path.dirname(binaryPath);
  const bundle = bundled ? path.dirname(path.dirname(engineDir)) : null;
  if (
    bundled &&
    (path.basename(engineDir) !== "MacOS" ||
      path.basename(path.dirname(engineDir)) !== "Contents" ||
      !bundle.endsWith(".app"))
  ) {
    return { reason: "the engine is not running from its own bundle" };
  }
  const launcher = resolveBundledBinary("macos-engine-launcher");
  const check = resolveBundledBinary("macos-sandbox-check");
  const profile = resolveSandboxProfile(`${engine}.sb`);
  if (!launcher || !check || !profile) return { reason: "the engine sandbox is not installed" };
  try {
    // Seatbelt matches resolved paths.
    const real = (file) => fs.realpathSync(file);
    const work = real(workDir);
    const params = { ENGINE: real(engineDir) };
    if (!bundled) params.BINARY = real(binaryPath);
    for (const [name, file] of Object.entries(files)) params[name] = real(file);
    params.WORK = work;
    params.SOCK = path.join(work, path.basename(socketPath));
    if (bundled) {
      params.BUNDLE = real(bundle);
      params.CACHE = path.join(
        module.exports.darwinUserCacheDir(),
        macEngineBundleId(product.appId, engine)
      );
    }
    return { launcher, check, profile, params };
  } catch (error) {
    return { reason: `the sandbox paths could not be resolved: ${error.message}` };
  }
}

// What a sandboxed engine gets of the environment it would otherwise inherit:
// these names and nothing else. Main keeps provider credentials in
// process.env, and no sandbox hides what is already in the engine's memory.
const SANDBOXED_ENV = new Set([
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "USER",
  // Set by the managers for their engine.
  "DYLD_LIBRARY_PATH",
  "LLAMA_ARG_FIT",
]);

function sandboxedEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => SANDBOXED_ENV.has(name)));
}

function launcherArgs(plan, binaryPath, args) {
  const params = Object.entries(plan.params).map(([key, value]) => `${key}=${value}`);
  return ["-C", plan.params.WORK, plan.profile, ...params, "--", binaryPath, ...args];
}

// What is wrong with a macos-sandbox-check report, if anything.
function policyProblems(report) {
  const values = {};
  for (const line of report.split("\n")) {
    const match = /^([a-z-]+)(?:\(no filter\))?=(.*)$/.exec(line.trim());
    if (match) values[match[1]] = match[2];
  }
  const problems = [];
  if (values.sandboxed !== "yes") problems.push(`sandboxed=${values.sandboxed ?? "missing"}`);
  for (const op of REQUIRED_DENIED) {
    if (values[op] !== "denied") problems.push(`${op}=${values[op] ?? "missing"}`);
  }
  return problems;
}

function checkSandbox(check, pid) {
  return new Promise((resolve, reject) => {
    execFile(
      check,
      [String(pid)],
      { encoding: "utf8", timeout: CHECK_TIMEOUT_MS },
      (error, stdout) => (error ? reject(error) : resolve(policyProblems(stdout)))
    );
  });
}

/**
 * Main's side of the handshake, on a launcher spawned with a pipe on fd 3.
 * Resolves once the engine is running (fd 3 closed on exec with no
 * "exec-failed" line), after calling `running`. Rejects with an
 * EngineSandboxRefused when the engine did not run; the caller then kills the
 * launcher.
 */
function completeHandshake(
  child,
  { check, running, signal, checkPolicy = checkSandbox, readyTimeoutMs = READY_TIMEOUT_MS }
) {
  const control = child.stdio[3];
  return new Promise((resolve, reject) => {
    let buffer = "";
    let stage = "ready"; // -> "checking" -> "sent"
    let execFailed = null;
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) return reject(error);
      running?.();
      resolve();
    };
    const refuse = (reason) => finish(new EngineSandboxRefused(reason));
    const timer = setTimeout(
      () => refuse("the launcher did not report its sandbox in time"),
      readyTimeoutMs
    );

    const onReady = async (line) => {
      const match = /^sandboxed (\d+)$/.exec(line);
      if (!match) return refuse(`the launcher did not apply the sandbox: ${line.slice(0, 120)}`);
      if (Number(match[1]) !== child.pid) return refuse("the launcher reported another process");
      let problems;
      try {
        problems = await checkPolicy(check, child.pid);
      } catch (error) {
        return refuse(`the sandbox check failed: ${error.message}`);
      }
      if (problems.length > 0) return refuse(`the sandbox is too loose: ${problems.join(" ")}`);
      if (signal?.aborted) return refuse("the launch was canceled");
      if (done) return;
      // From here the engine may run: no refusal, so no unsandboxed retry.
      clearTimeout(timer);
      stage = "sent";
      control.write("exec\n");
    };

    control.setEncoding("utf8");
    control.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (stage === "ready") {
          stage = "checking";
          onReady(line);
        } else if (line.startsWith("exec-failed ")) {
          execFailed = line.slice("exec-failed ".length);
        }
      }
    });
    // A launcher that exits early closes the channel; a write then fails with EPIPE.
    control.on("error", () => {});
    control.on("close", () => {
      if (stage !== "sent") return refuse("the launcher exited before the engine ran");
      if (execFailed !== null) return refuse(`the engine could not be started: ${execFailed}`);
      finish();
    });
  });
}

/**
 * Spawns the engine: through the launcher when `plan` is a sandbox plan (fd 3
 * then carries the handshake and the engine runs in WORK), directly when it is
 * null.
 */
function spawnEngine(plan, binaryPath, args, options = {}) {
  const stdio = options.stdio || ["ignore", "pipe", "pipe"];
  const child = plan
    ? spawn(plan.launcher, launcherArgs(plan, binaryPath, args), {
        ...options,
        env: sandboxedEnv(options.env),
        cwd: plan.params.WORK,
        stdio: [...stdio.slice(0, 3), "pipe"],
      })
    : spawn(binaryPath, args, options);
  closedChildren.set(child, new Promise((resolve) => child.once("close", resolve)));
  return child;
}
const closedChildren = new WeakMap();

/**
 * completeHandshake for a child from spawnEngine. On a refusal the launcher is
 * killed, and this waits for it to exit before rethrowing, so the caller can
 * start the engine again without the sandbox. `output()` returns what the
 * child wrote so far; its end goes into the refusal's message.
 */
async function runHandshake(child, plan, { signal, output } = {}) {
  try {
    await completeHandshake(child, { check: plan.check, running: plan.running, signal });
  } catch (error) {
    killProcess(child, "SIGKILL");
    await closedChildren.get(child);
    const text = output?.().trim().slice(-300);
    if (text) error.message += ` (${text})`;
    throw error;
  }
}

/**
 * Starts an engine inside its sandbox when it can have one, and returns the
 * sandbox status: `{ active: true }` or `{ active: false, reason }`, or null
 * off macOS, where engines are not sandboxed. `engine` is its
 * SandboxedEngineId, for logs and notices.
 *
 * `launch(plan)` spawns the engine and waits until it is ready; it gets null
 * for an unsandboxed start, and otherwise the plan with `running`, which the
 * handshake calls once the engine runs. A plan with a reason, or a sandbox refused before
 * the engine ran (launcher missing, sandbox not applied or too loose), falls
 * back to an unsandboxed start (`relaunch()` for a refusal, on a fresh
 * socket), which is recorded in sandboxNotices before it is tried. In required
 * mode, or once this engine has run sandboxed during this run, those throw
 * EngineSandboxRequired instead. Anything after exec is a startup failure like
 * any other, so no input can talk the engine out of its sandbox, and so is a
 * refusal caused by a stop (`stopped()` true).
 */
async function startInSandbox(engine, plan, { launch, relaunch, stopped }) {
  if (process.platform !== "darwin") {
    await launch(null);
    return null;
  }
  if (plan.reason) return startUnsandboxed(engine, plan.reason, () => launch(null));
  try {
    await launch({ ...plan, running: () => sandboxedEngines.add(engine) });
    return { active: true };
  } catch (error) {
    if (error.code !== "ENGINE_SANDBOX_REFUSED" || stopped()) throw error;
    return startUnsandboxed(engine, error.message, relaunch);
  }
}

async function startUnsandboxed(engine, reason, start) {
  if (sandboxPolicy.required() || sandboxedEngines.has(engine)) {
    debugLogger.warn(`${engine} not started: its sandbox is required`, { reason });
    throw new EngineSandboxRequired(engine, reason);
  }
  debugLogger.warn(`${engine} starting without its sandbox`, { reason });
  // Recorded before the start, so one that then fails still counts.
  sandboxNotices.record(engine, reason);
  await start();
  return { active: false, reason };
}

module.exports = {
  EngineSandboxRefused,
  EngineSandboxRequired,
  REQUIRED_DENIED,
  SANDBOXED_ENV,
  completeHandshake,
  darwinUserCacheDir,
  launcherArgs,
  planEngineSandbox,
  policyProblems,
  runHandshake,
  sandboxNotices,
  sandboxPolicy,
  sandboxedEngines,
  sandboxedEnv,
  spawnEngine,
  startInSandbox,
};
