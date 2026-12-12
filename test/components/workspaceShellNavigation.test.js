const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const {
  createRendererServer,
  installBrowserGlobals,
  installHookDom,
} = require("../lib/rendererTestHarness");
const { withI18nMock } = require("../lib/i18nTestMock");
const { deferred } = require("../helpers/harness/deferred");

const fixtureNote = (id) => ({
  id,
  title: `Fixture ${id}`,
  content: "",
  space_id: 1,
  folder_id: 2,
});
const emptyComponent = "export default function Fixture() { return null; }";

function find(node, predicate) {
  if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
  if (!node || typeof node !== "object") return null;
  return predicate(node) ? node : find(node.props?.children, predicate);
}

async function mount(
  t,
  { initialStorage = {}, api = {}, strict = false, realCreateNote = false, realNotes = false } = {}
) {
  let root;
  t.after(async () => {
    if (root) await React.act(async () => root.unmount());
  });
  const listeners = new Map();
  const { storage } = installBrowserGlobals(t, {
    initialStorage: { semanticReindexVersion: "999", ...initialStorage },
    window: {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      electronAPI: {
        getPlatform: () => "darwin",
        getNote: async (id) => fixtureNote(id),
        getNotes: async () => [],
        getSpaces: async () => [],
        getFolders: async () => [],
        getFolderNoteCounts: async () => [],
        ...api,
      },
    },
  });
  const selectionWrites = [];
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (key === "workspace.lastNoteId") selectionWrites.push(String(value));
    setItem(key, value);
  };
  const removeItem = storage.removeItem;
  storage.removeItem = (key) => {
    if (key === "workspace.lastNoteId") selectionWrites.push(null);
    removeItem(key);
  };
  const container = installHookDom(t);
  let dialogOpen = false;
  globalThis.document.querySelector = () => (dialogOpen ? {} : null);
  const mockModules = {
    // This test owns note navigation, not route resolution. Keep the route
    // presentation hook inert while the real shell, EmbeddedChat and note store run.
    "/lib/routes":
      "export const useResolvedRoute = () => ({ id:'chat', state:{status:'unknown'}, locality:'device', providerId:null, model:null, settingsPath:'chat' });",
    "/stores/settingsStore":
      'import { create } from "zustand"; export const useSettingsStore = create(() => ({})); export const getSettings = () => ({});',
    "/stores/transcriptionStore":
      "const history = []; export const useTranscriptions = () => history; export const useShowDiscarded = () => false; export const initializeTranscriptions = async () => {}; export const updateTranscription = () => {}; export const removeTranscription = () => {}; export const clearTranscriptions = () => {};",
    "/stores/meetingRecordingStore": `import { create } from "zustand"; export const useIsMeetingMode = () => false; export const useIsNarrowWindow = () => false;
       export const useMeetingRecordingStore = create(() => ({ isRecording: false, recordingNoteId: null, recordingFolderId: null, micCaptureStatus: "inactive" }));
       export const starts = []; let activation = Promise.resolve(true); export const setActivation = (value) => { activation = value; };
       export const startRecording = async (args) => { starts.push(args); await activation; useMeetingRecordingStore.setState({ isRecording: true, recordingNoteId: args.noteId, recordingFolderId: args.folderId }); return true; }; export const stopRecording = async () => {};`,
    "/hooks/useHotkey": 'export const useHotkey = () => ({ hotkey: "test" });',
    "/hooks/useSettings": "export const useSettings = () => ({});",
    "/hooks/useGpuBannerAvailability": "export const useGpuBannerAvailability = () => ({});",
    "/hooks/useCollapsibleSidebar":
      "export let toggles = 0; const toggle = () => toggles++; export const useCollapsibleSidebar = () => ({ mode: 'expanded', toggle });",
    "/hooks/useDialogs":
      "const noop = () => {}; const dialog = { open: false }; const value = { confirmDialog: dialog, alertDialog: dialog, showConfirmDialog: noop, showAlertDialog: noop, hideConfirmDialog: noop, hideAlertDialog: noop }; export const useDialogs = () => value;",
    "/hooks/useCreateNote":
      "export let creates = 0; const createNote = async () => { creates++; }; export const useCreateNote = () => ({ createNote });",
    "/ui/notices": "export const toasts = []; export const notify = (value) => toasts.push(value);",
  };
  for (const name of [
    "ControlPanelSidebar",
    "ControlPanelTopBar",
    "MeetingRecordingMount",
    "HistoryView",
    "FinishDictationSetupCard",
    "SettingsModal",
    "InsightsView",
    "DictionaryView",
    "IntegrationsView",
    "CommandSearch",
    "notes/PersonalNotesView",
    "notes/MeetingRecordingPill",
    "CaptureControl",
    "notes/BackgroundActionNoticeListener",
    "notes/UploadAudioView",
    "chat/ChatView",
  ]) {
    mockModules[`/${name}`] = emptyComponent;
  }
  if (realCreateNote) delete mockModules["/hooks/useCreateNote"];
  if (realNotes) {
    delete mockModules["/notes/PersonalNotesView"];
    mockModules["/stores/settingsStore"] =
      'import { create } from "zustand"; export const useSettingsStore = create(() => ({})); export const getSettings = () => ({}); export const selectResolvedNoteFormatting = () => ({model:null});';
    mockModules["/hooks/useActionProcessing"] = "export const useActionProcessing = () => ({});";
    for (const name of [
      "NoteEditor",
      "ActionManagerDialog",
      "ActionPicker",
      "AddNotesToFolderDialog",
      "NotesOnboarding",
    ])
      mockModules[`/${name}`] = emptyComponent;
    mockModules["/overview/ContainerOverview"] = "export const ContainerOverview = () => null;";
  }
  const options = withI18nMock({ mockModules });
  // The production hook returns a stable t; avoid the generic mock's per-render function.
  options.mockModules["react-i18next"] =
    "const t = (key) => key; export const useTranslation = () => ({ t }); export const initReactI18next = { type: '3rdParty', init() {} };";
  const vite = await createRendererServer(t, options);
  const { default: ControlPanel } = await vite.ssrLoadModule("/components/ControlPanel.tsx");
  const notes = await vite.ssrLoadModule("/stores/noteStore.ts");
  const home = await vite.ssrLoadModule("/stores/homeViewStore.ts");
  const PersonalNotes = realNotes
    ? (await vite.ssrLoadModule("/components/notes/PersonalNotesView.tsx")).default
    : null;
  let mountNotes = false;
  function NotesProbe() {
    PersonalNotes({});
    return null;
  }
  let tree;
  function Probe() {
    tree = ControlPanel();
    return mountNotes ? React.createElement(NotesProbe) : null;
  }
  root = createRoot(container);
  await React.act(async () =>
    root.render(
      strict
        ? React.createElement(React.StrictMode, null, React.createElement(Probe))
        : React.createElement(Probe)
    )
  );
  return {
    vite,
    mountNotes: async () => {
      mountNotes = true;
      await React.act(async () => root.render(React.createElement(Probe)));
    },
    freshOwner: async () => {
      await React.act(async () => {
        if (root) root.unmount();
      });
      root = createRoot(container);
      await React.act(async () => root.render(React.createElement(Probe)));
    },
    unmount: async () => {
      await React.act(async () => root.unmount());
      root = null;
    },
    notes,
    home,
    meeting: await vite.ssrLoadModule("/stores/meetingRecordingStore"),
    setDialogOpen: (open) => {
      dialogOpen = open;
    },
    keydown: async (over) => {
      let prevented = false;
      const event = {
        key: "",
        code: "",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() {
          prevented = true;
        },
        ...over,
      };
      await React.act(async () => {
        for (const fn of listeners.get("keydown") ?? []) fn(event);
      });
      return prevented;
    },
    listenerCount: () => listeners.get("keydown")?.size,
    sidebar: await vite.ssrLoadModule("/hooks/useCollapsibleSidebar"),
    creates: await vite.ssrLoadModule("/hooks/useCreateNote"),
    storage,
    selectionWrites,
    navigation: () => tree.props.value,
    find: (predicate) => find(tree, predicate),
    chat: () => find(tree, (node) => typeof node.props?.onRequestHandled === "function")?.props,
    palette: () => find(tree, (node) => !!node.props?.onConversationSelect).props,
    view: () => find(tree, (node) => !!node.props?.onViewChange).props.activeView,
    toasts: (await vite.ssrLoadModule("/components/ui/notices")).toasts,
  };
}

