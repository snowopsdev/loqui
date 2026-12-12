const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const { reactI18nextMock } = require("../lib/i18nTestMock");
const { parseRules } = require("../helpers/harness/cssRules");

// The Margin meeting note: the editable page and its lavender source
// transcript. Rendered through Vite with the production NoteEditor and
// MeetingTranscriptChat; only preload-backed hooks, stores and the TipTap
// editor (which needs a DOM) are replaced.
const repoRoot = path.join(__dirname, "../..");
const read = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8");

const NULL = "export default function Leaf() { return null; }";

async function renderNoteEditor(t, props = {}) {
  installBrowserGlobals(t);
  const vite = await createRendererServer(t, {
    noExternal: ["react-i18next"],
    cachePrefix: "loqui-margin-note-layout-test-",
    mockModules: {
      "react-i18next": reactI18nextMock(),
      "/ui/RichTextEditor": `import React from 'react';
        export function RichTextEditor(props) {
          return React.createElement('div', {
            'data-editor': props.disabled ? 'read-only' : 'writable',
            'data-has-ref': props.editorRef ? 'yes' : 'no',
          }, props.value);
        }`,
      "/hooks/useEmbeddedChat": `export function useEmbeddedChat() {
        return { messages: [], agentState: 'idle', sendMessage() {}, cancelStream() {},
          noteConversations: [], activeConversationId: null, switchConversation() {}, startNewChat() {} };
      }`,
      "/chat/chatRouteKey": "export const useChatRouteKey = () => 'route';",
      "/hooks/useWorkspaceActive": "export const useWorkspaceActive = () => true;",
      "/hooks/useUiLocale": "export const useUiLocale = () => 'en';",
      "/stores/noteStore": "export const useSpaces = () => [];",
      "/stores/noteFocusRequest": "export function useNoteTitleFocus() {}",
      "/stores/meetingRecordingStore": `
        const state = { segments: [], micPartial: '', systemPartial: '', systemPartialSpeakerId: null,
          systemPartialSpeakerName: null, completedDiarization: null, recordingStartedAt: null, currentMicLevel: 0 };
        export const getMicAnalyser = () => null;
        export const useMeetingRecordingStore = (selector) => selector(state);
        useMeetingRecordingStore.getState = () => state;
        useMeetingRecordingStore.setState = () => {};`,
      "/NoteParticipants": NULL,
      "/EmbeddedChat": NULL,
      "/NoteBottomBar": NULL,
      "/ActionProcessingOverlay": NULL,
    },
  });
  const mod = await vite.ssrLoadModule("/components/notes/NoteEditor.tsx");
  return renderToStaticMarkup(
    createElement(mod.default, {
      note: {
        id: 7,
        title: "Design review",
        content: "First run",
        transcript: null,
        participants: null,
        created_at: "2026-12-12 12:00:00",
        folder_id: 1,
        space_id: null,
      },
      onTitleChange() {},
      onContentChange() {},
      isSaving: false,
      isRecording: false,
      isProcessing: false,
      onStartRecording() {},
      onStopRecording() {},
      onExportNote() {},
      onExportTranscript() {},
      ...props,
    })
  );
}

const transcript = JSON.stringify([
  { text: "What can we show while the model downloads?", source: "system", speaker: "speaker_0" },
  { text: "Move the mic check before the download.", source: "system", speaker: "speaker_1" },
]);

test("a meeting note sets its transcript beside the page, both mounted once", async (t) => {
  const html = await renderNoteEditor(t, {
    note: {
      id: 7,
      title: "Design review",
      content: "First run",
      transcript,
      participants: null,
      created_at: "2026-12-12 12:00:00",
      folder_id: 1,
      space_id: null,
    },
  });
  assert.match(html, /class="margin-note" data-layout="split"/);
  assert.equal(html.split('data-editor="writable"').length - 1, 1, "one writable editor");
  assert.match(html, /data-has-ref="yes"/, "the page editor is reachable for quotes");
  assert.equal(html.split('class="margin-note-source"').length - 1, 1);
  assert.match(html, /<section class="margin-note-source" aria-hidden="false"/);
  assert.doesNotMatch(html, /<section class="margin-note-source"[^>]*\sinert/);
  assert.doesNotMatch(html, /class="margin-note-body"[^>]*\shidden/);
  assert.doesNotMatch(html, /data-segment-value="transcript"/, "no tab for a pane in view");
  assert.match(html, /aria-pressed="true"[^>]*>.*?notes\.editor\.notes/s);
  // The passages offer quotes because the page can take them.
  assert.equal(html.split(">notes.margin.addToNotes<").length - 1, 2);
  assert.match(html, /<h2 id="[^"]+" class="margin-note-source-title">notes\.editor\.transcript/);
  // Transcript exports move into the transcript pane; the header keeps the note's.
  const source = html.slice(html.indexOf('<section class="margin-note-source"'));
  const head = html.slice(0, html.indexOf('class="margin-note-body"'));
  assert.match(source, /aria-label="notes\.editor\.export · notes\.editor\.transcript"/);
  assert.match(head, /aria-label="notes\.editor\.export · notes\.editor\.notes"/);
});

