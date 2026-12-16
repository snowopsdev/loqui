const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const http = require("http");
const debugLogger = require("./debugLogger");
const { BoundedOutput } = require("./boundedOutput");
const { killProcess } = require("../utils/process");
const { isPortAvailable } = require("../utils/serverUtils");
const { getSafeTempDir } = require("./safeTempDir");
const {
  engineSocketsSupported,
  createEngineSocket,
  removeEngineSocket,
} = require("./engineSocket");
const { app } = require("electron");
const sidecarPidFile = require("./sidecarPidFile");
const { BIN_SUBDIR: LLAMA_VULKAN_BIN_SUBDIR } = require("./llamaVulkanManager");
const { BASELINE_CONTEXT_SIZE } = require("./llamaContextPolicy");
const { macEngineBundleExecutable } = require("./macEngineBundles");
const {
  completeHandshake,
  launcherArgs,
  planEngineSandbox,
  sandboxedEnv,
  startInSandbox,
} = require("./engineSandbox");

// Range kept clear of cliBridge (8200-8219) to avoid port-bind collisions.
const PORT_RANGE_START = 8221;
const PORT_RANGE_END = 8240;
const STARTUP_TIMEOUT_MS = 120000;
const VULKAN_STARTUP_TIMEOUT_MS = 120000;
const HEALTH_CHECK_INTERVAL_MS = 5000;
const HEALTH_CHECK_TIMEOUT_MS = 2000;
const STARTUP_POLL_INTERVAL_MS = 500;
const HEALTH_CHECK_FAILURE_THRESHOLD = 3;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_CONTEXT_SIZE = 4096;
const PREFLIGHT_TIMEOUT_MS = 10000;

/**
 * llama-server reports a prompt that overflows the context as a 400 whose body
 * is a JSON blob. Surfacing that verbatim is how customers ended up reading
 * llama.cpp internals in a toast (#2142), so it becomes a typed error carrying
 * the two numbers callers actually need.
 */
/** Same argv with --ctx-size rewritten; used by the context step-down rung. */
function withContextSize(args, contextSize) {
  const index = args.indexOf("--ctx-size");
  if (index === -1) return args;
  const copy = [...args];
  copy[index + 1] = String(contextSize);
  return copy;
}

function buildResponseError(statusCode, body, privateText = false) {
  if (statusCode === 400) {
    try {
      const parsed = JSON.parse(body)?.error;
      const isOverflow =
        parsed?.type === "exceed_context_size_error" ||
        /exceeds the available context size/i.test(parsed?.message || "");

      if (isOverflow) {
        const neededTokens = Number(parsed.n_prompt_tokens) || null;
        const maxContextTokens = Number(parsed.n_ctx) || null;
        const error = new Error(
          neededTokens && maxContextTokens
            ? `The request needs ${neededTokens} tokens of context but the model is running with ${maxContextTokens}.`
            : "The request is longer than the context this model is running with."
        );
        error.code = "CONTEXT_TOO_LARGE";
        error.neededTokens = neededTokens;
        error.maxContextTokens = maxContextTokens;
        return error;
      }
    } catch {
      // Not JSON, or not the shape we expect: fall through to the generic error.
    }
  }

  return new Error(
    privateText
      ? `llama-server returned status ${statusCode}`
      : `llama-server returned status ${statusCode}: ${body}`
  );
}

class LlamaServerManager {
  constructor() {
    this.process = null;
    this.port = null;
    // On macOS the server listens on a Unix socket in a private per-launch
    // directory instead of a port; see engineSocket.js.
    this.socketDir = null;
    this.socketPath = null;
    this.ready = false;
    this.modelPath = null;
    // draftModelPath is the REQUESTED drafter (stable across identical requests, drives
    // the start() restart check); activeDraftModelPath is the one that actually loaded.
    this.draftModelPath = null;
    this.activeDraftModelPath = null;
    // The context that actually loaded, which the GPU ladder may step down
    // below the requested one.
    this.activeContextSize = null;
    // The context the running server was started with. Grows on demand and is
    // only reset by stop(), so a short request cannot shrink a window a long
    // one just paid to open. See #2142.
    this.contextSize = null;
    this.startupPromise = null;
    this.healthCheckInterval = null;
    this.healthCheckFailures = 0;
    this.cachedServerBinaryPaths = null;
    this.activeBackend = null;
    this.idleTimer = null;
    // macOS: { active: true }, or { active: false, reason } when the server runs
    // without its sandbox. Null when it isn't running.
    this.sandbox = null;
    this.stopRequests = 0;
  }