test("final shell: a fresh owner without a restore cannot revive the retired owner's read", async (t) => {
  const pending = deferred();
  const h = await mount(t, { api: { getNote: () => pending.promise } });
  await React.act(async () => h.navigation().openNote(999));
  await h.unmount();
  h.storage.setItem("workspace.activeView", "home");
  h.storage.removeItem("workspace.lastNoteId");
  const generation = h.notes.getNoteNavigationGeneration();
  await h.freshOwner();
  assert.equal(h.notes.getNoteNavigationGeneration(), generation, "new owner admits no navigation");
  await React.act(async () => pending.resolve(fixtureNote(999)));
  assert.equal(h.notes.getNoteFromStore(999), null);
  assert.equal(h.notes.getActiveNoteIdValue(), null);
  assert.equal(h.view(), "home");
  assert.deepEqual(h.toasts, []);
});

for (const outcome of ["missing", "error"]) {
  test(`final shell: deferred ${outcome} cannot notify after unmount`, async (t) => {
    const pending = deferred();
    const h = await mount(t, {
      api: {
        getNote: async () => {
          await pending.promise;
          if (outcome === "error") throw new Error("retired failure");
          return null;
        },
      },
    });
    await React.act(async () => h.navigation().openNote(999));
    await h.unmount();
    pending.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(h.toasts, []);
  });
}

