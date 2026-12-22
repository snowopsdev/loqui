const assert = require("node:assert/strict");
const test = require("node:test");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

// R1-I4, App level. This renders the real App.jsx with the real stage
// derivation, ownership policy, settings store and VoicePill. Rendering
// evaluates every hook's dependency array, so a value read above its `const`
// throws a ReferenceError here; helper tests cannot see that. Three modules
// are stand-ins:
// - useAudioRecording: the pipeline state each test sets;
// - usePillAutoHide: records what App passes it. SSR runs no effects, and
//   test/hooks/pillAutoHide.test.js mounts the real hook;
// - lib/routes' useResolvedRoute: pinned to on-device routes, so the locality
//   ring does not depend on the test machine's settings.
const MOCKS = {
  "/index.css": "export default {};",
  "/hooks/useAudioRecording": "export const useAudioRecording = () => globalThis.__appPillAudio;",
  "/hooks/usePillAutoHide":
    "export const usePillAutoHide = (input) => { globalThis.__appPillAutoHide.push(input); };",
  "/lib/routes": `
    export * from "/lib/routes.ts";
    export const useResolvedRoute = (id) => ({
      id, kind: "speech", locality: "device", provider: null, model: null,
      state: { status: "ready" }, sends: null, settingsPath: id,
    });
  `,
};

// Every field App reads from useAudioRecording, at its idle value. A task
// that makes App read a new field adds its idle value here.
const pipeline = (state) => ({
  isRecording: false,
  isProcessing: false,
  isAssistantVoice: false,
  isPreparing: false,
  isStopping: false,
  micCaptureStatus: "ok",
  toggleListening() {},
  cancelRecording() {},
  cancelProcessing() {},
  getAudioLevel: () => 0,
  cancelled: null,
  cancelHold: { generation: 1, durationMs: 5000 },
  undoCancel: async () => true,
  pauseUndo() {},
  resumeUndo() {},
  processingStage: null,
  outcome: null,
  activeSession: null,
  liveText: { committed: "", partial: "", cleaned: null },
  ...state,
});

async function renderApp(t, state = {}, extraMocks = {}, initialStorage = {}) {
  // "Auto-hide when idle" is on; the real settings store reads it at load.
  installBrowserGlobals(t, { initialStorage: { floatingIconAutoHide: "true", ...initialStorage } });
  const vite = await createRendererServer(t, {
    cachePrefix: "loqui-app-pill-",
    mockModules: { ...MOCKS, ...extraMocks },
  });
  globalThis.__appPillAudio = pipeline(state);
  globalThis.__appPillAutoHide = [];
  t.after(() => {
    delete globalThis.__appPillAudio;
    delete globalThis.__appPillAutoHide;
  });
  const { default: App } = await vite.ssrLoadModule("/App.jsx");
  const html = renderToStaticMarkup(createElement(App));
  return { html, autoHide: globalThis.__appPillAutoHide.at(-1) };
}

const cancelled = {
  sessionId: "s1",
  undoUntil: Date.now() + 5000,
  paused: false,
  remainingMs: 5000,
  remoteAlreadySent: null,
};

test("App renders the Undo capsule with auto-hide on, and auto-hide sees the hold (R1-I4)", async (t) => {
  const { html, autoHide } = await renderApp(t, { cancelled });
  assert.match(html, /data-pill-state="cancelled"[^>]*role="button"/);
  assert.match(html, /class="pill-countdown"/);
  assert.equal(autoHide.floatingIconAutoHide, true);
  assert.deepEqual(autoHide.ownership, {
    holdsWindow: true,
    interactive: true,
    outranksFooter: true,
  });
});

test("an idle App leaves auto-hide free to hide the window", async (t) => {
  const { autoHide } = await renderApp(t);
  assert.equal(autoHide.floatingIconAutoHide, true);
  assert.equal(autoHide.isRecording, false);
  assert.equal(autoHide.ownership.holdsWindow, false);
});

test("live work reaches auto-hide as live work, not as a held stage", async (t) => {
  const { html, autoHide } = await renderApp(t, {
    isProcessing: true,
    processingStage: "transcribing",
  });
  assert.match(html, /data-pill-state="transcribing"/);
  assert.equal(autoHide.isVisuallyProcessing, true);
  assert.equal(autoHide.ownership.holdsWindow, false);
});

test("App passes the frozen active session to locality while live Settings say on-device", async (t) => {
  const frozenRoute = (id, locality, provider) =>
    Object.freeze({
      id,
      kind: id === "dictationStt" ? "speech" : "text",
      locality,
      provider,
      providerId: locality === "remote" ? "anthropic" : null,
      host: null,
      model: null,
      state: Object.freeze({ status: "ready" }),
      sends: null,
      settingsPath: id,
    });
  const activeSession = Object.freeze({
    settings: Object.freeze({ useCleanupModel: true, voiceAgentScreenContext: false }),
    intents: Object.freeze({ voiceAgentRequested: true, translationRequested: false }),
    routes: Object.freeze({
      dictationStt: frozenRoute("dictationStt", "device", null),
      dictationCleanup: frozenRoute("dictationCleanup", "device", null),
      voiceAssistant: frozenRoute("voiceAssistant", "remote", "Anthropic"),
    }),
  });
  t.after(() => delete globalThis.__appPillLocality);
  await renderApp(
    t,
    { isProcessing: true, processingStage: "cleaning", activeSession },
    {
      "/components/dictation/pillLocality":
        'export * from "/components/dictation/pillLocality.ts"; import { usePillLocality as real } from "/components/dictation/pillLocality.ts"; export const usePillLocality = (...args) => (globalThis.__appPillLocality = real(...args));',
    }
  );
  assert.equal(globalThis.__appPillLocality.locality, "remote");
  assert.match(globalThis.__appPillLocality.routeLine, /Anthropic/);
});