  getServerBinaryPaths() {
    if (this.cachedServerBinaryPaths) return this.cachedServerBinaryPaths;

    const platform = process.platform;
    const arch = process.arch;
    const platformArch = `${platform}-${arch}`;
    const ext = platform === "win32" ? ".exe" : "";

    const resolveBinary = (name) => {
      const candidates = [];
      if (process.resourcesPath) {
        candidates.push(path.join(process.resourcesPath, "bin", name));
      }
      candidates.push(path.join(__dirname, "..", "..", "resources", "bin", name));

      for (const candidate of candidates) {
        try {
          if (fs.existsSync(candidate)) {
            fs.statSync(candidate);
            return candidate;
          }
        } catch {
          // Can't access binary
        }
      }
      return null;
    };

    let paths;

    if (platform === "darwin") {
      // Packaged builds run it from its own bundle; a dev checkout has it bare.
      const name = `llama-server-${platformArch}`;
      const defaultBin =
        resolveBinary(macEngineBundleExecutable("llama-server", name)) ||
        resolveBinary(name) ||
        resolveBinary(`llama-server${ext}`);
      paths = defaultBin ? { default: defaultBin } : {};
    } else {
      const vulkanName = `llama-server-vulkan${ext}`;
      let vulkanBin = null;
      try {
        // Installed by LlamaVulkanManager into its own pack directory
        const vulkanPath = path.join(
          app.getPath("userData"),
          "bin",
          LLAMA_VULKAN_BIN_SUBDIR,
          vulkanName
        );
        if (fs.existsSync(vulkanPath)) vulkanBin = vulkanPath;
      } catch {}

      const cpuBin =
        resolveBinary(`llama-server-${platformArch}-cpu${ext}`) ||
        resolveBinary(`llama-server-${platformArch}${ext}`) ||
        resolveBinary(`llama-server${ext}`);

      paths = {};
      if (vulkanBin) paths.vulkan = vulkanBin;
      if (cpuBin) paths.cpu = cpuBin;
    }

    // Only cache hits: a miss may be transient (binary downloaded after
    // startup), and caching it would require an app restart to recover.
    if (Object.keys(paths).length > 0) {
      this.cachedServerBinaryPaths = paths;
    }
    return paths;
  }

  isAvailable() {
    const paths = this.getServerBinaryPaths();
    return Object.keys(paths).length > 0;
  }