test("final EmbeddedChat tool cards use the real shell/store authority and caller lifetime", async (t) => {
  const pending = deferred();
  let reads = 0;
  const h = await mount(t, {
    api: {
      getNote: async (id) => {
        reads++;
        if (id === 998) return pending.promise;
        if (id === 404) return null;
        if (id === 500) throw new Error("fixture read failure");
        return { ...fixtureNote(id), space_id: 7, folder_id: null };
      },
    },
  });
  const { default: EmbeddedChat } = await h.vite.ssrLoadModule(
    "/components/notes/EmbeddedChat.tsx"
  );
  const { WorkspaceNavigationProvider } = await h.vite.ssrLoadModule(
    "/components/workspaceNavigation.tsx"
  );
  const host = createRoot({
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: globalThis.document,
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    removeChild() {},
    insertBefore() {},
  });
  let tree;
  const props = {
    mode: "floating",
    onModeChange() {},
    messages: [],
    agentState: { status: "idle" },
    onTextSubmit() {},
    onCancel() {},
  };
  function Probe() {
    tree = EmbeddedChat(props);
    return null;
  }
  let retired = false;
  t.after(async () => {
    if (!retired) await React.act(async () => host.unmount());
  });
  await React.act(async () =>
    host.render(
      React.createElement(
        WorkspaceNavigationProvider,
        { value: h.navigation() },
        React.createElement(Probe)
      )
    )
  );
  const open = (id) =>
    find(tree, (node) => typeof node.props?.onOpenNote === "function").props.onOpenNote(id);
  await React.act(async () => open(999));
  assert.equal(h.view(), "personal-notes");
  assert.equal(h.notes.getActiveNoteIdValue(), 999);
  assert.equal(h.notes.getNoteFromStore(999).space_id, 7);
  assert.equal(h.notes.getActiveFolderIdValue(), null);
  await React.act(async () => open(404));
  assert.equal(h.notes.getActiveNoteIdValue(), 999);
  assert.equal(h.toasts.at(-1).title, "workspace.noteMissing");
  await React.act(async () => open(500));
  assert.equal(h.notes.getActiveNoteIdValue(), 999);
  assert.equal(h.toasts.at(-1).title, "workspace.noteLoadError");
  await React.act(async () => open(998));
  await React.act(async () => h.navigation().openNote(997));
  await React.act(async () => pending.resolve(fixtureNote(998)));
  assert.equal(h.notes.getActiveNoteIdValue(), 997);
  assert.equal(h.notes.getNoteFromStore(998), null);
  const late = deferred();
  // The caller retires while the shell stays mounted, without a newer intent.
  globalThis.window.electronAPI.getNote = () => {
    reads++;
    return late.promise;
  };
  await React.act(async () => open(996));
  await React.act(async () => host.unmount());
  retired = true;
  const generation = h.notes.getNoteNavigationGeneration();
  await React.act(async () => late.resolve(fixtureNote(996)));
  assert.equal(h.notes.getActiveNoteIdValue(), 997);
  assert.equal(h.notes.getNoteFromStore(996), null);
  assert.equal(h.notes.getNoteNavigationGeneration(), generation);
  const before = reads;
  await React.act(async () =>
    h.toasts.find((value) => value.title === "workspace.noteLoadError").actions[0].onClick()
  );
  assert.equal(reads, before, "old caller Retry cannot read again");
});

