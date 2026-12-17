const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { mountComponent } = require("../helpers/harness/mountComponent");
const { MIGRATED_STORAGE, TEST_COPY } = require("../lib/routeStateFixture");
const { routeTestApi } = require("../lib/routeTestApi");
const selectMock = require("../helpers/harness/selectMock");

const models = [
  { id: "not-the-inference-id", model: "fixture-a", displayName: "First", isDefault: true },
  { id: "another-id", model: "fixture-b", displayName: "Second" },
];

async function mount(
  t,
  { staged = false, signedIn = true, cache = [], list = async () => ({ data: models }) } = {}
) {
  const listeners = new Set();
  const commits = [];
  let discoveries = 0;
  const ui = await mountComponent(
    t,
    staged
      ? "/components/settings/routing/StagedRoutePanel.tsx"
      : "/components/ReasoningModelSelector.tsx",
    {
      storage: MIGRATED_STORAGE,
      mocks: { "/ui/select": selectMock },
      exportName: staged ? "StagedRoutePanel" : "default",
      props: staged
        ? { routeId: "dictationCleanup" }
        : {
            reasoningModel: "",
            localReasoningProvider: "codex",
            cloudReasoningBaseUrl: "",
            mode: "cloud",
            onCommit: (target) => commits.push(target),
            onRoutePatch() {},
          },
      api: routeTestApi({
        present: signedIn ? ["codex"] : [],
        extra: {
          getPlatform: () => "linux",
          personalInference: {
            onTextEvent: (listener) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            codexStatus: async () => ({ available: true, account: { type: "chatgpt" } }),
            codexRateLimits: async () => ({}),
            codexModelCatalog: async () => ({ connected: true, data: cache }),
            codexModels: async () => {
              discoveries++;
              return list();
            },
          },
        },
      }),
    }
  );
  const accountChanged = () =>
    React.act(async () => {
      for (const listener of [...listeners])
        listener({ type: "account", method: "account/updated", params: {} });
    });
  const open = () => ui.click(ui.byAttr("data-action", "codex-models")[0]);
  return { ui, accountChanged, open, commits, discoveries: () => discoveries };
}

test("the staged cleanup picker lists ChatGPT models and only Apply commits the selected inference ID", async (t) => {
  const { ui, open, discoveries } = await mount(t, { staged: true });
  const drafts = await ui.vite.ssrLoadModule("/stores/routeDraftStore.ts");
  const { useSettingsStore: settings } = await ui.vite.ssrLoadModule("/stores/settingsStore.ts");
  const draft = () => drafts.useRouteDraftStore.getState().draft;
  await React.act(async () => {
    settings.setState({
      useCleanupModel: true,
      cleanupMode: "local",
      cleanupProvider: "qwen",
      cleanupModel: "original",
    });
    await drafts.requestRouteChange(
      "dictationCleanup",
      { mode: "providers", provider: "" },
      TEST_COPY
    );
  });
  const provider = ui.findAll((node) => node.tagName === "SELECT")[0];
  await React.act(async () => ui.props(provider).onChange({ target: { value: "codex" } }));
  assert.equal(discoveries(), 0);
  assert.ok(!ui.text().includes("staging.modelId"));
  assert.ok(!ui.text().includes("staging.useModel"));
  assert.equal(drafts.planDraft(draft(), TEST_COPY).blocker, "needsModel");
  await open();
  assert.equal(discoveries(), 1);
  assert.ok(ui.text().includes("First"));
  assert.ok(ui.text().includes("reasoning.codex.defaultModel"));
  assert.equal(drafts.planDraft(draft(), TEST_COPY).blocker, "needsModel");
  await ui.click(ui.byAttr("data-model", "fixture-b")[0]);
  assert.equal(draft().target.model, "fixture-b");
  assert.equal(drafts.planDraft(draft(), TEST_COPY).blocker, null);
  assert.equal(settings.getState().cleanupModel, "original");
  await React.act(async () => {
    await drafts.applyDraft(TEST_COPY);
  });
  assert.equal(settings.getState().cleanupProvider, "codex");
  assert.equal(settings.getState().cleanupModel, "fixture-b");
});

test("an applied ChatGPT picker reuses the account catalog, then invalidates it on an account event", async (t) => {
  const { ui, open, accountChanged, discoveries, commits } = await mount(t, { cache: models });
  await open();
  assert.equal(discoveries(), 0);
  await ui.click(ui.byAttr("data-model", "fixture-b")[0]);
  assert.deepEqual(commits, [{ mode: "providers", provider: "codex", model: "fixture-b" }]);
  await accountChanged();
  assert.equal(discoveries(), 0);
  assert.ok(!ui.text().includes("First"));
  await open();
  assert.equal(discoveries(), 1);
  assert.ok(ui.text().includes("First"));
  await accountChanged();
  assert.equal(discoveries(), 1);
  assert.ok(!ui.text().includes("First"));
});

test("an account change retires pending discovery without issuing another request", async (t) => {
  let resolve;
  const { ui, open, accountChanged, discoveries, commits } = await mount(t, {
    list: () => new Promise((r) => (resolve = r)),
  });
  await open();
  assert.ok(ui.text().includes("common.loading"));
  await accountChanged();
  await React.act(async () => resolve({ data: models }));
  assert.ok(!ui.text().includes("First"));
  assert.equal(discoveries(), 1);
  assert.deepEqual(commits, []);
});

test("empty and failed lists stay retryable without exposing IPC errors or silently choosing a default", async (t) => {
  let attempts = 0;
  const { ui, open, commits } = await mount(t, {
    list: async () => {
      if (++attempts === 1) throw Error("private IPC details");
      return { data: attempts === 2 ? [] : models };
    },
  });
  await open();
  assert.ok(ui.text().includes("setupFlow.cleanup.modelListFailed"));
  assert.ok(!ui.text().includes("private IPC details"));
  await open();
  assert.ok(ui.text().includes("reasoning.codex.noModels"));
  await open();
  assert.ok(ui.text().includes("Second"));
  assert.deepEqual(commits, []);
});

test("signed out offers Connect instead of model discovery or a manual ID", async (t) => {
  const { ui, discoveries } = await mount(t, { signedIn: false });
  assert.ok(ui.text().includes("codexConnection.connect"));
  assert.equal(ui.byAttr("data-action", "codex-models").length, 0);
  assert.equal(discoveries(), 0);
});
