const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  validateRequest,
  validateCredentialRef,
  registerPersonalInferenceIPC,
  APP_TOOLS,
} = require("../../src/helpers/personalInference");
const request = {
  requestId: "request-1",
  provider: "openai",
  model: "example-model",
  messages: [{ role: "user", content: "test" }],
};
test("separates credentials, provider origins, and task scopes", () => {
  assert.equal(validateRequest(request).credentialRef, "openai");
  assert.throws(() => validateRequest({ ...request, apiKey: "secret" }), /never a key/);
  assert.throws(
    () => validateRequest({ ...request, credentialRef: "anthropic" }),
    /does not match/
  );
  assert.throws(
    () => validateRequest({ ...request, baseUrl: "https://unrelated.invalid" }),
    /Only custom/
  );
  assert.throws(() => validateCredentialRef("CUSTOM_ANYTHING"), /Invalid/);
  assert.equal(
    validateRequest({
      ...request,
      provider: "custom",
      baseUrl: "https://example.invalid/v1",
      inferenceScope: "noteFormatting",
    }).credentialRef,
    "custom:noteFormatting"
  );
});
test("rejects hosted services and remote endpoints masquerading as local models", () => {
  assert.throws(() => validateRequest({ ...request, provider: "openwhispr" }), /supported/);
  assert.throws(
    () =>
      validateRequest({ ...request, provider: "custom", baseUrl: "https://api.openwhispr.com/v1" }),
    /hosted/
  );
  assert.throws(
    () => validateRequest({ ...request, provider: "local", baseUrl: "https://api.example.com/v1" }),
    /loopback/
  );
  assert.equal(
    validateRequest({ ...request, provider: "local", baseUrl: "http://127.0.0.1:8080/v1" })
      .provider,
    "local"
  );
});
test("cleanup cannot request tools and assistant tools use an explicit allowlist", () => {
  const tool = { name: "search_notes", description: "Search", parameters: { type: "object" } };
  assert.throws(() => validateRequest({ ...request, tools: [tool] }), /only supports text/);
  assert.equal(
    validateRequest({ ...request, inferenceScope: "chatIntelligence", tools: [tool] }).tools.length,
    1
  );
  assert.throws(
    () =>
      validateRequest({
        ...request,
        inferenceScope: "chatIntelligence",
        tools: [{ ...tool, name: "exec_command" }],
      }),
    /registered application/
  );
});
test("the main-process tool allowlist exactly matches the application's complete tool registry", async () => {
  const { createToolRegistry } = await import("../../src/services/tools/index.ts");
  const registry = createToolRegistry({
    calendarConnected: true,
    vocabulary: {
      getDictionary: () => [],
      updateDictionary: () => {},
      getSnippets: () => [{ trigger: "example", replacement: "fixture" }],
      setSnippets: () => {},
    },
  });
  assert.deepEqual(
    [...APP_TOOLS].sort(),
    registry
      .getAll()
      .map((tool) => tool.name)
      .sort()
  );
});
test("credential status never reveals the secret and registration cleans up", async () => {
  const handlers = new Map();
  const codex = new EventEmitter();
  codex.stop = () => {};
  const ipcMain = {
    handle: (name, fn) => handlers.set(name, fn),
    removeHandler: (name) => handlers.delete(name),
  };
  let saved;
  const service = registerPersonalInferenceIPC({
    ipcMain,
    codex,
    userDataPath: "/tmp",
    getCredential: async () => "fixture-secret",
    saveCredential: async (...args) => {
      saved = args;
    },
  });
  assert.deepEqual(await handlers.get("personal-inference:credential-status")({}, "openai"), {
    configured: true,
  });
  assert.deepEqual(
    await handlers.get("personal-inference:credential-save")(
      {},
      "custom:chatIntelligence",
      " new-secret "
    ),
    { configured: true }
  );
  assert.deepEqual(saved, ["custom:chatIntelligence", "new-secret"]);
  service.dispose();
  assert.equal(handlers.size, 0);
});