for (const launch of [false, true]) {
  test(`final shell lifetime: deferred ${launch ? "restore" : "open"} cannot mutate or notify after unmount`, async (t) => {
    const fetch = deferred();
    const h = await mount(t, {
      initialStorage: launch
        ? { "workspace.activeView": "personal-notes", "workspace.lastNoteId": "999" }
        : {},
      api: { getNote: () => fetch.promise },
    });
    let opening;
    if (!launch)
      await React.act(async () => {
        opening = h.navigation().openNote(999);
      });
    await h.unmount();
    const generation = h.notes.getNoteNavigationGeneration();
    fetch.resolve(fixtureNote(999));
    await opening;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.notes.getNoteFromStore(999), null);
    assert.equal(h.notes.getActiveNoteIdValue(), null);
    assert.equal(h.notes.getNoteNavigationGeneration(), generation);
    assert.deepEqual(h.toasts, []);
  });
}

test("final restore failure keeps saved target and offers a truthful localized Retry", async (t) => {
  let reads = 0;
  const h = await mount(t, {
    initialStorage: { "workspace.activeView": "personal-notes", "workspace.lastNoteId": "999" },
    api: {
      getNote: async () => {
        if (++reads === 1) throw new Error("fixture failure");
        return fixtureNote(999);
      },
    },
  });
  assert.equal(h.storage.getItem("workspace.lastNoteId"), "999");
  assert.equal(h.notes.getActiveNoteIdValue(), null);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].title, "workspace.noteLoadError");
  assert.equal(h.toasts[0].actions[0].label, "common.retry");
  await React.act(async () => h.toasts[0].actions[0].onClick());
  assert.equal(h.notes.getActiveNoteIdValue(), 999);
  assert.equal(h.storage.getItem("workspace.lastNoteId"), "999");
});

test("shell waits for saved-note restore before persisting, including StrictMode replay", async (t) => {
  const fetch = deferred();
  let reads = 0;
  const h = await mount(t, {
    strict: true,
    initialStorage: { "workspace.activeView": "personal-notes", "workspace.lastNoteId": "999" },
    api: {
      getNote: () => {
        reads++;
        return fetch.promise;
      },
    },
  });
  assert.equal(h.storage.getItem("workspace.lastNoteId"), "999");
  assert.equal(reads, 1);
  await React.act(async () => fetch.resolve(fixtureNote(999)));
  assert.equal(h.notes.getActiveNoteIdValue(), 999);
  assert.equal(h.view(), "personal-notes");
  assert.equal(h.storage.getItem("workspace.lastNoteId"), "999");
});

