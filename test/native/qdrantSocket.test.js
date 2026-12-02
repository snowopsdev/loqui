// Starts the Qdrant that scripts/build-qdrant.js installed in resources/bin
// with service.unix_socket_path set and gRPC off, and checks that it holds no
// TCP listener and stores and finds vectors through the socket. It also checks
// that Qdrant refuses a socket path that already exists and leaves it alone.
// It checks where the server listens, not egress isolation. It also runs
// Qdrant inside its sandbox (resources/sandbox/qdrant.sb), started through the
// handshake as the app does, which needs the launcher and check that
// prepare-platform builds.
//
// macOS only. Opt in with LOQUI_QDRANT_SOCKET_TEST=1 after the build.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { planEngineSandbox, runHandshake, spawnEngine } = require("../../src/helpers/engineSandbox");

const ENABLED = process.env.LOQUI_QDRANT_SOCKET_TEST === "1";
const ROOT = path.join(__dirname, "..", "..");
const BINARY = path.join(ROOT, "resources", "bin", "qdrant-darwin-arm64");
const SKIP =
  (!ENABLED && "set LOQUI_QDRANT_SOCKET_TEST=1 to start the native server") ||
  (process.platform !== "darwin" && "Qdrant is built from source on macOS only");

function request(socketPath, method, requestPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        method,
        path: requestPath,
        headers: payload ? { "Content-Type": "application/json" } : {},
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text }));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function call(socketPath, method, requestPath, body) {
  const { status, text } = await request(socketPath, method, requestPath, body);
  assert.equal(status, 200, `${method} ${requestPath}: ${text.slice(0, 300)}`);
  return JSON.parse(text).result;
}

function tcpListeners(pid) {
  try {
    return execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.startsWith("n"));
  } catch (error) {
    if (error.status === 1) return []; // lsof exits 1 when nothing matches
    throw error;
  }
}

// A config like the one qdrantManager writes, with the REST API on a socket
// and gRPC off. The TCP port is set so a binary that ignores the socket
// option would visibly listen on it. `sandbox` is a plan from
// planEngineSandbox, or null to start Qdrant directly.
function startQdrant(t, dir, socketPath, { storageDir = dir, sandbox = null } = {}) {
  const configPath = path.join(dir, "config.yaml");
  fs.writeFileSync(
    configPath,
    [
      "storage:",
      `  storage_path: ${JSON.stringify(path.join(storageDir, "storage"))}`,
      `  snapshots_path: ${JSON.stringify(path.join(storageDir, "snapshots"))}`,
      "service:",
      "  host: 127.0.0.1",
      "  http_port: 6399",
      "  grpc_port: null",
      `  unix_socket_path: ${JSON.stringify(socketPath)}`,
      "telemetry_disabled: true",
      "log_level: INFO",
      "",
    ].join("\n")
  );
  const child = spawnEngine(sandbox, BINARY, ["--disable-telemetry", "--config-path", configPath], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { child, output: "" };
  child.stdout.on("data", (data) => (state.output += data));
  child.stderr.on("data", (data) => (state.output += data));
  state.exited = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      await state.exited;
      clearTimeout(timer);
    }
  });
  return state;
}

