const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { rendererOptions } = require("../helpers/harness/rendererMocks");

const VOICE_MOCK = {
  "/useVoiceDraft": `export const useVoiceDraft = () => ({ status: "idle", start() {}, stop() {}, cancel() {}, elapsed: 0, readLevel: () => 0, streamingOnlyProvider: false });`,
};

async function load(t, file) {
  installBrowserGlobals(t);
  const vite = await createRendererServer(t, rendererOptions("loqui-margin-chat-", VOICE_MOCK));
  return vite.ssrLoadModule(file);
}

const conversation = {
  id: 7,
  title: "Pricing follow-up",
  preview: "Thursday, not Monday",
  created_at: "2026-12-12 09:00:00",
  updated_at: "2026-12-12 09:30:00",
};

test("the active conversation is the current Margin entry; others are plain paper rows", async (t) => {
  const { default: ConversationItem } = await load(t, "/components/chat/ConversationItem.tsx");
  const render = (isActive) =>
    renderToStaticMarkup(
      createElement(ConversationItem, {
        conversation,
        isActive,
        onClick() {},
        onArchive() {},
        onDelete() {},
      })
    );
  const active = render(true);
  assert.match(active, /<button type="button" aria-current="true" class="margin-chat__entry /);
  assert.match(
    active,
    /<p dir="auto" class="margin-chat__entry-title [^"]*">Pricing follow-up<\/p>/
  );
  assert.match(active, /<p dir="auto" class="[^"]*">Thursday, not Monday<\/p>/);
  const idle = render(false);
  assert.doesNotMatch(idle, /aria-current/);
  assert.match(idle, /margin-chat__entry/);
  assert.doesNotMatch(
    active + idle,
    /bg-foreground\/5 dark:bg-foreground\/5/,
    "no legacy selection"
  );
});

test("Chat's composer is a Margin paper pill; other hosts keep the glass surface", async (t) => {
  const { ChatInput } = await load(t, "/components/chat/ChatInput.tsx");
  const props = { partialTranscript: "", agentState: "idle", onTextSubmit() {}, voiceDraft: true };
  const margin = renderToStaticMarkup(createElement(ChatInput, { ...props, surface: "margin" }));
  assert.match(margin, /margin-chat__composer/);
  assert.doesNotMatch(margin, /backdrop-blur-xl/);
  assert.match(margin, /focus-within:ring-2 focus-within:ring-ring/, "focus stays visible");
  const glass = renderToStaticMarkup(createElement(ChatInput, props));
  assert.doesNotMatch(glass, /margin-chat__composer/);
  assert.match(glass, /backdrop-blur-xl/);
});

test("found sources are accent links that open their note; activity keeps its states", async (t) => {
  const { ChatContextRail } = await load(t, "/components/chat/ChatContextRail.tsx");
  const opened = [];
  const element = createElement(ChatContextRail, {
    model: {
      pinned: [],
      found: [{ noteId: 17, title: "Pricing FAQ draft", kind: "note" }],
      activity: [{ key: "a", toolName: "search_notes", status: "executing", label: "Searching" }],
    },
    onUnpin() {},
    onOpenNote: (id) => opened.push(id),
  });
  const html = renderToStaticMarkup(element);
  assert.match(
    html,
    /class="margin-chat__source-link [^"]*"[\s\S]*Pricing FAQ draft[\s\S]*lucide-arrow-up-right/
  );
  assert.match(html, /<h2 class="margin-chat__margin-heading">chat\.rail\.inScope<\/h2>/);
  assert.doesNotMatch(html, /uppercase/);
  assert.match(html, /text-agent-text[^>]*>•/, "a running step keeps the agent colour");
});

test("cited sources keep their numerals and expose Margin hooks for title and quote", async (t) => {
  const { SourcesRow } = await load(t, "/components/chat/SourcesRow.tsx");
  const html = renderToStaticMarkup(
    createElement(SourcesRow, {
      sources: [
        { n: 2, noteId: 38, title: "Pricing review", kind: "meeting", date: null, quote: "" },
      ],
    })
  );
  assert.match(html, /text-agent-text[^>]*>2</);
  assert.match(html, /data-source-id="38"/);
  assert.match(
    html,
    /<span dir="auto" data-source-title="true" class="truncate">Pricing review<\/span>/
  );
});

test("Margin chat styles use shared tokens, motion tokens, logical sides and reduced motion", () => {
  for (const file of [
    "src/components/chat/marginChat.css",
    "src/components/commandSearch/marginSearch.css",
  ]) {
    const css = fs.readFileSync(path.join(__dirname, "../..", file), "utf8");
    for (const token of ["paper", "source", "selected", "accent", "divider"])
      assert.match(css, new RegExp(`var\\(--margin-${token},`), `${file} reads --margin-${token}`);
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${file} defines no raw colours`);
    assert.doesNotMatch(
      css,
      /\b(?:left|right)\s*:|margin-(?:left|right)|padding-(?:left|right)|border-(?:left|right)/,
      `${file} uses logical sides`
    );
    assert.doesNotMatch(css, /\b\d+ms\b/, `${file} times motion with tokens`);
    for (const motion of ["--motion-instant", "--motion-fast", "--motion-base"])
      assert.match(css, new RegExp(`var\\(${motion}\\)`), `${file} uses ${motion}`);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  }
  const view = fs.readFileSync(
    path.join(__dirname, "../../src/components/chat/ChatView.tsx"),
    "utf8"
  );
  assert.match(view, /import "\.\/marginChat\.css";/);
  assert.match(view, /surface="margin"/);
});
