process.env.TZ = "UTC";
const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { mountComponent } = require("../helpers/harness/mountComponent");
const { row } = require("../helpers/harness/historyFixture");

// The real HistoryView, margin and rows under a fake DOM whose elements report
// a width. Only IPC records and workspace navigation are fixtures.
const NAVIGATION_MOCK = `
export const useWorkspaceNavigation = () => globalThis.__homeNavigation;
export const WorkspaceNavigationProvider = ({ children }) => children;
export const INERT_WORKSPACE_NAVIGATION = {};
`;

const HISTORY = [
  row(30, { text: "Send the Linux build to Maya.", raw_text: "um send the linux build to maya" }),
  row(29, {
    timestamp: "2026-10-14 19:30:00",
    status: "failed",
    text: "",
    error_code: "OFFLINE",
    error_message: "Network unreachable",
  }),
  row(28, { timestamp: "2026-10-14 19:00:00", status: "discarded", audio_duration_ms: 12000 }),
];
const MEETING = {
  id: 7,
  title: "Design sync",
  content: "# Agenda\n- Linux build\nShip on Thursday",
  note_type: "meeting",
  updated_at: "2026-10-14 18:00:00",
  audio_duration_seconds: 872,
};

function sized(width) {
  return () => {
    const document = globalThis.document;
    const create = document.createElement;
    document.createElement = (tag) => {
      const node = create(tag);
      node.getBoundingClientRect = () => ({ width, height: 800, top: 0, left: 0 });
      node.scrollIntoView = () => {};
      node.querySelectorAll = (selector) => {
        const attr = /^\[([\w-]+)\]$/.exec(selector)?.[1];
        const out = [];
        const visit = (current) => {
          for (const child of current.childNodes) {
            if (child.nodeType === 1 && attr in child.attributes) out.push(child);
            visit(child);
          }
        };
        if (attr) visit(node);
        return out;
      };
      return node;
    };
  };
}

async function mountHome(t, { width = 1200, history = HISTORY, notes = [MEETING] } = {}) {
  const copies = [];
  const retries = [];
  const opened = [];
  const settings = [];
  globalThis.__homeNavigation = { openNote: (id) => opened.push(id), newNote() {} };
  t.after(() => delete globalThis.__homeNavigation);
  const props = {
    capture: { kind: "ready", source: null, startedAt: null, offlineReason: null },
    history,
    isLoading: false,
    hotkey: "Control+Super",
    aiCTADismissed: true,
    useCleanupModel: true,
    showDiscarded: true,
    setAiCTADismissed() {},
    copyToClipboard: (text) => copies.push(text),
    deleteTranscription() {},
    clearAllTranscriptions() {},
    onOpenSettings: (section) => settings.push(section),
    onOpenIntegrations() {},
    onShowAudioInFolder() {},
    onRetryTranscription: async (id, options) => {
      retries.push([id, options]);
    },
    onToggleDiscarded() {},
  };
  const ui = await mountComponent(t, "/components/HistoryView.tsx", {
    api: { getTranscriptions: async () => [], getNotes: async () => notes },
    mocks: { "/workspaceNavigation": NAVIGATION_MOCK },
    props,
    // Timers are recorded, not run: "Copied" and the landing ring stay put.
    windowProps: { setTimeout: () => 1, clearTimeout() {} },
    beforeImport: sized(width),
  });
  // Let the recent-notes read settle.
  await React.act(async () => new Promise((resolve) => setImmediate(resolve)));
  const margin = () => ui.byAttr("data-home-margin")[0];
  const within = (root, predicate) => {
    let found = null;
    const visit = (node) => {
      if (found) return;
      if (node.nodeType === 1 && predicate(node)) found = node;
      else for (const child of node.childNodes ?? []) visit(child);
    };
    visit(root);
    return found;
  };
  const marginButton = (text) =>
    within(
      margin(),
      (node) =>
        node.tagName === "BUTTON" &&
        (node.textContent.includes(text) || node.attributes["aria-label"] === text)
    );
  const choose = (key) => ui.click(ui.byAttr("data-home-select", key)[0]);
  return { ui, margin, marginButton, choose, copies, retries, opened, settings };
}

