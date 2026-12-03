const test = require("node:test");
require("./harness/inertElectron").install(test, [
  "llamaServer",
  "sidecarPidFile",
  "gpuBinaryManager",
  "downloadUtils",
]);
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const LlamaServerManager = require("../../src/helpers/llamaServer.js");
const {
  MAX_SOCKET_PATH_BYTES,
  engineSocketsSupported,
  createEngineSocket,
  removeEngineSocket,
} = require("../../src/helpers/engineSocket.js");

// --- engineSocket ---------------------------------------------------------

test("engine sockets are used on macOS only", () => {
  assert.equal(engineSocketsSupported("darwin"), true);
  assert.equal(engineSocketsSupported("linux"), false);
});

test("each launch gets a private directory holding the socket path", () => {
  const socket = createEngineSocket("llama");
  try {
    assert.ok(socket, "socket created");
    assert.equal(fs.statSync(socket.dir).mode & 0o777, 0o700);
    assert.equal(socket.dir, fs.realpathSync(socket.dir), "path is already resolved");
    assert.equal(socket.socketPath, path.join(socket.dir, "llama.sock"));
    assert.ok(!fs.existsSync(socket.socketPath), "the engine creates the socket itself");
  } finally {
    removeEngineSocket(socket?.dir);
  }
  assert.ok(!fs.existsSync(socket.dir), "removed");
});

test("a socket path over the macOS limit is refused and leaves nothing behind", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "loqui-sock-long-"));
  const deep = path.join(base, "x".repeat(MAX_SOCKET_PATH_BYTES));
  fs.mkdirSync(deep);
  try {
    assert.equal(createEngineSocket("llama", deep), null);
    assert.deepEqual(fs.readdirSync(deep), []);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a socket folder that can't be made is an error, not a reason for a loopback port", () => {
  const missing = path.join(os.tmpdir(), "loqui-sock-missing", "nowhere");
  assert.throws(() => createEngineSocket("llama", missing), /socket folder could not be made/);
});

// --- llama-server over a Unix socket ---------------------------------------

async function withSocketServer(handler, fn) {
  const socket = createEngineSocket("llama");
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(socket.socketPath, resolve));
  const manager = new LlamaServerManager();
  manager.ready = true;
  manager.process = {};
  manager.socketDir = socket.dir;
  manager.socketPath = socket.socketPath;
  try {
    await fn(manager, socket);
  } finally {
    manager.clearIdleTimer();
    await new Promise((resolve) => server.close(resolve));
    removeEngineSocket(socket.dir);
  }
}

test("the server is told to listen on the socket, with no port", () => {
  const manager = new LlamaServerManager();
  manager.socketPath = "/private/tmp/loqui-llama-x/llama.sock";
  const args = manager._buildBaseArgs("/models/m.gguf", null, {});
  assert.equal(args[args.indexOf("--host") + 1], manager.socketPath);
  assert.ok(!args.includes("--port"));
});

test("without a socket the server keeps its loopback port", () => {
  const manager = new LlamaServerManager();
  const args = manager._buildBaseArgs("/models/m.gguf", 8221, {});
  assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
  assert.equal(args[args.indexOf("--port") + 1], "8221");
});

test("health, preflight and inference all go over the socket", async () => {
  const seen = [];
  await withSocketServer(
    (req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/props")
        res.end(JSON.stringify({ default_generation_settings: { n_ctx: 8192 } }));
      else if (req.url === "/v1/chat/completions")
        res.end(JSON.stringify({ choices: [{ message: { content: " Paris " } }] }));
      else res.end("{}");
    },
    async (manager) => {
      assert.equal(await manager.checkHealth(), true);
      assert.equal(await manager.usableContextSize(), 8192);
      assert.equal(await manager.inference([{ role: "user", content: "capital?" }]), "Paris");
      assert.equal(manager.getStatus().transport, "unix");
    }
  );
  assert.deepEqual(seen, ["GET /health", "GET /props", "POST /v1/chat/completions"]);
});

test("stop() removes the socket directory", async () => {
  const socket = createEngineSocket("llama");
  const manager = new LlamaServerManager();
  manager.socketDir = socket.dir;
  manager.socketPath = socket.socketPath;
  await manager.stop();
  assert.ok(!fs.existsSync(socket.dir));
  assert.equal(manager.socketPath, null);
  assert.equal(manager.getStatus().transport, "tcp");
});

test("a crashed server removes its own socket directory, not a newer launch's", async () => {
  const crashed = createEngineSocket("llama");
  const manager = new LlamaServerManager();
  manager.socketDir = crashed.dir;
  manager.socketPath = crashed.socketPath;
  await assert.rejects(
    manager._startWithBinary("/bin/sh", ["-c", "exit 3"], process.env, 10000),
    /died during startup/
  );
  assert.ok(!fs.existsSync(crashed.dir), "own directory removed");
  assert.equal(manager.socketPath, null);

  const older = createEngineSocket("llama");
  const newer = createEngineSocket("llama");
  manager.socketDir = older.dir;
  manager.socketPath = older.socketPath;
  const exiting = manager._startWithBinary(
    "/bin/sh",
    ["-c", "sleep 0.3; exit 3"],
    process.env,
    10000
  );
  // A newer launch takes over before the old process's close event arrives.
  manager.socketDir = newer.dir;
  manager.socketPath = newer.socketPath;
  await assert.rejects(exiting);
  try {
    assert.ok(fs.existsSync(newer.dir), "newer launch's directory kept");
    assert.equal(manager.socketPath, newer.socketPath);
  } finally {
    removeEngineSocket(older.dir);
    removeEngineSocket(newer.dir);
  }
});

test("with neither a socket nor a port, no request leaves the process", async () => {
  const manager = new LlamaServerManager();
  // A crash cleared the socket while a preflight was between its two calls.
  manager.ready = true;
  manager.process = {};
  const originalRequest = http.request;
  let attempts = 0;
  http.request = (...args) => {
    attempts++;
    return originalRequest(...args);
  };
  try {
    assert.equal(manager._requestTarget(), null);
    assert.equal(await manager.checkHealth(), false);
    assert.equal(await manager._requestJson("/tokenize", { content: "private" }), null);
    await assert.rejects(manager.inference([{ role: "user", content: "private" }]), /not running/);
  } finally {
    http.request = originalRequest;
  }
  assert.equal(attempts, 0, "nothing was sent to 127.0.0.1:80");
});