  async findAvailablePort() {
    for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
      if (await isPortAvailable(port)) return port;
    }
    throw new Error(`No available ports in range ${PORT_RANGE_START}-${PORT_RANGE_END}`);
  }

  async start(modelPath, options = {}) {
    if (this.startupPromise) return this.startupPromise;

    // A change in drafter presence for the same model must still restart the
    // server so the new speculative-decoding flags take effect.
    const requestedDraftPath = options.draftModelPath || null;
    const requestedContextSize = options.contextSize || DEFAULT_CONTEXT_SIZE;
    if (
      this.ready &&
      this.modelPath === modelPath &&
      this.draftModelPath === requestedDraftPath &&
      requestedContextSize <= (this.contextSize || 0)
    )
      return;

    if (this.process) {
      await this.stop();
    }

    this.startupPromise = this._doStart(modelPath, options);
    try {
      await this.startupPromise;
      // The ladder may have stepped the context down to get a GPU rung to
      // start; record what loaded, not what was asked for.
      this.contextSize = this.activeContextSize ?? requestedContextSize;
    } finally {
      this.startupPromise = null;
    }
  }

  _buildBaseArgs(modelPath, port, options = {}) {
    // llama-server listens on a Unix socket when --host ends in ".sock".
    const listen = this.socketPath
      ? ["--host", this.socketPath]
      : ["--host", "127.0.0.1", "--port", String(port)];
    const args = [
      "--model",
      modelPath,
      ...listen,
      "--threads",
      String(options.threads || 4),
      // Unset, this defaults to the model's full trained context (128K+),
      // whose KV cache can exceed total RAM with --fit disabled. See #1203.
      // Sized per request against a memory budget by llamaContextPolicy.
      "--ctx-size",
      String(options.contextSize || DEFAULT_CONTEXT_SIZE),
      "--jinja",
    ];

    // llama-server otherwise reserves 8192 MiB of host RAM for the prompt
    // cache, on top of the KV cache, which would undo the memory budget. Cap
    // it rather than disabling it: 0 forces a full re-prefill every request.
    if (options.cacheRamMiB) args.push("--cache-ram", String(options.cacheRamMiB));

    return args;
  }

  async _doStart(modelPath, options = {}) {
    options.signal?.throwIfAborted();
    const binaryPaths = this.getServerBinaryPaths();
    if (Object.keys(binaryPaths).length === 0) throw new Error("llama-server binary not found");
    if (!fs.existsSync(modelPath)) throw new Error(`Model file not found: ${modelPath}`);

    await this._openListener();
    options.signal?.throwIfAborted();
    this.modelPath = modelPath;
    // Store the REQUESTED drafter so start() compares against a stable value across
    // identical requests; activeDraftModelPath tracks what actually loaded (see ctor).
    this.draftModelPath = options.draftModelPath || null;
    this.activeDraftModelPath = null;

    this.activeContextSize = options.contextSize || DEFAULT_CONTEXT_SIZE;
    const baseArgs = this._buildBaseArgs(modelPath, this.port, options);

    // Draft flags stay separate from baseArgs so the fallback ladder can retry without
    // them when a stale (pre-b9763) binary rejects the MTP args at parse time.
    const draftArgs = options.draftModelPath
      ? [
          "--model-draft",
          options.draftModelPath,
          "--spec-type",
          "draft-mtp",
          "--spec-draft-n-max",
          "3",
        ]
      : [];

    if (process.platform === "darwin") {
      await this._startMetal(binaryPaths.default, modelPath, options, draftArgs);
      this.activeBackend = "metal";
      this.activeDraftModelPath = this.draftModelPath;
    } else {
      await this._startWithGpuFallback(binaryPaths, baseArgs, options, draftArgs);
    }

    this.startHealthCheck();
    this.resetIdleTimer();
    debugLogger.info("llama-server started successfully", {
      port: this.port,
      transport: this.socketPath ? "unix" : "tcp",
      model: path.basename(modelPath),
      backend: this.activeBackend,
      mtp: this.activeDraftModelPath !== null,
    });
  }

  // The Metal server, inside its sandbox when it can have one. A sandbox refused
  // before the engine ran (launcher missing, sandbox not applied or too loose)
  // falls back to an unsandboxed start, or in required mode to no start;
  // anything after that is a startup failure like any other, so no model can
  // talk its way out of the sandbox.
  async _startMetal(binary, modelPath, options, draftArgs) {
    // The metal binary is always the bundled pin, so it never rejects the draft flags.
    const args = () => [
      ...this._buildBaseArgs(modelPath, this.port, options),
      "--n-gpu-layers",
      String(options.gpuLayers ?? 99),
      ...draftArgs,
    ];
    const env = this._buildEnv(binary);
    const plan = planEngineSandbox({
      engine: "llama-server",
      binaryPath: binary,
      files: { DATA: modelPath, DRAFT: options.draftModelPath || modelPath },
      bundled: true,
      workDir: this.socketDir,
      socketPath: this.socketPath,
    });
    const stops = this.stopRequests;
    const start = (sandbox) =>
      this._startWithBinary(binary, args(), env, STARTUP_TIMEOUT_MS, options.signal, sandbox);
    try {
      this.sandbox = await startInSandbox("llama-server", plan, {
        launch: start,
        relaunch: async () => {
          // The refused launch's directory went with it.
          await this._openListener();
          await start(null);
        },
        // A stop() during the handshake kills the launcher; that is not a refusal.
        stopped: () => this.stopRequests !== stops,
      });
    } catch (error) {
      // Required mode refused before anything ran, so nothing else removes it.
      if (error.code === "ENGINE_SANDBOX_REQUIRED") this._closeSocket();
      throw error;
    }
  }

  // A fresh per-launch socket directory on macOS, or a loopback port.
  async _openListener() {
    this._closeSocket();
    if (engineSocketsSupported()) {
      const socket = createEngineSocket("llama");
      if (socket) {
        this.socketDir = socket.dir;
        this.socketPath = socket.socketPath;
      } else {
        debugLogger.warn("llama-server socket unavailable, using a loopback port");
      }
    }
    this.port = this.socketPath ? null : await this.findAvailablePort();
  }

  async _startWithGpuFallback(binaryPaths, baseArgs, options, draftArgs = []) {
    const gpuArgs = [...baseArgs, "--n-gpu-layers", String(options.gpuLayers ?? 99)];
    const cpuArgs = baseArgs;
    const hasDraft = draftArgs.length > 0;
    const requestedContext = options.contextSize || DEFAULT_CONTEXT_SIZE;

    // Degrade ladder: GPU+MTP, then GPU alone (a live GPU beats speculation), then
    // CPU+MTP (the bundled pin normally accepts the flags), then plain CPU. The
    // no-draft rungs collapse into their twins when no drafter is declared, so a
    // drafterless start keeps today's exact single vulkan->cpu fallback.
    const rungs = [
      {
        backend: "vulkan",
        name: "Vulkan",
        binary: binaryPaths.vulkan,
        args: [...gpuArgs, ...draftArgs],
        mtp: hasDraft,
        timeout: VULKAN_STARTUP_TIMEOUT_MS,
        attemptMsg: "Attempting Vulkan backend startup",
      },
      {
        backend: "vulkan",
        name: "Vulkan",
        binary: binaryPaths.vulkan,
        args: gpuArgs,
        mtp: false,
        noDraft: true,
        timeout: VULKAN_STARTUP_TIMEOUT_MS,
        attemptMsg: "Attempting Vulkan backend startup",
      },
      // A context sized against system RAM can still be too big for a
      // discrete GPU's own memory, which the app does not probe. Halving it is
      // far cheaper than the 10-30x cost of dropping to CPU, so try that
      // first. Omitted entirely when there is nothing to step down to, so a
      // baseline start keeps today's exact ladder.
      ...(requestedContext > BASELINE_CONTEXT_SIZE && binaryPaths.vulkan
        ? [
            {
              backend: "vulkan",
              name: "Vulkan (reduced context)",
              binary: binaryPaths.vulkan,
              args: withContextSize(gpuArgs, BASELINE_CONTEXT_SIZE),
              mtp: false,
              contextSize: BASELINE_CONTEXT_SIZE,
              timeout: VULKAN_STARTUP_TIMEOUT_MS,
              attemptMsg: "Attempting Vulkan backend startup with a reduced context",
            },
          ]
        : []),
      {
        backend: "cpu",
        name: "CPU",
        binary: binaryPaths.cpu,
        args: [...cpuArgs, ...draftArgs],
        mtp: hasDraft,
        timeout: STARTUP_TIMEOUT_MS,
        attemptMsg: "Starting with CPU backend",
      },
      {
        backend: "cpu",
        name: "CPU",
        binary: binaryPaths.cpu,
        args: cpuArgs,
        mtp: false,
        noDraft: true,
        timeout: STARTUP_TIMEOUT_MS,
        attemptMsg: "Starting with CPU backend",
      },
    ];

    const ladder = rungs.filter((rung) => rung.binary && !(rung.noDraft && !hasDraft));
    if (ladder.length === 0) throw new Error("No CPU llama-server binary available");

    let lastError = null;
    for (let i = 0; i < ladder.length; i++) {
      options.signal?.throwIfAborted();
      const rung = ladder[i];
      const next = ladder[i + 1];
      try {
        debugLogger.debug(rung.attemptMsg);
        await this._startWithBinary(
          rung.binary,
          rung.args,
          this._buildEnv(rung.binary),
          rung.timeout,
          options.signal
        );
        this.activeBackend = rung.backend;
        this.activeDraftModelPath = rung.mtp ? this.draftModelPath : null;
        // Without this the preflight would believe the full context is
        // available and send a prompt the server cannot take.
        this.activeContextSize = rung.contextSize ?? requestedContext;
        this.contextSize = this.activeContextSize;
        return;
      } catch (err) {
        options.signal?.throwIfAborted();
        lastError = err;
        if (next) {
          debugLogger.warn(`${rung.name} backend failed, falling back to ${next.name}`, {
            error: err.message,
          });
          await this._killCurrentProcess();
          this.port = await this.findAvailablePort();
        }
      }
    }

    throw lastError || new Error("No CPU llama-server binary available");
  }

  _buildEnv(binaryPath) {
    const binDir = path.dirname(binaryPath);
    const env = { ...process.env };

    if (process.platform === "darwin") {
      env.DYLD_LIBRARY_PATH = binDir + (env.DYLD_LIBRARY_PATH ? `:${env.DYLD_LIBRARY_PATH}` : "");
    } else if (process.platform === "linux") {
      env.LD_LIBRARY_PATH = binDir + (env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : "");
    } else if (process.platform === "win32") {
      env.PATH = binDir + (env.PATH ? `;${env.PATH}` : "");
    }

    // Select GPU by UUID + PCI_BUS_ID order so the device is unambiguous. See #531.
    env.CUDA_DEVICE_ORDER = "PCI_BUS_ID";
    if (process.env.INTELLIGENCE_GPU_UUID) {
      env.CUDA_VISIBLE_DEVICES = process.env.INTELLIGENCE_GPU_UUID;
    }

    // Disable llama.cpp auto-fit memory probing (adds ~70s to startup). Set via env
    // so builds without --fit ignore it instead of erroring. See LLAMA_ARG_FIT.
    env.LLAMA_ARG_FIT = process.env.LLAMA_ARG_FIT || "off";

    return env;
  }

  // `sandbox` is a plan from planEngineSandbox: the launcher is spawned in the
  // engine's place and becomes it after the handshake.
  _startWithBinary(binaryPath, args, env, timeoutMs, signal, sandbox = null) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      debugLogger.debug("Spawning llama-server", {
        binary: binaryPath,
        port: this.port,
        args,
        sandboxed: Boolean(sandbox),
      });

      this.process = sandbox
        ? spawn(sandbox.launcher, launcherArgs(sandbox, binaryPath, args), {
            stdio: ["ignore", "pipe", "pipe", "pipe"],
            cwd: sandbox.params.WORK,
            env: sandboxedEnv(env),
            detached: true,
          })
        : spawn(binaryPath, args, {
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            cwd: getSafeTempDir(),
            env,
            detached: process.platform !== "win32",
          });
      const child = this.process;
      const closed = new Promise((done) => child.once("close", done));
      sidecarPidFile.write("llama", this.process.pid);

      const stderrOutput = new BoundedOutput();
      let exitCode = null;
      let exitSignal = null;
      let settled = false;

      const settle = (fn) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        fn();
      };

      const onAbort = () => {
        settle(() =>
          reject(
            Object.assign(new Error("Model load test canceled."), { code: "MODEL_TEST_CANCELED" })
          )
        );
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      this.process.stdout.on("data", (data) => {
        debugLogger.debug("llama-server stdout", { data: data.toString().trim() });
      });

      this.process.stderr.on("data", (data) => {
        stderrOutput.append(data);
        debugLogger.debug("llama-server stderr", { data: data.toString().trim() });
      });

      this.process.on("error", (error) => {
        debugLogger.error("llama-server process error", { error: error.message });
        this.ready = false;
        settle(() => reject(new Error(`Failed to spawn llama-server: ${error.message}`)));
      });

      const launchSocketDir = this.socketDir;
      this.process.on("close", (code, signal) => {
        exitCode = code;
        exitSignal = signal;
        debugLogger.debug("llama-server process exited", { code, signal });
        this.ready = false;
        this.process = null;
        this.sandbox = null;
        this.stopHealthCheck();
        sidecarPidFile.clear("llama");
        // Only this launch's directory, and only while no newer launch replaced it.
        if (launchSocketDir && this.socketDir === launchSocketDir) this._closeSocket();
      });

      const getProcessInfo = () => ({ stderr: stderrOutput.toString(), exitCode, exitSignal });

      const startTime = Date.now();
      let pollCount = 0;

      const poll = async () => {
        if (settled) return;

        if (!this.process || this.process.killed) {
          const info = getProcessInfo();
          const signal = info.exitSignal;
          const diagParts = [];
          if (signal) diagParts.push(`signal: ${signal}`);
          else if (info.exitCode !== null && info.exitCode !== undefined)
            diagParts.push(`exit code: ${info.exitCode}`);
          const oomHint =
            signal === "SIGKILL"
              ? " — the process was killed by the OS, likely due to insufficient memory. Try a smaller/more quantized model, or reduce the context size."
              : "";
          const stderr = info.stderr ? info.stderr.trim().slice(-800) : "";
          const diagStr = diagParts.length ? ` (${diagParts.join(", ")})` : "";
          settle(() =>
            reject(
              new Error(
                `llama-server process died during startup${diagStr}${oomHint}${stderr ? `\nProcess output: ${stderr}` : ""}`
              )
            )
          );
          return;
        }

        pollCount++;
        if (await this.checkHealth()) {
          this.ready = true;
          debugLogger.debug("llama-server ready", {
            startupTimeMs: Date.now() - startTime,
            pollCount,
          });
          settle(() => resolve());
          return;
        }

        if (Date.now() - startTime >= timeoutMs) {
          settle(() => reject(new Error(`llama-server failed to start within ${timeoutMs}ms`)));
          return;
        }

        setTimeout(poll, STARTUP_POLL_INTERVAL_MS);
      };

      if (!sandbox) {
        poll();
        return;
      }
      completeHandshake(child, { check: sandbox.check, running: sandbox.running, signal }).then(
        () => {
          debugLogger.debug("llama-server running inside its sandbox");
          poll();
        },
        async (error) => {
          killProcess(child, "SIGKILL");
          await closed;
          const output = stderrOutput.toString().trim().slice(-300);
          if (output) error.message += ` (${output})`;
          settle(() => reject(error));
        }
      );
    });
  }

  async _killCurrentProcess() {
    if (!this.process) return;

    this.stopHealthCheck();

    try {
      killProcess(this.process, "SIGTERM");
      await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          if (this.process) killProcess(this.process, "SIGKILL");
          resolve();
        }, 5000);

        if (this.process) {
          this.process.once("close", () => {
            clearTimeout(timeout);
            resolve();
          });
        } else {
          clearTimeout(timeout);
          resolve();
        }
      });
    } catch (error) {
      debugLogger.error("Error killing llama-server process", { error: error.message });
    }

    this.process = null;
    this.ready = false;
  }

  // Null when the server has neither a socket nor a port (stopped or crashed):
  // a request then must not go anywhere, least of all to the default port 80.
  _requestTarget() {
    if (this.socketPath) return { socketPath: this.socketPath };
    return this.port ? { hostname: "127.0.0.1", port: this.port } : null;
  }

  _closeSocket() {
    removeEngineSocket(this.socketDir);
    this.socketDir = null;
    this.socketPath = null;
  }

  checkHealth() {
    const target = this._requestTarget();
    if (!target) return Promise.resolve(false);
    return new Promise((resolve) => {
      const req = http.request(
        {
          ...target,
          path: "/health",
          method: "GET",
          timeout: HEALTH_CHECK_TIMEOUT_MS,
        },
        (res) => {
          resolve(res.statusCode === 200);
          res.resume();
        }
      );

      req.on("error", () => resolve(false));
      req.on("timeout", () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    });
  }

  startHealthCheck() {
    this.stopHealthCheck();
    this.healthCheckFailures = 0;
    this.healthCheckInterval = setInterval(async () => {
      try {
        if (!this.process) {
          this.stopHealthCheck();
          return;
        }
        if (await this.checkHealth()) {
          this.healthCheckFailures = 0;
        } else {
          this.healthCheckFailures++;
          if (this.healthCheckFailures >= HEALTH_CHECK_FAILURE_THRESHOLD) {
            debugLogger.warn("llama-server health check failed", {
              consecutiveFailures: this.healthCheckFailures,
            });
            this.ready = false;
          }
        }
      } catch (err) {
        debugLogger.error("Health check error", { error: err.message });
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  stopHealthCheck() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  resetIdleTimer() {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      debugLogger.info("llama-server idle timeout reached, stopping to free VRAM", {
        timeoutMs: IDLE_TIMEOUT_MS,
        model: this.modelPath ? path.basename(this.modelPath) : null,
      });
      this.stop();
    }, IDLE_TIMEOUT_MS);
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /**
   * Small JSON round-trip against the running server.
   *
   * Resolves null on any failure rather than rejecting: these calls exist to
   * make a decision more precise, so a broken one must degrade to the estimate
   * and never fail the user's request.
   */
  _requestJson(path, body = null, timeoutMs = PREFLIGHT_TIMEOUT_MS, execution) {
    execution?.assertLive();
    const target = this._requestTarget();
    if (!target) return Promise.resolve(null);
    return new Promise((resolve) => {
      const payload = body === null ? null : JSON.stringify(body);
      const req = http.request(
        {
          ...target,
          path,
          method: payload === null ? "GET" : "POST",
          headers: payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {},
          timeout: timeoutMs,
          ...(execution ? { signal: execution.signal } : {}),
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            if (res.statusCode !== 200) return resolve(null);
            try {
              resolve(JSON.parse(data));
            } catch {
              resolve(null);
            }
          });
        }
      );

      req.on("error", () => resolve(null));
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  /**
   * The context window actually in force, which is not always what we asked
   * for: a concurrent caller can join an in-flight start that used a smaller
   * size. Returns null when it cannot be read.
   */
  async usableContextSize(execution) {
    if (!this.ready || !this.process) return null;
    const props = await this._requestJson("/props", null, PREFLIGHT_TIMEOUT_MS, execution);
    const contextSize = props?.default_generation_settings?.n_ctx;
    return Number.isFinite(contextSize) && contextSize > 0 ? contextSize : null;
  }

  /**
   * Exact token count for the prompt as the server will actually see it, chat
   * template included. Roughly 15 ms for an 85 KB prompt, which is cheap
   * enough to make the difference between a right-sized window and a 400.
   */
  async countPromptTokens(messages, options = {}) {
    if (!this.ready || !this.process) return null;

    const payload = { messages };
    // Must mirror inference() exactly, or we would price a different prompt
    // than the one we go on to send.
    if (options.disableThinking !== false) {
      payload.chat_template_kwargs = { enable_thinking: false };
    }

    const templated = options.rawPrompt
      ? { prompt: options.rawPrompt }
      : await this._requestJson(
          "/apply-template",
          payload,
          PREFLIGHT_TIMEOUT_MS,
          options.execution
        );
    if (typeof templated?.prompt !== "string") return null;

    options.execution?.assertLive();
    const tokenized = await this._requestJson(
      "/tokenize",
      { content: templated.prompt },
      PREFLIGHT_TIMEOUT_MS,
      options.execution
    );
    return Array.isArray(tokenized?.tokens) ? tokenized.tokens.length : null;
  }

  async inference(messages, options = {}) {
    options.signal?.throwIfAborted();
    const target = this._requestTarget();
    if (!this.ready || !this.process || !target) {
      throw new Error("llama-server is not running");
    }

    this.clearIdleTimer();

    const { rawPrompt } = options;
    const requestBody = {
      ...(rawPrompt ? { prompt: rawPrompt, stop: ["<|im_end|>"] } : { messages }),
      ...(options.sampling && {
        top_k: options.sampling.top_k,
        repeat_penalty: options.sampling.repeat_penalty,
      }),
      temperature: options.temperature ?? 0.7,
      max_tokens: options.max_tokens ?? 512,
      stream: false,
    };

    // Without this, Qwen chat templates think into `reasoning_content` first
    // and can spend the whole budget there. Non-Qwen templates ignore it.
    const suppressThinking = options.disableThinking !== false;
    if (suppressThinking && !rawPrompt) {
      requestBody.chat_template_kwargs = { enable_thinking: false };
    }

    const body = JSON.stringify(requestBody);

    return new Promise((resolve, reject) => {
      const startTime = Date.now();

      const req = http.request(
        {
          ...target,
          path: rawPrompt ? "/v1/completions" : "/v1/chat/completions",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          timeout: 300000,
          ...(options.signal ? { signal: options.signal } : {}),
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            debugLogger.debug("llama-server inference completed", {
              statusCode: res.statusCode,
              elapsed: Date.now() - startTime,
            });

            if (res.statusCode !== 200) {
              reject(buildResponseError(res.statusCode, data, options.privateText));
              return;
            }

            try {
              const response = JSON.parse(data);
              const choice = response.choices?.[0];
              const message = rawPrompt ? { content: choice?.text } : choice?.message;
              const truncated = ["length", "max_tokens"].includes(choice?.finish_reason);
              // A cut-off reply with no content spent its whole budget reasoning
              // (#2187): there is no answer to return, whichever field the
              // reasoning sits in. Lenient callers still accept a partial answer.
              if (truncated && (options.requireCompleteOutput || !message?.content?.trim())) {
                // The renderer maps the code to the cleanup toast's wording (#2091).
                const error = new Error("Model output was truncated");
                error.code = "OUTPUT_TRUNCATED";
                reject(error);
                return;
              }
              // Some builds still route a suppressed-thinking answer into
              // `reasoning_content` (#809). With thinking on, that field is the
              // reasoning itself, which must never stand in for the answer.
              const text =
                message?.content || (suppressThinking && message?.reasoning_content) || "";
              resolve(text.trim());
            } catch (e) {
              reject(
                new Error(
                  options.privateText
                    ? "Failed to parse llama-server response."
                    : `Failed to parse llama-server response: ${e.message}`
                )
              );
            }
          });
        }
      );

      req.on("error", (error) => {
        reject(new Error(`llama-server request failed: ${error.message}`));
      });
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("llama-server request timed out"));
      });

      req.write(body);
      req.end();
    }).finally(() => this.resetIdleTimer());
  }

  async stop() {
    this.stopRequests++;
    this.clearIdleTimer();
    this.stopHealthCheck();

    if (!this.process) {
      this.ready = false;
      this.contextSize = null;
      this._closeSocket();
      return;
    }

    debugLogger.debug("Stopping llama-server");

    try {
      killProcess(this.process, "SIGTERM");

      await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          if (this.process) {
            killProcess(this.process, "SIGKILL");
          }
          resolve();
        }, 5000);

        if (this.process) {
          this.process.once("close", () => {
            clearTimeout(timeout);
            resolve();
          });
        } else {
          clearTimeout(timeout);
          resolve();
        }
      });
    } catch (error) {
      debugLogger.error("Error stopping llama-server", { error: error.message });
    }

    this.process = null;
    this.ready = false;
    this.port = null;
    this._closeSocket();
    this.modelPath = null;
    this.draftModelPath = null;
    this.activeDraftModelPath = null;
    this.activeBackend = null;
    this.contextSize = null;
    this.activeContextSize = null;
  }

  getStatus() {
    return {
      available: this.isAvailable(),
      running: this.ready && this.process !== null,
      port: this.port,
      transport: this.socketPath ? "unix" : "tcp",
      sandbox: this.sandbox,
      modelPath: this.modelPath,
      modelName: this.modelPath ? path.basename(this.modelPath, ".gguf") : null,
      backend: this.activeBackend,
      gpuAccelerated: this.activeBackend === "vulkan" || this.activeBackend === "metal",
    };
  }

  resetGpuDetection() {
    this.activeBackend = null;
    this.cachedServerBinaryPaths = null;
  }
}

module.exports = LlamaServerManager;