test("a wide Home splits into the list and a margin showing the newest dictation", async (t) => {
  const h = await mountHome(t);
  assert.equal(h.ui.byAttr("data-layout", "split").length, 1);
  const text = h.margin().textContent;
  assert.match(text, /table\.kind\.dictation/);
  assert.match(text, /Send the Linux build to Maya\./);
  assert.match(text, /setupFlow\.cleanup\.original[\s\S]*um send the linux build to maya/);
  assert.match(text, /upcoming\.title/, "Coming up stays in the margin");
  const chosen = h.ui.byAttr("data-selected", "true");
  assert.deepEqual(
    chosen.map((node) => node.attributes["data-transcript-id"]),
    ["30"]
  );
  assert.equal(h.ui.byAttr("data-home-select", "t:30")[0].attributes["aria-current"], "true");
});

test("the margin copies the result and the original with the real copy action", async (t) => {
  const h = await mountHome(t);
  await h.ui.click(h.marginButton("controlPanel.history.copyText"));
  assert.match(h.margin().textContent, /common\.copied/, "the button confirms in words");
  await h.ui.click(h.marginButton("controlPanel.history.copyRawTranscript"));
  assert.deepEqual(h.copies, ["Send the Linux build to Maya.", "um send the linux build to maya"]);
});

test("choosing a row moves the margin without copying, and recovery leads for failed captures", async (t) => {
  const h = await mountHome(t);
  await h.choose("t:29");
  assert.deepEqual(h.copies, [], "choosing is not copying");
  const failed = h.margin().textContent;
  assert.match(failed, /controlPanel\.history\.transcriptionFailed/);
  assert.match(failed, /Network unreachable/);
  assert.match(failed, /controlPanel\.history\.failedOffline/);
  assert.doesNotMatch(failed, /setupFlow\.cleanup\.original/);
  await h.ui.click(h.marginButton("controlPanel.history.retryTranscription"));
  await h.choose("t:28");
  assert.match(h.margin().textContent, /controlPanel\.history\.discarded\.badge/);
  await h.ui.click(h.marginButton("controlPanel.history.discarded.recover"));
  assert.deepEqual(h.retries, [
    [29, { isRecover: false }],
    [28, { isRecover: true }],
  ]);
});

test("an in-flight retry stays locked in both the list and the preview across selections", async (t) => {
  const h = await mountHome(t);
  const retry = Promise.withResolvers();
  await h.ui.rerender({ onRetryTranscription: () => retry.promise });
  await h.choose("t:29");
  const action = () => h.marginButton("controlPanel.history.retryTranscription");
  await h.ui.click(action());
  const menus = () => h.ui.byAttr("aria-label", "controlPanel.history.moreActions");
  assert.equal(menus().filter((node) => h.ui.props(node).disabled).length, 2);
  await h.choose("t:30");
  assert.equal(h.ui.props(h.ui.byAttr("data-margin-create-note")[0]).disabled, false);
  await h.choose("t:29");
  assert.equal(h.ui.props(action()).disabled, true);
  await React.act(async () => retry.resolve());
  assert.equal(h.ui.props(action()).disabled, false);
});

test("a chosen meeting previews its notes and opens through the real navigation", async (t) => {
  const h = await mountHome(t);
  await h.choose("n:7");
  const text = h.margin().textContent;
  assert.match(text, /table\.kind\.meeting/);
  assert.match(text, /Design sync/);
  assert.match(text, /Agenda[\s\S]*Linux build[\s\S]*Ship on Thursday/);
  assert.match(text, /14:32/, "meeting length");
  await h.ui.click(h.marginButton("agentMode.tools.openNote"));
  assert.deepEqual(h.opened, [7]);
  // Enter on the chosen row opens it too; on another row it only chooses.
  const list = h.ui.byAttr("data-home-list")[0];
  await h.ui.press(list, "Enter", { target: h.ui.byAttr("data-home-select", "n:7")[0] });
  assert.deepEqual(h.opened, [7, 7]);
});

