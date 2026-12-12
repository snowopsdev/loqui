// Home margin → new note hand-off: dictated words become literal text in a new
// private note, opened only while the user is still on that dictation.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const i18next = require("i18next");
const { initReactI18next } = require("react-i18next");
const markdownit = require("markdown-it");
const taskLists = require("markdown-it-task-lists");
const { renderStatic } = require("../helpers/harness/reactSsr");

const ROOT = path.join(__dirname, "../..");
const helpers = () => import("../../src/components/home/dictationNote.ts");

// The note editor's parser: tiptap-markdown builds markdown-it's default preset
// with html and linkify off, and the task-list extension adds its plugin.
const editorMarkdown = markdownit({ html: false, linkify: false, breaks: false }).use(taskLists);

const decode = (html) =>
  html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

// Rendered as nothing but paragraphs of the original words.
function assertLiteral(markdown, lines) {
  const html = editorMarkdown.render(markdown).trim();
  const paragraphs = html.split("\n").filter(Boolean);
  assert.equal(paragraphs.length, lines.length, html);
  paragraphs.forEach((paragraph, index) => {
    const inner = paragraph.match(/^<p>(.*)<\/p>$/s)?.[1];
    assert.ok(inner !== undefined, `not a plain paragraph: ${paragraph}`);
    assert.doesNotMatch(inner, /<[a-z/]/i, `markup inside: ${paragraph}`);
    assert.equal(decode(inner), lines[index]);
  });
}

const HOSTILE = [
  "# Heading",
  "## also a heading",
  "> quoted",
  "- bullet",
  "+ plus bullet",
  "* star bullet",
  "1. ordered",
  "2) ordered paren",
  "2026. was a year",
  "- [ ] task box",
  "[x] checked",
  "**bold** and _italic_ and ~~struck~~ and ~sub~",
  "`code` and ``double``",
  "```js",
  "~~~",
  "---",
  "***",
  "___",
  "=====",
  "[link](https://example.com) and [ref][1]",
  "[1]: https://example.com",
  "![image](https://example.com/tracker.png)",
  "[@Ann](mention:ann%40example.com)",
  "<img src=x onerror=alert(1)>",
  "<script>alert(1)</script>",
  "<https://example.com> and <mail@example.com>",
  "&amp; &lt; &#60; &#x3C; &copy;",
  "a \\* escaped \\\\ backslash \\",
  "| a | b |",
  "|---|---|",
  "price is 5 > 3 and 2 < 4",
  "plain words, nothing special.",
];

test("hostile dictated Markdown and HTML stay literal text in the note editor", async () => {
  const { dictationNoteMarkdown } = await helpers();
  for (const line of HOSTILE) assertLiteral(dictationNoteMarkdown(line), [line]);
  // All at once, as one dictation with line breaks.
  assertLiteral(dictationNoteMarkdown(HOSTILE.join("\n")), HOSTILE);
});

test("indentation, blank lines and trailing spaces cannot open code or hard breaks", async () => {
  const { dictationNoteMarkdown } = await helpers();
  const markdown = dictationNoteMarkdown("    indented code?\r\n\r\n\tтab\n  first  \nsecond ");
  assertLiteral(markdown, ["indented code?", "тab", "first", "second"]);
  assert.equal(dictationNoteMarkdown("   \n\t\n"), "");
});

test("the title is the first dictated words, or the localized untitled label", async () => {
  const { dictationNoteTitle } = await helpers();
  assert.equal(
    dictationNoteTitle("Call the bank\nabout fees", "Untitled"),
    "Call the bank about fees"
  );
  assert.equal(
    dictationNoteTitle("one two three four five six seven", "Untitled"),
    "one two three four five six…"
  );
  assert.equal(dictationNoteTitle("   ", "Untitled"), "Untitled");
  const long = dictationNoteTitle("x".repeat(200), "Untitled");
  assert.ok(long.length <= 81 && long.endsWith("…"));
});

const dictation = (overrides = {}) => ({
  id: 41,
  text: "Remember the **milk**",
  raw_text: null,
  timestamp: "2026-12-12 10:00:00",
  created_at: "2026-12-12 10:00:00",
  has_audio: 1,
  audio_duration_ms: 2000,
  provider: "local",
  model: null,
  status: "completed",
  error_message: null,
  error_code: null,
  client_transcription_id: "c-41",
  cloud_id: null,
  sync_status: "synced",
  deleted_at: null,
  ...overrides,
});

test("only completed, retained dictations with words can seed a note", async () => {
  const { canCreateNoteFromDictation } = await helpers();
  assert.equal(canCreateNoteFromDictation(dictation(), true), true);
  assert.equal(canCreateNoteFromDictation(dictation(), false), false, "retention off");
  for (const status of ["failed", "discarded", "pending"])
    assert.equal(canCreateNoteFromDictation(dictation({ status }), true), false, status);
  assert.equal(canCreateNoteFromDictation(dictation({ text: "  \n " }), true), false);
  assert.equal(
    canCreateNoteFromDictation(dictation({ deleted_at: "2026-12-12 11:00:00" }), true),
    false
  );
});

test("leaving the dictation while saving keeps the note but never navigates", async () => {
  const { createNoteFromDictation } = await helpers();
  let here = true;
  const opened = [];
  const result = await createNoteFromDictation({
    text: "words",
    untitled: "Untitled",
    saveNote: async () => {
      here = false;
      return { success: true, note: { id: 3 } };
    },
    openNote: (id) => opened.push(id),
    isEligible: () => here,
  });
  assert.deepEqual(result, { status: "saved", noteId: 3 });
  assert.deepEqual(opened, []);
});

test("save failures and rejections report failure and open nothing", async () => {
  const { createNoteFromDictation } = await helpers();
  const opened = [];
  const base = {
    text: "words",
    untitled: "Untitled",
    openNote: (id) => opened.push(id),
    isEligible: () => true,
  };
  assert.deepEqual(
    await createNoteFromDictation({ ...base, saveNote: async () => ({ success: false }) }),
    { status: "failed" }
  );
  assert.deepEqual(
    await createNoteFromDictation({ ...base, saveNote: async () => ({ success: true }) }),
    { status: "failed" }
  );
  assert.deepEqual(
    await createNoteFromDictation({
      ...base,
      saveNote: async () => {
        throw new Error("db closed");
      },
    }),
    { status: "failed" }
  );
  assert.deepEqual(opened, []);
});

async function loadButton() {
  if (!i18next.isInitialized) {
    const en = JSON.parse(
      fs.readFileSync(path.join(ROOT, "src/locales/en/translation.json"), "utf8")
    );
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
  }
  const { CreateNoteFromDictation } =
    await import("../../src/components/home/CreateNoteFromDictation.tsx");
  return CreateNoteFromDictation;
}

test("the margin offers the existing translated Create note action only when it can act", async () => {
  const CreateNoteFromDictation = await loadButton();
  const html = renderStatic(CreateNoteFromDictation, { item: dictation(), className: "pill" });
  assert.match(html, /<button type="button" data-margin-create-note="true" class="pill">/);
  assert.match(html, /data-icon="plus"/);
  assert.match(html, />Create note<\/button>$/);
  assert.match(
    renderStatic(CreateNoteFromDictation, { item: dictation(), disabled: true }),
    /disabled=""/
  );
  for (const status of ["failed", "discarded", "pending"])
    assert.equal(renderStatic(CreateNoteFromDictation, { item: dictation({ status }) }), "");
});
