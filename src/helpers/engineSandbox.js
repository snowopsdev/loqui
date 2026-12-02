const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { resolveBundledBinary } = require("./binaryResolver");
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

// What the kernel must deny the engine before main lets it run.
const REQUIRED_DENIED = ["network-outbound", "network-bind", "network-inbound"];
const READY_TIMEOUT_MS = 10000;
const CHECK_TIMEOUT_MS = 5000;

class EngineSandboxRefused extends Error {
  constructor(message) {
    super(message);
    this.code = "ENGINE_SANDBOX_REFUSED";
  }
}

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
 * sandboxed, or `{ reason }` when it can't be. The engine must run from its own
 * bundle, so it can keep a Metal shader cache only it can write.
 */
function planEngineSandbox({ engine, binaryPath, modelPath, draftModelPath, workDir, socketPath }) {
  if (process.platform !== "darwin") return { reason: "engines are sandboxed on macOS only" };
  if (!workDir || !socketPath) return { reason: "the engine has no Unix socket to listen on" };
  const macosDir = path.dirname(binaryPath);
  const contents = path.dirname(macosDir);
  const bundle = path.dirname(contents);
  if (
    path.basename(macosDir) !== "MacOS" ||
    path.basename(contents) !== "Contents" ||
    !bundle.endsWith(".app")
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
    const model = real(modelPath);
    const work = real(workDir);
    return {
      launcher,
      check,
      profile,
      params: {
        ENGINE: real(macosDir),
        DATA: model,
        DRAFT: draftModelPath ? real(draftModelPath) : model,
        WORK: work,
        SOCK: path.join(work, path.basename(socketPath)),
        BUNDLE: real(bundle),
        CACHE: path.join(
          module.exports.darwinUserCacheDir(),
          macEngineBundleId(product.appId, engine)
        ),
      },
    };
  } catch (error) {
    return { reason: `the sandbox paths could not be resolved: ${error.message}` };
  }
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
 * "exec-failed" line). Rejects with an EngineSandboxRefused when the engine did
 * not run; the caller then kills the launcher.
 */
function completeHandshake(
  child,
  { check, signal, checkPolicy = checkSandbox, readyTimeoutMs = READY_TIMEOUT_MS }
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
      if (error) reject(error);
      else resolve();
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

module.exports = {
  EngineSandboxRefused,
  REQUIRED_DENIED,
  completeHandshake,
  darwinUserCacheDir,
  launcherArgs,
  planEngineSandbox,
  policyProblems,
};