test("arrow keys walk the list and the margin follows", async (t) => {
  const h = await mountHome(t);
  const list = h.ui.byAttr("data-home-list")[0];
  await h.ui.press(list, "ArrowDown", { target: h.ui.byAttr("data-home-select", "t:30")[0] });
  assert.match(h.margin().textContent, /controlPanel\.history\.transcriptionFailed/);
  await h.ui.press(list, "End", { target: h.ui.byAttr("data-home-select", "t:29")[0] });
  assert.match(h.margin().textContent, /Design sync/);
  await h.ui.press(list, "ArrowUp", { target: h.ui.byAttr("data-home-select", "n:7")[0] });
  assert.match(h.margin().textContent, /controlPanel\.history\.discarded\.badge/);
});

test("deleting the chosen dictation hands the margin to the next entry", async (t) => {
  const h = await mountHome(t);
  await h.choose("t:29");
  await h.ui.rerender({ history: HISTORY.filter((item) => item.id !== 29) });
  assert.match(h.margin().textContent, /controlPanel\.history\.discarded\.badge/);
});

test("until something is chosen the margin follows a new dictation, even inside a session", async (t) => {
  const h = await mountHome(t);
  const fresh = row(31, { timestamp: "2026-10-14 19:53:00", text: "Book the room for Thursday." });
  await h.ui.rerender({ history: [fresh, ...HISTORY] });
  assert.match(h.margin().textContent, /Book the room for Thursday\./);
  const session = h.ui.byAttr("data-session", "session-31")[0];
  const header = session.childNodes.find((node) => node.tagName === "BUTTON");
  assert.equal(header.attributes["aria-expanded"], "false");
  assert.equal(header.attributes["data-selected"], "true", "the collapsed session holds it");
});

test("a deep link chooses its dictation for the margin", async (t) => {
  const h = await mountHome(t);
  const home = await h.ui.vite.ssrLoadModule("/stores/homeViewStore.ts");
  await React.act(async () => home.requestTranscriptFocus(28));
  assert.match(h.margin().textContent, /controlPanel\.history\.discarded\.badge/);
  await React.act(async () => home.useHomeViewStore.setState({ focusTranscriptId: null }));
});

test("a narrow Home keeps one column with inline rows and no margin", async (t) => {
  const h = await mountHome(t, { width: 600 });
  assert.equal(h.ui.byAttr("data-layout", "single").length, 1);
  assert.equal(h.ui.byAttr("data-home-margin").length, 0);
  assert.equal(h.ui.byAttr("data-home-select").length, 0, "rows keep their own actions");
  assert.equal(h.ui.byAttr("data-selected").length, 0);
  // The calendar stays reachable through the strip's next-meeting chip.
  assert.doesNotMatch(h.ui.text(), /upcoming\.title/);
});

test("an empty wide Home still offers Coming up in its margin", async (t) => {
  const h = await mountHome(t, { history: [], notes: [] });
  assert.match(h.margin().textContent, /upcoming\.title/);
  assert.equal(h.ui.byAttr("data-preview-kind").length, 0);
  assert.match(h.ui.text(), /controlPanel\.history\.empty/);
});

test("labels the margin uses exist in every locale", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "../../src/locales");
  const keys = [
    "table.kind.dictation",
    "table.kind.note",
    "table.kind.meeting",
    "routes.names.translation",
    "setupFlow.cleanup.original",
    "agentMode.tools.openNote",
    "transcriptionPreview.label",
    "notes.list.newNote",
    "common.copy",
    "common.copied",
    "controlPanel.history.dateGroups.today",
  ];
  for (const lang of fs.readdirSync(root)) {
    const file = path.join(root, lang, "translation.json");
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const key of keys) {
      const value = key.split(".").reduce((node, part) => node?.[part], json);
      assert.equal(typeof value, "string", `${lang}: ${key}`);
    }
  }
});
