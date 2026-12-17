const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const fs = require("node:fs/promises");
const { existsSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  CodexAppServer,
  supportedVersion,
  RESTRICTED_CONFIG,
} = require("../../src/helpers/codexAppServer");
const fixture = require("../fixtures/codex-app-server-0.154.json");

async function setup(t, opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "whispr-codex-test-"));
  const sent = [];
  let spawnOptions;
  let verification;
  let probe;
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const emit = (message) => child.stdout.write(JSON.stringify(message) + "\n");
  child.kill = () => child.emit("exit", 0);
  child.stdin = new Writable({
    write(bytes, _encoding, callback) {
      const message = JSON.parse(bytes.toString());
      sent.push(message);
      callback();
      if (!message.method || !message.id) return;
      let result = {};
      switch (message.method) {
        case "initialize":
          result = fixture.initialize;
          break;
        case "account/read":
          result = opts.account || fixture.account;
          break;
        case "model/list":
          result = fixture.models;
          break;
        case "account/rateLimits/read":
          result = fixture.limits;
          break;
        case "account/login/start":
          result = {
            loginId: "login-1",
            type: "chatgpt",
            authUrl: "https://auth.openai.com/authorize",
          };
          break;
        case "thread/start":
          result = {
            thread: { id: "thread-1" },
            model: message.params.model,
            modelProvider: "openai",
          };
          break;
        case "turn/start":
          result = { turn: { id: "turn-1", status: "inProgress" } };
          break;
      }
      queueMicrotask(() => {
        emit({ id: message.id, result });
        if (message.method === "turn/start") {
          opts.onTurnStart?.();
          if (opts.tool) emit(fixture.dynamicTool);
          if (!opts.hang) {
            emit({
              method: "item/agentMessage/delta",
              params: { threadId: "thread-1", turnId: "turn-1", delta: "Hello " },
            });
            emit({
              method: "item/agentMessage/delta",
              params: { threadId: "thread-1", turnId: "turn-1", delta: "world." },
            });
            emit({
              method: "turn/completed",
              params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } },
            });
          }
        }
      });
    },
  });
  const server = new CodexAppServer({
    userDataPath: dir,
    env: {
      PATH: process.env.PATH,
      OPENAI_API_KEY: "fixture-key-not-to-forward",
      GITHUB_TOKEN: "fixture-token-not-for-probes",
      CODEX_HOME: "/do-not-inherit",
      ...opts.env,
    },
    homeDir: opts.homeDir || dir,
    resolveExecutable: async () => "/verified/codex",
    verifyRelease: async (options) => {
      verification = options;
      if (opts.verificationError) throw opts.verificationError;
    },
    runFile: async (executable, args, options) => {
      probe = { executable, args, ...options };
      return { stdout: opts.version || fixture.version };
    },
    spawnProcess: (executable, args, options) => {
      spawnOptions = { executable, args, ...options };
      return child;
    },
    timeoutMs: 1000,
    stopTimeoutMs: opts.stopTimeoutMs,
  });
  t.after(async () => {
    server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    server,
    sent,
    emit,
    child,
    spawnOptions: () => spawnOptions,
    verification: () => verification,
    probe: () => probe,
  };
}