test("native pending selection supersedes saved-note restore and is persisted", async (t) => {
  const fetch = deferred();
  const h = await mount(t, {
    initialStorage: { "workspace.activeView": "personal-notes", "workspace.lastNoteId": "999" },
    api: {
      getNote: () => fetch.promise,
      getPendingNoteNavigation: async () => ({ noteId: 5, folderId: 2 }),
    },
  });
  assert.equal(h.notes.getActiveNoteIdValue(), 5);
  await React.act(async () => fetch.resolve(fixtureNote(999)));
  assert.equal(h.notes.getNoteFromStore(999), null);
  assert.equal(h.storage.getItem("workspace.lastNoteId"), "5");
});

test("a newer view intent fences palette fetch while retaining the existing selection", async (t) => {
  const fetch = deferred();
  const h = await mount(t, {
    api: { getNote: (id) => (id === 999 ? fetch.promise : Promise.resolve(fixtureNote(id))) },
  });
  await React.act(async () => h.navigation().openNote(7));
  await React.act(async () => h.palette().onNoteSelect(999));
  await React.act(async () => h.navigation().openView("insights"));
  await React.act(async () => fetch.resolve(fixtureNote(999)));
  assert.equal(h.notes.getActiveNoteIdValue(), 7);
  assert.equal(h.notes.getNoteFromStore(999), null);
  assert.equal(h.view(), "insights");
  assert.equal(h.storage.getItem("workspace.activeView"), "insights");
  assert.deepEqual(h.toasts, []);
});

test("palette transcript focus resets Home filters and missing notes show the localized notice", async (t) => {
  const h = await mount(t, { api: { getNote: async () => null } });
  h.home.setHomeQuery("hidden");
  h.home.setHomeFilter("failed");
  await React.act(async () => h.palette().onTranscriptSelect(311));
  assert.equal(h.home.useHomeViewStore.getState().focusTranscriptId, 311);
  assert.equal(h.home.useHomeViewStore.getState().filter, "all");
  assert.equal(h.home.useHomeViewStore.getState().query, "");
  await React.act(async () => h.palette().onNoteSelect(404));
  assert.deepEqual(h.toasts, [{ kind: "notice", title: "workspace.noteMissing" }]);
});

test("chat request seed types preserve queue reset versus focus semantics without sending", async () => {
  const { seedForRequest } = await import("../../src/components/chat/chatRequest.ts");
  assert.deepEqual(seedForRequest({ kind: "new", nonce: 1, draft: "Draft only" }), {
    nonce: 1,
    text: "Draft only",
    resetQueue: true,
  });
  assert.deepEqual(seedForRequest({ kind: "open", nonce: 2, conversationId: 7 }), {
    nonce: 2,
    resetQueue: true,
  });
  assert.deepEqual(seedForRequest({ kind: "focus", nonce: 3 }), { nonce: 3, resetQueue: false });
});

test("shell delivers each chat request and clears it before leaving and returning", async (t) => {
  const h = await mount(t);
  await React.act(async () => h.navigation().startChat({ draft: "Only a draft" }));
  assert.equal(h.view(), "chat");
  assert.deepEqual(h.chat().request, { kind: "new", draft: "Only a draft", nonce: 1 });
  assert.equal(h.chat().onOpenSettings, h.navigation().openSettings);
  await React.act(async () => h.chat().onRequestHandled());
  assert.equal(h.chat().request, null);
  await React.act(async () => h.navigation().openView("home"));
  await React.act(async () => h.navigation().openView("chat"));
  assert.equal(h.chat().request, null, "a handled request cannot replay on remount");
  await React.act(async () => h.navigation().openConversation(7));
  assert.deepEqual(h.chat().request, { kind: "open", conversationId: 7, nonce: 2 });
  await React.act(async () => h.chat().onRequestHandled());
  await React.act(async () => h.navigation().focusAssistant());
  assert.deepEqual(h.chat().request, { kind: "focus", nonce: 3 });
});