test("while an action rewrites the notes, passages offer no quotes", async (t) => {
  const html = await renderNoteEditor(t, {
    note: {
      id: 7,
      title: "Design review",
      content: "First run",
      transcript,
      participants: null,
      created_at: "2026-12-12 12:00:00",
      folder_id: 1,
      space_id: null,
    },
    actionProcessingState: "processing",
  });
  assert.match(html, /data-editor="read-only"/);
  assert.doesNotMatch(html, /notes\.margin\.addToNotes/);
});

test("a note without a source keeps one page and its Transcript tab", async (t) => {
  const html = await renderNoteEditor(t);
  assert.match(html, /class="margin-note" data-layout="single"/);
  assert.match(html, /data-segment-value="transcript"/);
  assert.doesNotMatch(html, /margin-note-source"/, "no empty lavender pane for a plain note");
  assert.equal(html.split('data-editor="writable"').length - 1, 1);
});

test("NoteEditor keeps one editor, one capture subscription and the live leaf", () => {
  const editor = read("src/components/notes/NoteEditor.tsx");
  assert.equal(editor.match(/editorRef=\{editorRef\}/g)?.length, 1);
  assert.equal(editor.match(/editorRef=\{enhancedEditorRef\}/g)?.length, 1);
  // Live segments are read only inside LiveMeetingTranscriptChat, so speech
  // never re-renders the page editor or drops its selection.
  const leaf = editor.slice(
    editor.indexOf("function LiveMeetingTranscriptChat("),
    editor.indexOf("interface NoteEditorProps")
  );
  for (const field of ["segments", "micPartial", "systemPartial"]) {
    const pattern = new RegExp(`useMeetingRecordingStore\\(\\(s\\) => s\\.${field}\\)`, "g");
    assert.equal(editor.match(pattern)?.length, 1, field);
    assert.equal(leaf.match(pattern)?.length, 1, `${field} outside the leaf`);
  }
  // Narrow windows hide a pane instead of unmounting it, so undo, caret and the
  // pending save survive switching between the page and the transcript.
  assert.match(editor, /className="margin-note-body" hidden=\{!showDoc\}/);
  // The transcript stays laid out while out of view, so the virtualizer keeps
  // its measurements; it leaves the focus order and accessibility tree.
  assert.match(editor, /inert=\{!showSource\}/);
  assert.match(editor, /aria-hidden=\{!showSource\}/);
  assert.match(editor, /import "\.\/marginNote\.css";/);
  assert.match(editor, /sidebarColumn=\{split \? 3 : 2\}/);
  assert.match(
    read("src/components/notes/EmbeddedChat.tsx"),
    /sidebarColumn === 3 \? "col-start-3" : "col-start-2"/
  );
});

test("the Margin note styles mirror for RTL, use shared motion and honour reduced motion", () => {
  const css = read("src/components/notes/marginNote.css");
  const rules = parseRules(css);
  const physical =
    /(?:^|;|\s)(?:left|right|margin-left|margin-right|padding-left|padding-right|border-left|border-right|text-align:\s*(?:left|right))\s*:/;
  for (const rule of rules) {
    assert.doesNotMatch(rule.body, physical, `${rule.selector} uses a physical side`);
    for (const [, duration] of rule.body.matchAll(/(?:transition|animation)[^;]*?(\d+m?s)\b/g)) {
      assert.fail(`${rule.selector} hard-codes ${duration}`);
    }
  }
  const timings = [...css.matchAll(/var\(--motion-([a-z-]+)\)/g)].map((m) => m[1]);
  for (const name of timings) {
    assert.ok(
      ["instant", "fast", "base", "ease-std", "ease-enter"].includes(name),
      `unexpected motion token ${name}`
    );
  }
  for (const role of ["paper", "source", "selected", "accent", "divider"]) {
    assert.match(css, new RegExp(`var\\(--margin-${role}, var\\(--color-`), role);
  }
  const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /animation: none/);
  assert.match(reduced, /transition: none/);
  assert.match(css, /\[dir="rtl"\] \.margin-jump-live/);
});