test("Codex accepts stable versions at the minimum and beyond, including future major releases", () => {
  for (const version of [
    "0.154.0",
    "0.154.1",
    "0.155.1",
    "0.156.0",
    "0.157.0",
    "0.200.0",
    "1.0.0",
    "10.1.2",
  ])
    assert.equal(supportedVersion(`codex-cli ${version}`), true, version);
  for (const output of [
    "codex-cli 0.153.99",
    "codex-cli 0.15.4",
    "codex-cli 0.157.0-alpha.1",
    "codex-cli 0.157.0+custom",
    "other-cli 0.157.0",
    "0.157.0",
    "codex-cli 00.157.0",
    "codex-cli 0.157.0\ncustom build",
    "unexpected",
  ])
    assert.equal(supportedVersion(output), false, output);
});
test("isolates auth/config, never forwards provider keys, and disables native tools", async (t) => {
  const { server, spawnOptions, sent, verification, probe } = await setup(t);
  assert.equal((await server.status()).account.type, "chatgpt");
  assert.equal(probe().env.OPENAI_API_KEY, undefined);
  assert.equal(probe().env.GITHUB_TOKEN, undefined);
  assert.equal(probe().env.CODEX_HOME, spawnOptions().env.CODEX_HOME);
  assert.equal(probe().cwd, spawnOptions().cwd);
  assert.equal(verification().executable, probe().executable);
  assert.equal(verification().executable, spawnOptions().executable);
  assert.equal(spawnOptions().env.OPENAI_API_KEY, undefined);
  assert.ok(spawnOptions().env.CODEX_HOME.endsWith("/codex"));
  assert.equal(RESTRICTED_CONFIG["features.shell_tool"], false);
  assert.equal(RESTRICTED_CONFIG["features.shell_snapshot"], false);
  assert.equal(RESTRICTED_CONFIG["features.view_image"], false);
  assert.equal(RESTRICTED_CONFIG["features.skip_host_skill_discovery"], true);
  assert.equal(RESTRICTED_CONFIG["features.hooks"], false);
  assert.equal(RESTRICTED_CONFIG["features.apps"], false);
  assert.ok(sent.find((m) => m.method === "initialize").params.capabilities.experimentalApi);
  assert.equal((await server.models()).data[0].model, "fixture-model");
  assert.equal((await server.rateLimits()).rateLimits.primary.usedPercent, 15);
});
test("streams and joins delta output with text-only cleanup isolation", async (t) => {
  const { server, sent } = await setup(t);
  const deltas = [];
  const result = await server.generate({
    model: "fixture-model",
    messages: [{ role: "user", content: "hello world" }],
    onText: (text) => deltas.push(text),
  });
  assert.equal(result, "Hello world.");
  assert.deepEqual(deltas, ["Hello ", "world."]);
  const thread = sent.find((m) => m.method === "thread/start").params;
  assert.deepEqual(thread.environments, []);
  assert.deepEqual(thread.dynamicTools, []);
  assert.equal(thread.ephemeral, true);
  assert.equal(thread.allowProviderModelFallback, false);
});
test("refuses API-key accounts and unavailable CLI versions without starting a turn", async (t) => {
  const { server, sent } = await setup(t, { account: { account: { type: "apiKey" } } });
  await assert.rejects(server.generate({ model: "fixture-model", messages: [] }), {
    code: "CODEX_LOGIN_REQUIRED",
  });
  assert.equal(
    sent.some((m) => m.method === "turn/start"),
    false
  );
  const incompatible = await setup(t, { version: "codex-cli 0.153.0" });
  assert.equal((await incompatible.server.status()).code, "CODEX_VERSION");
  assert.equal(incompatible.spawnOptions(), undefined);
  assert.equal(incompatible.verification(), undefined);
});

test("new official releases can list models and complete a text turn", async (t) => {
  const { server, verification } = await setup(t, { version: "codex-cli 0.157.0" });
  assert.equal((await server.models()).data[0].model, "fixture-model");
  assert.equal(verification().version, "0.157.0");
  assert.equal(await server.generate({ model: "fixture-model", messages: [] }), "Hello world.");
});

for (const code of ["CODEX_UNVERIFIED", "CODEX_VERIFICATION_UNAVAILABLE"])
  test(`${code} blocks the app-server and account access, and Refresh can retry`, async (t) => {
    const { server, sent, spawnOptions } = await setup(t, {
      verificationError: Object.assign(new Error("Verification failed"), { code }),
    });
    assert.equal((await server.status()).code, code);
    await assert.rejects(server.models(), { code });
    await assert.rejects(server.login(), { code });
    assert.equal(spawnOptions(), undefined);
    assert.equal(sent.length, 0);
    server.verifyRelease = async () => {};
    assert.equal((await server.status()).available, true);
  });
