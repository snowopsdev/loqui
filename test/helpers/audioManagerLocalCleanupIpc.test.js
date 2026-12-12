const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAudioManager } = require("./harness/audioManager");

const MODEL = "qwen3.5-2b-q4_k_m";
const RAW = "Good morning, and you are coming, we can meet on Friday. Please send me the notes.";
const CLEANED =
  "Good morning. Thank you for coming. We can meet on Friday. Please send me the notes.";

// Local dictation cleanup must run through the real ReasoningService and local
// provider: the stores hand out settings views that carry action functions,
// and Electron IPC structured-clones every argument before main sees it.
async function setup(t, settingsKey) {
  const loaded = await loadAudioManager(t, {
    cachePrefix: `loqui-local-cleanup-ipc-${settingsKey}-`,
    settingsKey,
    settings: {
      useCleanupModel: true,
      cleanupMode: "local",
      cleanupProvider: "local",
      cleanupDisableThinking: true,
      useDictationAgent: false,
      useDictationTranslation: false,
      preferredLanguage: "en",
      uiLanguage: "en",
      customDictionary: [],
      snippets: [],
    },
    mockModules: {
      "/services/ReasoningService": 'export { default } from "/services/ReasoningService.ts";',
      "/stores/settingsStore": `
        export * from "/stores/settingsStore.ts";
        import { useSettingsStore } from "/stores/settingsStore.ts";
        // Like the live store: the view includes the store's action functions.
        export const getSettings = () => ({ ...useSettingsStore.getState(), ...globalThis.${settingsKey} });
        export const getEffectiveCleanupModel = () => "${MODEL}";
        export const selectResolvedLLMConfig = () => ({ mode: "local", provider: "local", model: "${MODEL}" });
        export const isCloudCleanupMode = () => false;
        export const isCloudDictationAgentMode = () => false;
        export const isCloudTranslationMode = () => false;
      `,
      "/dictationAgentInference": `
        export const resolveDictationAgentInference = () => ({
          reachable: false, model: "", displayProvider: "none", config: {}
        });
        export const resolveDictationAgentVisionInference = () => ({
          active: false, model: "", config: {}
        });
      `,
      "/dictationTranslationInference": `
        export const resolveDictationTranslationInference = () => ({
          reachable: false, model: "", displayProvider: "none", config: {}
        });
      `,
    },
  });
  const calls = [];
  const replies = [];
  loaded.window.electronAPI.processLocalReasoning = async (...args) => {
    // ipcRenderer.invoke serializes with the structured clone algorithm.
    const cloned = structuredClone(args);
    calls.push(cloned);
    return replies.shift() ?? { success: true, text: CLEANED };
  };
  const { captureDictationSession } = await loaded.vite.ssrLoadModule(
    "/helpers/dictationSession.js"
  );
  const { getSettings } = await loaded.vite.ssrLoadModule("/stores/settingsStore");
  const session = {
    ...captureDictationSession({ settings: getSettings(), agentName: "Loqui" }),
    routes: null,
  };
  const manager = loaded.createManager({
    voiceAgentRequested: false,
    translationRequested: false,
    pendingCleanupFailure: null,
    pendingAssistantConversation: null,
    pendingSelectionEdit: null,
    _activeSession: session,
    isReasoningAvailable: async () => true,
  });
  return { manager, calls, replies };
}

test("local dictation cleanup reaches main with only cloneable inference options", async (t) => {
  const { manager, calls } = await setup(t, "__localCleanupIpcSuccess");

  const text = await manager.processTranscriptionCore(RAW, "local");

  assert.equal(text, CLEANED);
  assert.deepEqual(manager._takePendingResultExtras(), {});
  assert.equal(calls.length, 1);
  const [content, model, agentName, options] = calls[0];
  assert.match(content, new RegExp(RAW.replace(/[.,]/g, "\\$&")));
  assert.equal(model, MODEL);
  assert.equal(agentName, "Loqui");
  // Exactly what main's local bridge reads; no settings view, routing tags,
  // credentials or session identifiers cross the boundary.
  assert.deepEqual(Object.keys(options).sort(), [
    "disableThinking",
    "requireCompleteOutput",
    "systemPrompt",
    "temperature",
  ]);
  assert.equal(options.disableThinking, true);
  assert.equal(options.requireCompleteOutput, true);
  assert.equal(options.temperature, 0);
  assert.equal(typeof options.systemPrompt, "string");
  assert.ok(options.systemPrompt.length > 0);
});

test("a failed local cleanup keeps the words and offers a retry that crosses IPC", async (t) => {
  const { manager, calls, replies } = await setup(t, "__localCleanupIpcFailure");
  replies.push({ success: false, error: "llama-server exited", code: "LOCAL_SERVER_UNAVAILABLE" });

  const text = await manager.processTranscriptionCore(RAW, "local");

  assert.equal(text, RAW);
  const { cleanupFailure } = manager._takePendingResultExtras();
  assert.equal(cleanupFailure.rawText, RAW);
  assert.equal(cleanupFailure.code, "LOCAL_SERVER_UNAVAILABLE");
  assert.equal(cleanupFailure.messageKey, "models.errors.localServerUnavailable");
  assert.equal(typeof cleanupFailure.retryCleanup, "function");

  // Retry runs on the frozen session snapshot, whose settings view must not
  // reach the clone either.
  assert.equal(await cleanupFailure.retryCleanup(RAW), CLEANED);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][3], calls[0][3]);
});