for (const [name, target, alsoSentTo] of [
  ["network hostname", "host:speech.department.company.example", []],
  ["three receivers", "openai", ["anthropic", "gemini"]],
]) {
  test(`actual App exposes complete ${name} in the focusable caption beside usable Undo`, async (t) => {
    const { html } = await renderApp(t, {
      cancelled: {
        ...cancelled,
        remoteAlreadySent: {
          target,
          alsoSentTo,
          payload: "audio",
          evidence: "dispatched",
        },
      },
    });
    assert.match(html, /class="pill-caption" tabindex="0"/);
    assert.match(html, /data-pill-state="cancelled"[^>]*role="button"/);
    if (alsoSentTo.length) {
      for (const receiver of ["OpenAI", "Anthropic", "Google Gemini"])
        assert.ok(html.includes(receiver));
    } else assert.ok(html.includes("speech.department.company.example"));
  });
}

for (const stage of ["recording", "transcribing", "cleaning"]) {
  test(`${stage} shows no words row beside the pill`, async (t) => {
    const { html } = await renderApp(t, {
      ...(stage === "recording"
        ? { isRecording: true }
        : { isProcessing: true, processingStage: stage }),
      liveText: { committed: "hey maya can", partial: "you", cleaned: null },
    });
    assert.match(html, new RegExp(`data-pill-state="${stage}"`));
    assert.doesNotMatch(html, /condense-word|class="pill-caption/);
    assert.doesNotMatch(html, /hey maya can/);
  });
}

test("idle App accessible label is plain text with instruction and owned route", async (t) => {
  const { html } = await renderApp(t);
  assert.doesNotMatch(html, /\[object Object\]/);
  assert.match(html, /aria-label="Press .* to start[^"<>]*Speech:/);
});

test("push idle App names Hold and the route as plain text", async (t) => {
  const { html } = await renderApp(t, {}, {}, { activationMode: "push" });
  assert.doesNotMatch(html, /\[object Object\]/);
  assert.match(html, /aria-label="Hold .* to talk[^"<>]*Speech:/);
});

for (const [stage, name] of [
  ["transcribing", "Transcribing"],
  ["cleaning", "Cleaning up"],
])
  test(`${stage} accessible label names the stage and its frozen recipient`, async (t) => {
    const remote = (id) => ({
      id,
      locality: "remote",
      providerId: "anthropic",
      provider: "Anthropic",
      state: { status: "ready" },
    });
    const { html } = await renderApp(t, {
      isProcessing: true,
      processingStage: stage,
      activeSession: {
        routes: {
          dictationStt: remote("dictationStt"),
          dictationCleanup: remote("dictationCleanup"),
        },
        settings: { useCleanupModel: true },
        intents: {},
      },
    });
    assert.match(
      html,
      new RegExp(
        `aria-label="${name}[^"<>]*Speech: Sends to Anthropic[^"<>]*Cleanup: Sends to Anthropic`
      )
    );
  });

test("a collapsed Live Transcript keeps the frozen recipient in the reopen label", async (t) => {
  const { html } = await renderApp(
    t,
    {
      isRecording: true,
      activeSession: {
        routes: {
          dictationStt: {
            id: "dictationStt",
            locality: "remote",
            providerId: "anthropic",
            provider: "Anthropic",
            state: { status: "ready" },
          },
        },
        settings: { useCleanupModel: false },
        intents: {},
      },
    },
    {
      "/hooks/useLiveTranscriptPanel":
        'import { useLiveTranscriptPanel as real } from "/hooks/useLiveTranscriptPanel.js"; export const useLiveTranscriptPanel = (p) => ({ ...real(p), manuallyCollapsed: true });',
    }
  );
  assert.match(html, /aria-label="Preview · Speech: Sends to Anthropic/);
});

test("recording accessible tooltip uses the frozen recipient while live Settings stay device", async (t) => {
  const route = {
    id: "dictationStt",
    kind: "speech",
    locality: "remote",
    providerId: "anthropic",
    provider: "Anthropic",
    state: { status: "ready" },
  };
  const { html } = await renderApp(t, {
    isRecording: true,
    activeSession: {
      routes: { dictationStt: route },
      settings: { useCleanupModel: false },
      intents: {},
    },
  });
  assert.match(html, /aria-label="Recording[^"<>]*Speech: Sends to Anthropic/);
  assert.doesNotMatch(html, /\[object Object\]/);
});