// change-driving Task2: provider admission waits for source migration; default seam preserves old callers.
test("inference admission waits for startup source migration before reading settings or dispatching", async () => {
  const handlers = new Map();
  let admit;
  const gate = new Promise((resolve) => {
    admit = resolve;
  });
  const touched = [];
  const codex = new EventEmitter();
  codex.status = async () => {
    touched.push("provider");
    return { available: true };
  };
  codex.stop = () => {};
  const registered = registerPersonalInferenceIPC({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler() {} },
    userDataPath: "/fixture-never-read",
    codex,
    waitForAdmission: () => gate,
    getCredential: async () => {
      touched.push("credential");
      return "";
    },
    getEnterpriseConfig: async () => {
      touched.push("enterprise");
      return { vertexAuthSource: "adc", vertexProject: "fixture-project" };
    },
  });
  const reading = handlers.get("personal-inference:credential-status")({}, "vertex");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(touched, []);
  admit();
  assert.deepEqual(await reading, { configured: true });
  assert.deepEqual(touched, ["enterprise", "credential"]);
  registered.dispose();
});

test("passive Codex model IPC calls only the cached snapshot reader", async () => {
  const handlers = new Map();
  const codex = new EventEmitter();
  const calls = [];
  codex.stop = () => {};
  codex.modelCatalog = () => {
    calls.push("cache");
    return { connected: true, data: [{ model: "ack-fixture", isDefault: true }] };
  };
  for (const method of ["start", "status", "models", "login"])
    codex[method] = () => {
      throw new Error(`automatic ${method}`);
    };
  const service = registerPersonalInferenceIPC({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    codex,
    userDataPath: "/fixture-unused",
  });
  const sender = new EventEmitter();
  sender.isDestroyed = () => false;
  const notifications = [];
  sender.send = (channel, event) => notifications.push([channel, event.type, event.method]);
  assert.deepEqual(await handlers.get("personal-inference:codex-model-catalog")({ sender }), {
    connected: true,
    data: [{ model: "ack-fixture", isDefault: true }],
  });
  assert.deepEqual(calls, ["cache"]);
  codex.emit("notification", { method: "account/updated" });
  assert.deepEqual(notifications, [["personal-inference:event", "account", "account/updated"]]);
  sender.emit("destroyed");
  codex.emit("notification", { method: "account/updated" });
  assert.equal(notifications.length, 1);
  service.dispose();
});

test("Codex diagnostics accept no command or path from the renderer", async () => {
  const handlers = new Map();
  const codex = new EventEmitter();
  codex.stop = () => {};
  codex.diagnostics = (...args) => {
    assert.deepEqual(args, []);
    return { outcome: "missing" };
  };
  const service = registerPersonalInferenceIPC({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    codex,
    userDataPath: "/fixture-unused",
  });
  const diagnose = handlers.get("personal-inference:codex-diagnostics");
  assert.deepEqual(await diagnose({}, { executable: "/not/allowed" }), { outcome: "missing" });
  service.dispose();
  assert.equal(handlers.has("personal-inference:codex-diagnostics"), false);
});

test("manual Codex paths can come only from the native picker, never from IPC input", async () => {
  const handlers = new Map();
  const codex = new EventEmitter();
  const sender = {};
  const seen = [];
  codex.stop = () => {};
  codex.changeCli = async (picker) => seen.push(picker ? await picker() : "reset");
  const service = registerPersonalInferenceIPC({
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      removeHandler: (name) => handlers.delete(name),
    },
    codex,
    pickCodexCli: async (owner) => {
      assert.equal(owner, sender);
      return "/picked/codex";
    },
    userDataPath: "/fixture-unused",
  });
  await handlers.get("personal-inference:codex-choose-cli")({ sender }, "/injected/codex");
  await handlers.get("personal-inference:codex-reset-cli")({ sender }, "/injected/codex");
  assert.deepEqual(seen, ["/picked/codex", "reset"]);
  service.dispose();
});
