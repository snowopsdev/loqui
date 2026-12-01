const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const { registerPersonalInferenceIPC } = require("../../src/helpers/personalInference");
const {
  createEngineSocket,
  createSocketFetch,
  removeEngineSocket,
} = require("../../src/helpers/engineSocket");

// An OpenAI-compatible server that listens only on a Unix socket, the way
// llama-server does on macOS, streaming its reply as server-sent events.
async function socketServer(t, onRequest) {
  const socket = createEngineSocket("llama");
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      onRequest({ method: req.method, url: req.url, body: body && JSON.parse(body) });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish = null) =>
        `data: ${JSON.stringify({
          id: "c1",
          object: "chat.completion.chunk",
          created: 0,
          model: "local",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      res.write(chunk({ role: "assistant", content: "Par" }));
      res.write(chunk({ content: "is" }));
      res.end(`${chunk({}, "stop")}data: [DONE]\n\n`);
    });
  });
  await new Promise((resolve) => server.listen(socket.socketPath, resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    removeEngineSocket(socket.dir);
  });
  return socket;
}

test("local streaming reaches a socket-only llama-server through main", async (t) => {
  const seen = [];
  const socket = await socketServer(t, (r) => seen.push(r));
  const handlers = new Map();
  const emitted = [];
  const sender = new EventEmitter();
  sender.id = 1;
  sender.isDestroyed = () => false;
  sender.send = (_channel, payload) => emitted.push(payload);
  const codex = new EventEmitter();
  codex.stop = () => {};
  const service = registerPersonalInferenceIPC({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    userDataPath: "/tmp/unused",
    codex,
    getCredential: async () => "",
    saveCredential: async () => {},
    localSocketPath: () => socket.socketPath,
  });
  t.after(() => service.dispose());

  await handlers.get("personal-inference:text-stream")(
    { sender },
    {
      requestId: "local-1",
      provider: "local",
      model: "local-model",
      // What the renderer sends when the server reported no port.
      baseUrl: "http://127.0.0.1/v1",
      inferenceScope: "chatIntelligence",
      messages: [{ role: "user", content: "Capital of France?" }],
    }
  );

  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].url, "/v1/chat/completions");
  assert.equal(seen[0].body.stream, true);
  const text = emitted
    .filter((e) => e.type === "chunk" && e.chunk.type === "content")
    .map((e) => e.chunk.text)
    .join("");
  assert.equal(text, "Paris");
  assert.equal(emitted.at(-1).type, "end");
  assert.equal(
    emitted.some((e) => e.type === "error"),
    false
  );
});

test("the socket fetch cancels with its signal and refuses when no server runs", async (t) => {
  const socket = await socketServer(t, () => {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      createSocketFetch(() => socket.socketPath)("http://127.0.0.1/v1/models", {
        signal: controller.signal,
      }),
    { name: "AbortError" }
  );
  await assert.rejects(
    () => createSocketFetch(() => null)("http://127.0.0.1/v1/models"),
    /not running/
  );
});

test("a portless local request fails closed once the socket server is gone", async (t) => {
  const handlers = new Map();
  const emitted = [];
  const tcpFetches = [];
  const sender = new EventEmitter();
  sender.id = 1;
  sender.isDestroyed = () => false;
  sender.send = (_channel, payload) => emitted.push(payload);
  const codex = new EventEmitter();
  codex.stop = () => {};
  const service = registerPersonalInferenceIPC({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    userDataPath: "/tmp/unused",
    codex,
    getCredential: async () => "",
    saveCredential: async () => {},
    fetchImpl: async (...args) => {
      tcpFetches.push(args);
      throw new Error("must not reach TCP");
    },
    // The server stopped between llamaServerStart and this request.
    localSocketPath: () => null,
  });
  t.after(() => service.dispose());

  await handlers.get("personal-inference:text-stream")(
    { sender },
    {
      requestId: "local-2",
      provider: "local",
      model: "local-model",
      baseUrl: "http://127.0.0.1/v1",
      inferenceScope: "chatIntelligence",
      messages: [{ role: "user", content: "private words" }],
    }
  );

  assert.equal(tcpFetches.length, 0, "nothing went to 127.0.0.1:80");
  const error = emitted.find((e) => e.type === "error");
  assert.match(error?.error || "", /not running/);
});