test("the single global shortcut listener delivers fresh chat requests and blocks dialogs and IME", async (t) => {
  const fetch = deferred();
  const h = await mount(t, { api: { getNote: () => fetch.promise } });
  await React.act(async () => h.navigation().openNote(99));
  assert.equal(h.listenerCount(), 1);
  assert.equal(await h.keydown({ key: "3", code: "Digit3" }), true);
  await React.act(async () => fetch.resolve(fixtureNote(99)));
  assert.equal(h.view(), "chat");
  assert.equal(h.notes.getNoteFromStore(99), null, "shortcut retains the Task3 navigation fence");
  assert.equal(await h.keydown({ key: "N", code: "KeyN", shiftKey: true }), true);
  assert.deepEqual(h.chat().request, { kind: "new", draft: undefined, nonce: 1 });
  await React.act(async () => h.chat().onRequestHandled());
  assert.equal(await h.keydown({ key: "/", code: "Slash" }), true);
  assert.deepEqual(h.chat().request, { kind: "focus", nonce: 2 });
  assert.equal(h.listenerCount(), 1, "state changes do not add listeners");
  h.setDialogOpen(true);
  assert.equal(await h.keydown({ key: "1", code: "Digit1" }), false);
  assert.equal(h.view(), "chat");
  h.setDialogOpen(false);
  assert.equal(await h.keydown({ key: "1", code: "Digit1", isComposing: true }), false);
  assert.equal(await h.keydown({ key: "1", code: "Digit1", defaultPrevented: true }), false);
  assert.equal(await h.keydown({ key: "\\", code: "Backslash" }), true);
  assert.equal(h.sidebar.toggles, 1);
  assert.equal(await h.keydown({ key: "n", code: "KeyN" }), true);
  assert.equal(h.creates.creates, 1, "Cmd+N creates a note even from Chat");
  assert.equal(await h.keydown({ key: "U", code: "KeyU", shiftKey: true }), true);
  assert.equal(h.view(), "upload");
});

test("real shell Record meeting admits one create/start through deferred save and activation, then reopens the live note", async (t) => {
  const save = deferred();
  const activation = deferred();
  let saves = 0;
  let subscriptions = 0;
  let microphoneChecks = 0;
  const h = await mount(t, {
    realCreateNote: true,
    api: {
      saveNote: () => {
        saves++;
        return saves === 1
          ? save.promise
          : Promise.resolve({ success: true, note: fixtureNote(20) });
      },
      onDictationLifecycleChanged: () => {
        subscriptions++;
        return () => {};
      },
      checkMicrophoneAccess: async () => {
        microphoneChecks++;
        return { granted: true };
      },
    },
  });
  h.meeting.setActivation(activation.promise);
  const retainedRecordMeeting = h.navigation().recordMeeting;
  await React.act(async () => {
    h.navigation().recordMeeting();
    h.navigation().recordMeeting();
  });
  assert.equal(saves, 1);
  await React.act(async () => save.resolve({ success: true, note: fixtureNote(19) }));
  assert.equal(h.meeting.starts.length, 1);
  await React.act(async () => h.navigation().recordMeeting());
  assert.equal(saves, 1, "startup retains create admission");
  await React.act(async () => h.navigation().newNote());
  assert.equal(saves, 2, "plain note bypasses recording admission");
  assert.equal(h.meeting.starts.length, 1, "plain note never starts capture");
  assert.equal(h.notes.getActiveNoteIdValue(), 20);
  await React.act(async () => activation.resolve(true));
  assert.equal(h.notes.getActiveNoteIdValue(), 20, "startup leaves the newer plain note selected");
  await React.act(async () => h.navigation().openNote(27));
  await React.act(async () => h.navigation().openView("home"));
  await React.act(async () => retainedRecordMeeting());
  assert.equal(h.notes.getActiveNoteIdValue(), 19);
  assert.equal(h.notes.getActiveFolderIdValue(), 2);
  assert.equal(h.view(), "personal-notes");
  assert.equal(saves, 2);
  assert.equal(h.meeting.starts.length, 1);
  assert.equal(subscriptions, 1, "one shared capture lifecycle subscription");
  assert.equal(microphoneChecks, 1, "one shared capture permission check");
});