async function waitForReady(socketPath, state) {
  for (let i = 0; i < 300; i++) {
    if (state.child.exitCode !== null) {
      throw new Error(`qdrant exited (${state.child.exitCode}): ${state.output.slice(-800)}`);
    }
    try {
      if ((await request(socketPath, "GET", "/readyz")).status === 200) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`qdrant never became ready: ${state.output.slice(-800)}`);
}

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "qdrant-unix-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test(
  "the built Qdrant can serve its REST API on a Unix socket alone",
  { skip: SKIP, timeout: 120000 },
  async (t) => {
    assert.ok(fs.existsSync(BINARY), `${BINARY} is missing; run scripts/build-qdrant.js`);
    const dir = tempDir(t);
    const socket = path.join(dir, "q.sock");
    const state = startQdrant(t, dir, socket);
    await waitForReady(socket, state);
    assert.ok(fs.statSync(socket).isSocket());
    const listeners = tcpListeners(state.child.pid);
    t.diagnostic(`pid ${state.child.pid} TCP listeners: ${JSON.stringify(listeners)}`);
    assert.deepEqual(listeners, []);

    await call(socket, "PUT", "/collections/notes", {
      vectors: { size: 4, distance: "Cosine" },
    });
    await call(socket, "PUT", "/collections/notes/points?wait=true", {
      points: [
        { id: 1, vector: [1, 0, 0, 0], payload: { title: "one" } },
        { id: 2, vector: [0, 1, 0, 0], payload: { title: "two" } },
        { id: 3, vector: [0, 0, 1, 0], payload: { title: "three" } },
      ],
    });
    const { points } = await call(socket, "POST", "/collections/notes/points/query", {
      query: [0.1, 0.9, 0.1, 0],
      limit: 2,
      with_payload: true,
    });
    t.diagnostic(`query: ${JSON.stringify(points.map(({ id, score }) => [id, score]))}`);
    assert.equal(points[0].id, 2);
    assert.equal(points[0].payload.title, "two");
  }
);

test(
  "the built Qdrant refuses a socket path that already exists and leaves it in place",
  { skip: SKIP, timeout: 60000 },
  async (t) => {
    const dir = tempDir(t);
    const existing = path.join(dir, "taken.sock");
    fs.writeFileSync(existing, "not Qdrant's");
    const state = startQdrant(t, dir, existing);
    let timer;
    const code = await Promise.race([
      state.exited,
      new Promise((resolve) => (timer = setTimeout(() => resolve("still running"), 30000))),
    ]);
    clearTimeout(timer);
    t.diagnostic(`exit: ${code}`);
    assert.notEqual(code, "still running");
    assert.match(state.output, /already exists; refusing to replace it/);
    assert.equal(fs.readFileSync(existing, "utf8"), "not Qdrant's");
  }
);

test(
  "the built Qdrant works on its Unix socket inside its sandbox",
  {
    skip: SKIP,
    timeout: 120000,
  },
  async (t) => {
    const dir = tempDir(t);
    const storageDir = tempDir(t);
    const socket = path.join(dir, "q.sock");
    const plan = planEngineSandbox({
      engine: "qdrant",
      binaryPath: BINARY,
      files: { STORAGE: storageDir },
      workDir: dir,
      socketPath: socket,
    });
    assert.equal(plan.reason, undefined, plan.reason);
    const state = startQdrant(t, dir, socket, { storageDir, sandbox: plan });

    // Main checked the sandbox before Qdrant ran.
    await runHandshake(state.child, plan, { output: () => state.output });
    await waitForReady(socket, state);
    const report = execFileSync(plan.check, [String(state.child.pid)], { encoding: "utf8" });
    t.diagnostic(`macos-sandbox-check: ${report.trim().split("\n").join(" ")}`);
    assert.match(report, /^sandboxed=yes$/m);
    assert.deepEqual(tcpListeners(state.child.pid), []);

    await call(socket, "PUT", "/collections/notes", {
      vectors: { size: 4, distance: "Cosine" },
    });
    await call(socket, "PUT", "/collections/notes/points?wait=true", {
      points: [
        { id: 1, vector: [1, 0, 0, 0], payload: { space_id: 1 } },
        { id: 2, vector: [0, 1, 0, 0], payload: { space_id: 2 } },
      ],
    });
    const { points } = await call(socket, "POST", "/collections/notes/points/query", {
      query: [0.9, 0.1, 0, 0],
      limit: 1,
      filter: { must: [{ key: "space_id", match: { value: 2 } }] },
    });
    assert.equal(points[0].id, 2);
    await call(socket, "POST", "/collections/notes/points/delete?wait=true", { points: [2] });
    // What Qdrant wrote is in the storage the sandbox gave it.
    assert.ok(fs.existsSync(path.join(storageDir, "storage", "collections", "notes")));
  }
);