test("bridges only registered dynamic tools using the 0.154 protocol", async (t) => {
  const { server, sent, emit } = await setup(t, { tool: true, hang: true });
  let called;
  const result = server.generate({
    model: "fixture-model",
    messages: [],
    tools: [
      { name: "search_notes", description: "Search local notes", parameters: { type: "object" } },
    ],
    executeTool: async (name, args) => {
      called = { name, args };
      return { notes: [] };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(called, { name: "search_notes", args: { query: "demo" } });
  assert.deepEqual(sent.find((m) => m.id === 900).result, {
    success: true,
    contentItems: [{ type: "inputText", text: '{"notes":[]}' }],
  });
  emit({
    id: 901,
    method: "item/commandExecution/requestApproval",
    params: { threadId: "thread-1" },
  });
  assert.deepEqual(sent.find((m) => m.id === 901).result, { decision: "decline" });
  emit({
    method: "turn/completed",
    params: { threadId: "thread-1", turn: { status: "completed" } },
  });
  await result;
});
test("interrupts cancellation and rejects pending requests after a process crash", async (t) => {
  const { server, sent, child } = await setup(t, { hang: true });
  const controller = new AbortController();
  const result = server.generate({
    model: "fixture-model",
    messages: [],
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  controller.abort();
  await assert.rejects(result, { code: "ABORT_ERR" });
  assert.ok(sent.some((m) => m.method === "turn/interrupt"));
  const crashed = server.generate({ model: "fixture-model", messages: [] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  child.emit("exit", 1);
  await assert.rejects(crashed, { code: "CODEX_DISCONNECTED" });
});
test("managed sign-in and cancellation never return auth tokens", async (t) => {
  const { server, sent } = await setup(t);
  assert.equal((await server.login()).loginId, "login-1");
  await server.cancelLogin("login-1");
  await server.logout();
  assert.deepEqual(sent.find((m) => m.method === "account/login/start").params, {
    type: "chatgpt",
  });
  assert.deepEqual(sent.find((m) => m.method === "account/login/cancel").params, {
    loginId: "login-1",
  });
});

test("missing CLI and expired subscription sessions produce actionable errors", async (t) => {
  const missing = await setup(t);
  missing.server.resolveExecutable = async () => {
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  };
  assert.equal((await missing.server.status()).code, "CODEX_MISSING");
  assert.equal(missing.sent.length, 0);
  const expired = await setup(t, { account: { account: null } });
  await assert.rejects(expired.server.generate({ model: "fixture-model", messages: [] }), {
    code: "CODEX_LOGIN_REQUIRED",
  });
  assert.equal(
    expired.sent.some((message) => message.method === "turn/start"),
    false
  );
});

test("exhausted subscription limits reject the turn without successful completion", async (t) => {
  const { server, emit, sent } = await setup(t, { hang: true });
  const pending = server.generate({
    model: "fixture-model",
    messages: [{ role: "user", content: "retain this input" }],
  });
  const rejected = assert.rejects(pending, /usage limit/i);
  await new Promise((resolve) => setTimeout(resolve, 15));
  emit({
    method: "turn/completed",
    params: {
      threadId: "thread-1",
      turn: {
        id: "turn-1",
        status: "failed",
        error: { message: "You have hit your usage limit.", codexErrorInfo: "usageLimitExceeded" },
      },
    },
  });
  await rejected;
  assert.equal(sent.filter((message) => message.method === "turn/start").length, 1);
  assert.equal(server.turns.size, 0);
});

test("extends the GUI PATH for native CLI discovery", async (t) => {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-discovery-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const bin = path.join(homeDir, ".local", "bin");
  const nodeBin = path.join(homeDir, ".hermes", "node", "bin");
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(nodeBin, { recursive: true });
  await fs.symlink(process.execPath, path.join(nodeBin, "node"));
  const { server, spawnOptions } = await setup(t, { homeDir, env: { PATH: "/usr/bin:/bin" } });
  let discoveryEnv;
  server.resolveExecutable = async ({ env }) => {
    discoveryEnv = env;
    return "/verified/codex";
  };
  assert.equal((await server.status()).available, true);
  assert.ok(discoveryEnv.PATH.split(path.delimiter).includes(bin));
  assert.equal(discoveryEnv.OPENAI_API_KEY, undefined);
  assert.ok(spawnOptions().env.PATH.split(path.delimiter).includes(bin));
  assert.ok(spawnOptions().env.PATH.split(path.delimiter).includes(nodeBin));
});

test("an installed CLI that fails to execute is not reported as missing", async (t) => {
  const { server } = await setup(t);
  server.runFile = async () => {
    throw Object.assign(new Error("not executable"), { code: "EACCES" });
  };
  const status = await server.status();
  assert.equal(status.code, "CODEX_PROCESS");
  assert.match(status.error, /permissions/);
});

for (const version of ["0.155.1", "0.156.0", "0.157.0"])
  test(`${version} requests and dynamic tools conform to the installed CLI schemas`, async (t) => {
    const Ajv = require("ajv");
    const ajv = new Ajv({ strict: false, allErrors: true });
    const validate = (name, value) => {
      const schema = require(`../fixtures/codex-app-server-${version}/${name}.json`);
      assert.ok(ajv.validate(schema, value), JSON.stringify(ajv.errors));
    };
    const { server, sent } = await setup(t, { version: `codex-cli ${version}`, tool: true });
    await server.login();
    assert.equal(
      await server.generate({
        model: "fixture-model",
        messages: [{ role: "user", content: "hello" }],
        tools: [
          { name: "search_notes", description: "Search notes", parameters: { type: "object" } },
        ],
        executeTool: async () => ({ notes: [] }),
      }),
      "Hello world."
    );
    for (const [method, name] of [
      ["account/login/start", "LoginAccountParams"],
      ["thread/start", "ThreadStartParams"],
      ["turn/start", "TurnStartParams"],
    ])
      validate(
        name,
        JSON.parse(JSON.stringify(sent.find((message) => message.method === method).params))
      );
    validate("DynamicToolCallParams", fixture.dynamicTool.params);
    validate("DynamicToolCallResponse", sent.find((message) => message.id === 900).result);
    validate("AgentMessageDeltaNotification", {
      threadId: "thread-1",
      turnId: "turn-1",
      itemId: "item-1",
      delta: "Hello ",
    });
  });

test("erasing the device removes the Codex sign-in profile and stops the server", async (t) => {
  const { server, child } = await setup(t);
  assert.equal((await server.status()).account.type, "chatgpt");
  let killed = false;
  child.kill = () => {
    killed = true;
    child.emit("exit", 0);
  };
  await fs.writeFile(path.join(server.home, "auth.json"), '{"fixture":"not-a-real-token"}');
  await fs.writeFile(path.join(server.workspace, "scratch.txt"), "fixture");
  await server.erase();
  assert.equal(killed, true);
  await assert.rejects(fs.stat(server.home), { code: "ENOENT" });
  await assert.rejects(fs.stat(server.workspace), { code: "ENOENT" });
  assert.equal((await server.status()).account.type, "chatgpt", "a later request starts cleanly");
});

test("erasing a device that never used Codex is a no-op", async (t) => {
  const { server } = await setup(t);
  await server.erase();
  await server.erase();
});

test("erasing the device waits for Codex to exit before removing its profile", async (t) => {
  const { server, child } = await setup(t);
  await server.status();
  await fs.writeFile(path.join(server.home, "auth.json"), '{"fixture":"not-a-real-token"}');
  let profileAtExit;
  child.kill = () =>
    setTimeout(() => {
      profileAtExit = existsSync(path.join(server.home, "auth.json"));
      child.emit("exit", 0);
    }, 20);
  await server.erase();
  assert.equal(profileAtExit, true, "the profile is still in place while Codex is running");
  await assert.rejects(fs.stat(server.home), { code: "ENOENT" });
  await assert.rejects(fs.stat(server.workspace), { code: "ENOENT" });
});

test("a Codex process that never exits does not hang device erasure", async (t) => {
  const { server, child } = await setup(t, { stopTimeoutMs: 20 });
  await server.status();
  child.kill = () => {};
  await server.erase();
  await assert.rejects(fs.stat(server.home), { code: "ENOENT" });
});

test("passive model catalog never starts a process or reads accounts and contains only explicitly discovered models", async (t) => {
  const h = await setup(t);
  assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
  assert.equal(h.spawnOptions(), undefined);
  assert.deepEqual(h.sent, []);
  await h.server.status();
  assert.deepEqual(h.server.modelCatalog(), { connected: true, data: [] });
  const models = await h.server.models(); // existing explicit list-models action only
  const expected = models.data.map(({ model, displayName, isDefault }) => ({
    model,
    displayName,
    isDefault: isDefault === true,
  }));
  const sentBefore = h.sent.length;
  assert.deepEqual(h.server.modelCatalog(), { connected: true, data: expected });
  const copy = h.server.modelCatalog();
  copy.data[0].model = "renderer-mutation";
  assert.deepEqual(h.server.modelCatalog().data, expected);
  assert.equal(h.sent.length, sentBefore, "passive reads do not send account/read or model/list");
});

for (const invalidate of ["account-event", "logout", "login", "disconnect", "stop"]) {
  test(`acknowledged Codex catalog cannot survive ${invalidate}`, async (t) => {
    const h = await setup(t);
    await h.server.models();
    assert.ok(h.server.modelCatalog().data.length);
    if (invalidate === "account-event")
      h.server._message({ method: "account/updated", params: { authMode: "chatgpt" } });
    if (invalidate === "logout") await h.server.logout();
    if (invalidate === "login") await h.server.login();
    if (invalidate === "disconnect") h.server._disconnect(new Error("fixture disconnect"));
    if (invalidate === "stop") h.server.stop();
    assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
    if (invalidate !== "disconnect" && invalidate !== "stop") {
      await h.server.status();
      assert.deepEqual(
        h.server.modelCatalog(),
        { connected: true, data: [] },
        "status cannot repopulate models"
      );
    }
  });
}

test("account changes during explicit listing discard stale inventory, including ABA", async (t) => {
  const h = await setup(t);
  const request = h.server.request.bind(h.server);
  h.server.request = async (method, params) => {
    const result = await request(method, params);
    if (method === "model/list") {
      h.server._message({ method: "account/updated", params: {} });
      await h.server.status();
    }
    return result;
  };
  const models = await h.server.models();
  assert.deepEqual(
    models.data,
    [],
    "invalidated discovery cannot return the previous account's ids"
  );
  assert.deepEqual(h.server.modelCatalog(), { connected: true, data: [] });
});

test("changed account/read and failed explicit discovery invalidate old acknowledged models", async (t) => {
  const h = await setup(t);
  await h.server.models();
  const original = h.server.request.bind(h.server);
  h.server.request = (method, params) =>
    method === "account/read"
      ? Promise.resolve({
          account: { type: "chatgpt", email: "other@fixture.invalid", planType: "plus" },
        })
      : original(method, params);
  await h.server.status();
  assert.deepEqual(h.server.modelCatalog(), { connected: true, data: [] });
  await h.server.models();
  assert.ok(h.server.modelCatalog().data.length);
  h.server.request = async () => {
    throw new Error("explicit discovery failure");
  };
  await assert.rejects(h.server.models(), /explicit discovery failure/);
  assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
});

test("in-flight status/discovery cannot restore a catalog during or after logout", async (t) => {
  const h = await setup(t);
  await h.server.models();
  const original = h.server.request.bind(h.server);
  let release;
  h.server.request = (method, params) =>
    method === "account/logout"
      ? new Promise((resolve) => {
          release = resolve;
        })
      : original(method, params);
  const logout = h.server.logout();
  await new Promise((resolve) => setImmediate(resolve));
  await h.server.status();
  await h.server.models();
  assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
  release({});
  await logout;
  assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
});

test("a connected account without a stable reported identity never acknowledges model ownership", async (t) => {
  const h = await setup(t, { account: { account: { type: "chatgpt" } } });
  const models = await h.server.models();
  assert.deepEqual(models.data, fixture.models.data, "existing explicit discovery still works");
  assert.deepEqual(h.server.modelCatalog(), { connected: true, data: [] });
});

test("CLI diagnostics re-scan GUI installs and use the same native file as verified startup", async (t) => {
  const homeDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "loqui-gui-")));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const { server, probe, sent, verification, spawnOptions } = await setup(t, {
    homeDir,
    env: { PATH: path.join(homeDir, "gui"), CODEX_HOME: path.join(homeDir, "personal") },
  });
  const { resolveCodexExecutable } = require("../../src/helpers/codexCli");
  // Isolate system directories even on development machines with Codex installed.
  server.resolveExecutable = (opts) => {
    if (!opts.executable.startsWith(homeDir + path.sep))
      throw Object.assign(new Error("absent"), { code: "ENOENT" });
    return resolveCodexExecutable(opts);
  };
  assert.equal((await server.diagnostics()).outcome, "missing");
  assert.equal((await server.status()).code, "CODEX_MISSING");
  const wrapper = path.join(homeDir, "gui", "codex");
  await fs.mkdir(path.dirname(wrapper));
  await fs.symlink(path.join(homeDir, "removed-by-upgrade"), wrapper);
  const broken = await server.diagnostics();
  assert.equal(broken.outcome, "launcher");
  assert.equal(broken.location, "~/gui/codex");
  await fs.unlink(wrapper);
  await fs.writeFile(wrapper, "#!/bin/sh\nexit 99", { mode: 0o755 });
  assert.equal((await server.diagnostics()).outcome, "launcher");
  const bin = path.join(homeDir, ".nvm", "versions", "node", "v24.10.0", "bin");
  const native = path.join(bin, "codex");
  await fs.mkdir(bin, { recursive: true });
  await fs.writeFile(native, "\x7fELF fixture", { mode: 0o755 });
  const check = await server.diagnostics();
  assert.equal(check.outcome, "compatible");
  assert.equal(check.version, "0.154.0");
  assert.equal(check.source, "nvm");
  assert.equal(check.location, "~/.nvm/versions/node/v24.10.0/bin/codex");
  assert.ok(check.searched.includes("PATH"));
  assert.doesNotMatch(JSON.stringify(check), /loqui-gui-|fixture-key|personal/);
  assert.equal(probe().executable, native);
  assert.deepEqual(probe().args, ["--version"]);
  assert.equal(probe().env.OPENAI_API_KEY, undefined);
  assert.equal(probe().env.GITHUB_TOKEN, undefined);
  assert.notEqual(probe().env.CODEX_HOME, server.home);
  assert.equal(existsSync(probe().env.CODEX_HOME), false, "temporary profile removed");
  assert.equal(verification(), undefined);
  assert.equal(spawnOptions(), undefined);
  assert.deepEqual(sent, []);
  assert.equal((await server.status()).available, true);
  assert.equal(verification().executable, native);
  assert.equal(spawnOptions().executable, native);
});

test("a stale PATH install cannot mask a compatible CLI or bypass verification", async (t) => {
  const { server, spawnOptions, verification } = await setup(t, {
    env: { PATH: ["/outdated", "/alias", "/working"].join(path.delimiter) },
    verificationError: Object.assign(new Error("wrong hash"), { code: "CODEX_UNVERIFIED" }),
  });
  server.resolveExecutable = async ({ executable }) => executable.replace("/alias/", "/outdated/");
  const probes = [];
  server.runFile = async (file) => {
    probes.push(file);
    return { stdout: file === "/working/codex" ? fixture.version : "codex-cli 0.153.0" };
  };
  assert.equal((await server.status()).code, "CODEX_UNVERIFIED");
  assert.deepEqual(probes, ["/outdated/codex", "/working/codex"]);
  assert.equal(verification().executable, "/working/codex");
  assert.equal(spawnOptions(), undefined);
});

test("diagnostics distinguish inaccessible, broken, slow and incompatible CLIs without leaking output", async (t) => {
  const { server, sent, verification } = await setup(t);
  server.executable = "/specific/codex";
  for (const [code, outcome] of [
    ["EACCES", "permissions"],
    ["ETIMEDOUT", "timeout"],
    ["ENOENT", "failed"],
  ]) {
    server.runFile = async () => {
      throw Object.assign(new Error("secret stderr"), { code });
    };
    const result = await server.diagnostics();
    assert.equal(result.outcome, outcome);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  }
  for (const version of ["0.153.0", "0.160.0-alpha.1", "0.160.0\nsecret stdout"]) {
    server.runFile = async () => ({ stdout: "codex-cli " + version });
    const result = await server.diagnostics();
    assert.equal(result.outcome, "version");
    assert.equal(result.version, version.includes("secret") ? undefined : version);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
    assert.doesNotMatch((await server.status()).error, /secret/);
  }
  assert.equal(verification(), undefined);
  assert.deepEqual(sent, []);
});

test("manual CLI selection survives restart, follows upgrades and still requires official verification", async (t) => {
  const { resolveCodexExecutable } = require("../../src/helpers/codexCli");
  const { server, probe, sent, verification, spawnOptions } = await setup(t);
  const root = server.homeDir;
  const chosen = path.join(root, "Custom tools", "codex");
  const first = path.join(root, "v1", "codex");
  const next = path.join(root, "v2", "codex");
  for (const file of [chosen, first, next]) await fs.mkdir(path.dirname(file), { recursive: true });
  for (const file of [first, next]) await fs.writeFile(file, "\x7fELF fixture", { mode: 0o755 });
  await fs.symlink(first, chosen);
  server.resolveExecutable = resolveCodexExecutable;
  const { diagnostics } = await server.changeCli(async () => chosen);
  assert.equal(diagnostics.outcome, "compatible");
  assert.equal(diagnostics.source, "manual");
  assert.equal(diagnostics.selectedLocation, "~/Custom tools/codex");
  assert.equal(probe().executable, await fs.realpath(first));
  assert.equal(existsSync(probe().env.CODEX_HOME), false);
  assert.equal(verification(), undefined);
  assert.equal(spawnOptions(), undefined);
  assert.deepEqual(sent, []);
  assert.equal((await fs.stat(server.cliPreference)).mode & 0o777, 0o600);
  await fs.unlink(chosen);
  const stale = await server.diagnostics();
  assert.equal(stale.outcome, "missing");
  assert.equal(stale.source, "manual");
  assert.equal(stale.location, "~/Custom tools/codex");
  await fs.symlink(next, chosen);
  let verified;
  let spawned = false;
  const restarted = new CodexAppServer({
    userDataPath: root,
    homeDir: root,
    env: { PATH: root },
    runFile: server.runFile,
    verifyRelease: async ({ executable }) => {
      verified = executable;
      throw Object.assign(new Error("changed bytes"), { code: "CODEX_UNVERIFIED" });
    },
    spawnProcess: () => {
      spawned = true;
    },
  });
  assert.equal((await restarted.status()).code, "CODEX_UNVERIFIED");
  assert.equal(verified, await fs.realpath(next));
  assert.equal(spawned, false);
  await restarted.erase();
  assert.equal(existsSync(server.cliPreference), false);
  assert.equal(restarted.executable, "codex");
  assert.equal(existsSync(next), true, "device reset never removes the selected file");
});

test("cancellation, unrelated files and invalid versions keep the previous CLI selection", async (t) => {
  const { resolveCodexExecutable } = require("../../src/helpers/codexCli");
  const { server, probe } = await setup(t);
  const root = server.homeDir;
  const good = path.join(root, "codex-x86_64-unknown-linux-musl");
  await server.changeCli(async () => good);
  const previous = probe();
  const previousPref = await fs.readFile(server.cliPreference, "utf8");
  assert.equal(await server.changeCli(async () => null), null);
  for (const file of ["codex", "relative/codex", "/bin/other", "/bin/codex --help"])
    assert.deepEqual(await server.changeCli(async () => file), { reason: "invalid" });

  server.resolveExecutable = resolveCodexExecutable;
  const bad = path.join(root, "codex");
  const unrelated = path.join(root, "unrelated");
  await fs.writeFile(unrelated, "\x7fELF fixture", { mode: 0o755 });
  await fs.symlink(unrelated, bad);
  assert.deepEqual(await server.changeCli(async () => bad), { reason: "launcher" });
  await fs.unlink(bad);
  await fs.writeFile(bad, "#!/bin/sh\nexit 99", { mode: 0o755 });
  assert.deepEqual(await server.changeCli(async () => bad), { reason: "launcher" });
  await fs.chmod(bad, 0o600);
  assert.deepEqual(await server.changeCli(async () => bad), { reason: "permissions" });
  assert.equal(probe(), previous, "unrelated executables and scripts were never run");
  await fs.chmod(bad, 0o755);
  await fs.writeFile(bad, "\x7fELF fixture");
  server.runFile = async () => ({ stdout: "codex-cli 0.153.0" });
  assert.deepEqual(await server.changeCli(async () => bad), { reason: "version" });
  assert.equal(await fs.readFile(server.cliPreference, "utf8"), previousPref);
  assert.equal(server.executable, good);
});

test("automatic discovery can be restored and a delayed picker cannot undo a device reset", async (t) => {
  const { server } = await setup(t);
  const file = path.join(server.homeDir, "custom", "codex");
  assert.equal((await server.changeCli(async () => file)).diagnostics.source, "manual");
  assert.equal((await server.changeCli()).diagnostics.source, "PATH");
  assert.equal(existsSync(server.cliPreference), false);
  assert.equal(server.executable, "codex");
  const { promise, resolve } = Promise.withResolvers();
  const picking = server.changeCli(() => promise);
  await server.erase();
  resolve(file);
  assert.deepEqual(await picking, { reason: "busy" });
  assert.equal(existsSync(server.cliPreference), false);
});

test("selecting a new CLI never interrupts an active turn", async (t) => {
  const started = Promise.withResolvers();
  const { server, child, emit } = await setup(t, { hang: true, onTurnStart: started.resolve });
  const turn = server.generate({ model: "fixture-model", messages: [] });
  await started.promise;
  assert.deepEqual(await server.changeCli(async () => "/other/codex"), { reason: "busy" });
  assert.equal(server.child, child);
  assert.equal(existsSync(server.cliPreference), false);
  emit({
    method: "turn/completed",
    params: { threadId: "thread-1", turn: { status: "completed" } },
  });
  await turn;
});

test("only visible ChatGPT models enter the dropdown and passive catalog across pages", async (t) => {
  const h = await setup(t);
  const original = h.server.request.bind(h.server);
  const cursors = [];
  h.server.request = async (method, params) => {
    if (method !== "model/list") return original(method, params);
    cursors.push(params.cursor);
    return params.cursor
      ? {
          data: [{ model: "one" }, { model: "two", displayName: "Second", isDefault: true }],
          nextCursor: null,
        }
      : {
          data: [
            { model: "one", displayName: "First", id: "other-id" },
            { model: "private", hidden: true },
            { model: "  " },
            {},
          ],
          nextCursor: "more",
        };
  };
  assert.deepEqual(
    (await h.server.models()).data.map((m) => m.model),
    ["one", "two"]
  );
  assert.deepEqual(cursors, [undefined, "more"]);
  assert.deepEqual(h.server.modelCatalog().data, [
    { model: "one", displayName: "First", isDefault: false },
    { model: "two", displayName: "Second", isDefault: true },
  ]);
});

test("a stale sign-in cannot list models for an unsigned or API-key account", async (t) => {
  for (const account of [null, { type: "apiKey" }]) {
    const h = await setup(t, { account: { account } });
    assert.deepEqual((await h.server.models()).data, []);
    assert.equal(
      h.sent.some((message) => message.method === "model/list"),
      false
    );
    assert.deepEqual(h.server.modelCatalog(), { connected: false, data: [] });
  }
});