test("real shell shortcuts distinguish plain New note from Record meeting", async (t) => {
  let saves = 0;
  const h = await mount(t, {
    realCreateNote: true,
    api: { saveNote: async () => ({ success: true, note: fixtureNote(++saves) }) },
  });
  await h.keydown({ key: "n", code: "KeyN" });
  assert.equal(saves, 1);
  assert.equal(h.meeting.starts.length, 0);
  await h.keydown({ key: "M", code: "KeyM", shiftKey: true });
  assert.equal(saves, 2);
  assert.equal(h.meeting.starts.length, 1);
  assert.equal(h.meeting.starts[0].noteId, 2);
});

test("recording startup does not delay opening the created note or reclaim a newer view", async (t) => {
  const activation = deferred();
  const h = await mount(t, {
    realCreateNote: true,
    api: { saveNote: async () => ({ success: true, note: fixtureNote(18) }) },
  });
  h.meeting.setActivation(activation.promise);
  await React.act(async () => h.navigation().recordMeeting());
  assert.equal(h.view(), "personal-notes", "creation opens before async audio startup finishes");
  await React.act(async () => h.navigation().openView("insights"));
  await React.act(async () => activation.resolve(true));
  assert.equal(h.view(), "insights", "startup completion does not navigate again");
});

for (const folder of [2, null]) {
  for (const order of ["read-first", "mount-first"]) {
    test(`ordinary real shell/Notes ${folder === null ? "root" : "folder"} overview: ${order} rejection cannot persist an unrelated selection`, async (t) => {
      const pending = deferred();
      let reads = 0;
      const h = await mount(t, {
        realNotes: true,
        api: {
          getSpaces: async () => [{ id: 1, kind: "private", name: "Personal" }],
          getFolders: async () => [{ id: 2, space_id: 1, name: "Work", is_default: 1 }],
          getNotes: async (_type, _limit, folderId) => [
            { ...fixtureNote(folderId === null ? 2 : 1), folder_id: folderId },
          ],
          getNote: async () => {
            if (++reads === 1) await pending.promise;
            if (reads <= 2) throw new Error("local read unavailable");
            return { ...fixtureNote(500), folder_id: folder };
          },
        },
      });
      await React.act(async () => h.notes.initializeNotesTree());
      assert.equal(h.notes.getActiveNoteIdValue(), 1, "successful ordinary startup control");
      await React.act(async () => h.notes.navigateToContainer(1, folder));
      await React.act(async () => h.navigation().openView(folder === null ? "chat" : "home"));
      h.selectionWrites.length = 0;
      await React.act(async () => h.navigation().openNote(500));
      if (order === "mount-first") {
        await h.mountNotes();
        assert.equal(
          h.notes.getActiveNoteIdValue(),
          null,
          "real Notes initializer cannot select while read is pending"
        );
      }
      await React.act(async () => pending.resolve());
      if (order === "read-first") await h.mountNotes();
      assert.equal(h.notes.getActiveNoteIdValue(), null);
      assert.equal(h.notes.getActiveFolderIdValue(), folder);
      assert.equal(h.view(), "personal-notes");
      assert.ok(
        h.selectionWrites.every((value) => value === null),
        JSON.stringify(h.selectionWrites)
      );
      assert.equal(h.storage.getItem("workspace.lastNoteId"), null);
      assert.equal(h.toasts.at(-1).title, "workspace.noteLoadError");
      assert.equal(h.toasts.at(-1).actions[0].label, "common.retry");
      await React.act(async () => h.toasts.at(-1).actions[0].onClick());
      assert.equal(h.notes.getActiveNoteIdValue(), null, "Retry rejection preserves overview");
      assert.ok(h.selectionWrites.every((value) => value === null));
      await React.act(async () => h.toasts.at(-1).actions[0].onClick());
      assert.equal(h.notes.getActiveNoteIdValue(), 500);
      assert.equal(h.storage.getItem("workspace.lastNoteId"), "500");
      assert.equal(reads, 3);
    });
  }
}

