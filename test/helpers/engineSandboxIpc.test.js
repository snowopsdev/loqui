// The production IPC handlers answer get-engine-sandbox-notices from
// engineSandbox's record, send each new notice to the control panel and show
// it as a system notification.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const handlersPath = require.resolve("../../src/helpers/ipcHandlers");
const sandboxPath = require.resolve("../../src/helpers/engineSandbox");

function anything() {
  return new Proxy(function () {}, {
    get: (_, key) =>
      key === "then" ? undefined : key === Symbol.toPrimitive ? () => "" : anything(),
    apply: () => anything(),
  });
}

const handlers = new Map();
const shown = [];
class Notification {
  static isSupported = () => true;
  constructor(content) {
    this.content = content;
    this.listeners = {};
  }
  on(event, listener) {
    this.listeners[event] = listener;
  }
  show() {
    shown.push(this);
  }
}
const electron = {
  Notification,
  app: { getPath: () => "/tmp", getName: () => "test", getVersion: () => "0.0.0", on() {} },
  ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {}, removeHandler() {} },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
  },
  net: {
    fetch: () => {
      throw new Error("No network in this fixture");
    },
  },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 0, height: 0 } }) },
  systemPreferences: { getMediaAccessStatus: () => "granted" },
  session: { fromPartition: () => ({}) },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electron;
  if (parent?.filename === handlersPath) {
    if (request === "./engineSandbox" || request === "./systemNotification") {
      return originalLoad.call(this, request, parent, isMain);
    }
    if (request === "./i18nMain") {
      return { i18nMain: { t: (key, values) => `${key} ${values?.engine ?? ""}`.trim() } };
    }
    // Every other leaf stays inert, including delayed requires.
    if (request === "./urlAudioDownloader") return { sweepStaleTempArtifacts() {} };
    if (request.startsWith(".") || request === "fs") return anything();
    if (/^(?:node:)?(?:child_process|http|https|net|tls|dgram)$/.test(request))
      throw new Error(`Forbidden fixture boundary: ${request}`);
  }
  return originalLoad.call(this, request, parent, isMain);
};
test.after(() => {
  Module._load = originalLoad;
});

const { sandboxNotices } = require(sandboxPath);
const sent = [];
let destroyed = false;
let opened = 0;
const target = {
  windowManager: {
    createControlPanelWindow: () => opened++,
    controlPanelWindow: {
      isDestroyed: () => destroyed,
      webContents: { send: (channel, value) => sent.push([channel, value]) },
    },
  },
};
require(handlersPath).prototype.setupHandlers.call(
  new Proxy(target, { get: (obj, key) => (key in obj ? obj[key] : anything()) })
);
const notices = () => handlers.get("get-engine-sandbox-notices")({});

test("each new notice goes to the control panel once, and the record answers the request", async () => {
  assert.deepEqual(await notices(), []);
  sandboxNotices.record("qdrant", "the engine sandbox is not installed");
  sandboxNotices.record("qdrant", "the sandbox check failed: timeout");
  sandboxNotices.record("whisper-server", "the engine has no Unix socket to listen on");
  const qdrant = { engine: "qdrant", reason: "the engine sandbox is not installed" };
  const whisper = {
    engine: "whisper-server",
    reason: "the engine has no Unix socket to listen on",
  };
  assert.deepEqual(sent, [
    ["engine-sandbox-unprotected", qdrant],
    ["engine-sandbox-unprotected", whisper],
  ]);
  assert.equal(shown.length, 2);
  assert.deepEqual(await notices(), [qdrant, whisper]);
});

test("a closed control panel is not sent anything; it reads the record when it opens", async () => {
  sent.length = 0;
  shown.length = 0;
  destroyed = true;
  sandboxNotices.record("llama-server", "the launcher reported another process");
  assert.deepEqual(sent, []);
  // The system notification still appears, and a click opens the control panel.
  assert.deepEqual(
    shown.map((notification) => notification.content),
    [
      {
        title: "app.toasts.engineSandboxUnprotected.title llama-server",
        body: "app.toasts.engineSandboxUnprotected.description",
      },
    ]
  );
  shown[0].listeners.click();
  assert.equal(opened, 1);
  assert.deepEqual((await notices()).at(-1), {
    engine: "llama-server",
    reason: "the launcher reported another process",
  });
});
