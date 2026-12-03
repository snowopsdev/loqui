const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const {
  createRendererServer,
  installBrowserGlobals,
  installHookDom,
} = require("../lib/rendererTestHarness");

const CONTROL_PANEL = { search: "?panel=true" };
const DICTATION_PANEL = { search: "" };

// A fake preload: notices main already recorded, plus a subscription the test can fire.
function fakeElectronAPI(initial = []) {
  const api = {
    reads: 0,
    listeners: new Set(),
    getEngineSandboxNotices: async () => {
      api.reads += 1;
      return initial;
    },
    onEngineSandboxUnprotected: (callback) => {
      api.listeners.add(callback);
      return () => api.listeners.delete(callback);
    },
    emit: (notice) => api.listeners.forEach((callback) => callback(notice)),
  };
  return api;
}

test("engine sandbox notices reach the control panel once per engine", async (t) => {
  const vite = await createRendererServer(t, { cachePrefix: "loqui-engine-sandbox-notice-" });
  const notices = await vite.ssrLoadModule("/components/ui/notices.ts");
  notices.__setNoticeClockForTests();
  t.after(() => notices.__setNoticeClockForTests());
  const { default: i18n } = await vite.ssrLoadModule("/i18n.ts");
  await i18n.changeLanguage("en");
  const { default: EngineSandboxNoticeListener } = await vite.ssrLoadModule(
    "/components/EngineSandboxNoticeListener.tsx"
  );

  async function mount(st, { location = CONTROL_PANEL, electronAPI } = {}) {
    for (const notice of notices.getNotices()) notices.dismissNotice(notice.id);
    installBrowserGlobals(st, { window: { location, electronAPI } });
    const root = createRoot(installHookDom(st));
    await React.act(async () => root.render(React.createElement(EngineSandboxNoticeListener)));
    return root;
  }

  await t.test("shows the notices main recorded before the window opened", async (st) => {
    const api = fakeElectronAPI([
      { engine: "llama-server", reason: "check refused" },
      { engine: "qdrant", reason: "no socket" },
    ]);
    const root = await mount(st, { electronAPI: api });

    const shown = notices.getNotices();
    assert.deepEqual(shown.map((n) => n.title).sort(), [
      "llama-server was started without its sandbox",
      "qdrant was started without its sandbox",
    ]);
    for (const notice of shown) {
      assert.equal(notice.kind, "notice");
      assert.equal(notice.persistent, true);
      assert.equal(notice.expiresAt, null);
      assert.equal(
        notice.body,
        "macOS is not blocking it from the network or your files. Restart Loqui. If you see this again, please report it."
      );
    }
    await React.act(async () => root.unmount());
  });

  await t.test("shows a notice announced after mount, once per engine", async (st) => {
    const api = fakeElectronAPI([{ engine: "whisper-server", reason: "check refused" }]);
    const root = await mount(st, { electronAPI: api });
    assert.equal(notices.getNotices().length, 1);

    await React.act(async () => api.emit({ engine: "sherpa-onnx-online", reason: "no socket" }));
    // The same engine again, by the subscription and by both routes, shows nothing new.
    await React.act(async () => api.emit({ engine: "sherpa-onnx-online", reason: "no socket" }));
    await React.act(async () => api.emit({ engine: "whisper-server", reason: "check refused" }));

    assert.deepEqual(
      notices
        .getNotices()
        .map((n) => n.title)
        .sort(),
      [
        "sherpa-onnx-online was started without its sandbox",
        "whisper-server was started without its sandbox",
      ]
    );

    await React.act(async () => root.unmount());
    assert.equal(api.listeners.size, 0, "unmount unsubscribes");
  });

  await t.test("subscribes before reading, so a notice in between is not lost", async (st) => {
    const api = fakeElectronAPI();
    const order = [];
    const subscribe = api.onEngineSandboxUnprotected;
    api.onEngineSandboxUnprotected = (callback) => {
      order.push("subscribe");
      return subscribe(callback);
    };
    api.getEngineSandboxNotices = async () => {
      order.push("read");
      // Main announces this engine while the read is in flight; the read also includes it.
      api.emit({ engine: "sherpa-onnx-offline", reason: "check refused" });
      return [{ engine: "sherpa-onnx-offline", reason: "check refused" }];
    };
    const root = await mount(st, { electronAPI: api });

    assert.deepEqual(order, ["subscribe", "read"]);
    assert.deepEqual(
      notices.getNotices().map((n) => n.title),
      ["sherpa-onnx-offline was started without its sandbox"]
    );
    await React.act(async () => root.unmount());
  });

  await t.test("the dictation panel shows nothing and does not subscribe", async (st) => {
    const api = fakeElectronAPI([{ engine: "llama-server", reason: "check refused" }]);
    const root = await mount(st, { location: DICTATION_PANEL, electronAPI: api });

    assert.equal(notices.getNotices().length, 0);
    assert.equal(api.reads, 0);
    assert.equal(api.listeners.size, 0);
    await React.act(async () => root.unmount());
  });

  await t.test("an older preload or the browser preview does not throw", async (st) => {
    for (const electronAPI of [undefined, {}]) {
      const root = await mount(st, { electronAPI });
      assert.equal(notices.getNotices().length, 0);
      await React.act(async () => root.unmount());
    }
    const failing = fakeElectronAPI();
    failing.getEngineSandboxNotices = async () => {
      throw new Error("no handler registered");
    };
    const root = await mount(st, { electronAPI: failing });
    assert.equal(notices.getNotices().length, 0);
    await React.act(async () => root.unmount());
  });
});