// Full-app M1: a container jump lands on its overview on every surface, even
// when Notes mounts after it (from Home or Chat), as it does from inside Notes.
for (const from of ["home", "chat"]) {
  for (const folder of [null, 2]) {
    test(`openFolder from ${from} lands on the ${folder === null ? "Space" : "folder"} overview after Notes mounts`, async (t) => {
      const h = await mount(t, {
        realNotes: true,
        api: {
          getSpaces: async () => [{ id: 1, kind: "private", name: "Personal" }],
          getFolders: async () => [{ id: 2, space_id: 1, name: "Work", is_default: 1 }],
          getNotes: async (_type, _limit, folderId) => [
            { ...fixtureNote(folderId === null ? 2 : 1), folder_id: folderId },
          ],
        },
      });
      await React.act(async () => h.notes.initializeNotesTree());
      assert.equal(h.notes.getActiveNoteIdValue(), 1, "ordinary startup still selects first note");
      await React.act(async () => h.navigation().openView(from));
      await React.act(async () => h.navigation().openFolder(1, folder));
      await h.mountNotes();
      assert.equal(h.view(), "personal-notes");
      assert.equal(h.notes.getActiveNoteIdValue(), null, "the overview, not a first note");
      assert.equal(h.notes.getActiveFolderIdValue(), folder);
      // Opening a note afterwards releases the overview hold.
      await React.act(async () => h.notes.setActiveNoteId(1));
      await React.act(async () => h.notes.initializeNotesTree());
      assert.equal(h.notes.getActiveNoteIdValue(), 1);
    });
  }
}

// Loqui Margin: breadcrumb ancestors are real controls that reuse openFolder,
// and the rail's Search opens the same palette as ⌘K.
test("Notes / Folder crumbs open the Space and folder overviews; the current note is not a control", async (t) => {
  const h = await mount(t, {
    realNotes: true,
    api: {
      getSpaces: async () => [{ id: 1, kind: "private", name: "Personal" }],
      getFolders: async () => [{ id: 2, space_id: 1, name: "Work", is_default: 1 }],
      getNotes: async (_type, _limit, folderId) => [
        { ...fixtureNote(folderId === null ? 2 : 1), folder_id: folderId },
      ],
    },
  });
  await React.act(async () => h.notes.initializeNotesTree());
  await React.act(async () => h.navigation().openView("personal-notes"));
  await h.mountNotes();
  const bar = () => h.find((node) => typeof node.props?.onSelectCrumb === "function").props;
  assert.deepEqual(bar().breadcrumb.length, 3);
  assert.equal(bar().canSelectCrumb(0), true);
  assert.equal(bar().canSelectCrumb(1), true);
  assert.equal(bar().canSelectCrumb(2), false);

  await React.act(async () => bar().onSelectCrumb(1));
  assert.equal(h.view(), "personal-notes");
  assert.equal(h.notes.getActiveNoteIdValue(), null, "the folder overview");
  assert.equal(h.notes.getActiveFolderIdValue(), 2);

  await React.act(async () => h.notes.setActiveNoteId(1));
  await React.act(async () => bar().onSelectCrumb(0));
  assert.equal(h.notes.getActiveNoteIdValue(), null, "the Space overview");
  assert.equal(h.notes.getActiveFolderIdValue(), null);
});

test("outside Notes no crumb is a control, and the rail's Search opens the palette", async (t) => {
  const h = await mount(t);
  const bar = h.find((node) => typeof node.props?.onSelectCrumb === "function").props;
  assert.equal(bar.canSelectCrumb(0), false);
  assert.equal(h.palette().open, false);
  const sidebar = h.find((node) => typeof node.props?.onOpenSearch === "function").props;
  await React.act(async () => sidebar.onOpenSearch());
  assert.equal(h.palette().open, true);
});
