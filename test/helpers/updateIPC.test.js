const { test } = require("node:test");
const assert = require("node:assert/strict");
const { trackUpdateActivity, isAppUrl } = require("../../src/helpers/updateIPC");
test("restart lock blocks new recording/generation/download work but permits saves", async () => {
  const handlers = new Map();
  const ipc = { handle: (name, fn) => handlers.set(name, fn) };
  const activity = trackUpdateActivity(ipc);
  for (const name of [
    "acquire-recording-lock",
    "personal-inference:text-generate",
    "download-model",
    "update-note",
  ])
    ipc.handle(name, async () => true);
  activity.lock(true);
  for (const name of [
    "acquire-recording-lock",
    "personal-inference:text-generate",
    "download-model",
  ])
    await assert.rejects(handlers.get(name)({}), /preparing to restart/);
  assert.equal(await handlers.get("update-note")({}), true);
});
test("in-flight processing remains busy through completion", async () => {
  const handlers = new Map();
  let finish;
  const ipc = { handle: (name, fn) => handlers.set(name, fn) };
  const tracked = trackUpdateActivity(ipc);
  ipc.handle(
    "transcribe-audio",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = handlers.get("transcribe-audio")({});
  assert.equal(tracked.busy(), true);
  finish();
  await pending;
  assert.equal(tracked.busy(), false);
});
test("[change-driving] update IPC accepts packaged and Vite dev origins only", () => {
  for (const url of [
    "file:///Applications/Loqui.app/Contents/Resources/app.asar/src/dist/index.html",
    "http://localhost:5183/",
    "http://127.0.0.1:5183/?panel=control",
  ])
    assert.equal(isAppUrl(url), true, url);
  for (const url of [
    "https://localhost:5183/",
    "http://127.0.0.2:5183/",
    "http://localhost.evil.test:5183/",
    "http://127.0.0.1.evil.test/",
    "http://example.com/",
    "",
    undefined,
  ])
    assert.equal(isAppUrl(url), false, String(url));
});
test("[change-driving] the app reads updates from published releases only", (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { attachUpdateIPC } = require("../../src/helpers/updateIPC");
  const { PublishedReleasesProvider } = require("../../src/helpers/publishedReleasesProvider");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "loqui-update-ipc-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  let feed;
  const updater = { setFeedURL: (options) => (feed = options), on() {} };
  attachUpdateIPC({
    app: { getPath: () => profile, getVersion: () => "0.1.0-beta.4", isPackaged: false },
    ipcMain: { handle() {}, on() {} },
    BrowserWindow: { getAllWindows: () => [] },
    updater,
    busy: () => false,
    activity: { lock() {} },
    teardown: async () => {},
  });
  assert.deepEqual(feed, {
    provider: "custom",
    updateProvider: PublishedReleasesProvider,
    owner: "snowopsdev",
    repo: "loqui",
  });
});
