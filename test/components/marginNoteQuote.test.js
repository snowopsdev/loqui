const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// The Margin "Add to notes" interaction: the literal quote text and the single
// undoable ProseMirror step that inserts it at the caret. Runs the installed
// schema, history plugin and i18next rather than stand-ins.
const repoRoot = path.join(__dirname, "../..");
const load = () => import("../../src/components/notes/passageQuote.ts");

async function translator(lang = "en", { escapeValue = true } = {}) {
  const i18next = require("i18next");
  const instance = i18next.createInstance();
  const resources = JSON.parse(
    fs.readFileSync(path.join(repoRoot, `src/locales/${lang}/translation.json`), "utf8")
  );
  // escapeValue stays on (the i18next default) to prove transcript text never
  // passes through interpolation.
  await instance.init({
    lng: lang,
    resources: { [lang]: { translation: resources } },
    interpolation: { escapeValue },
  });
  return instance.t.bind(instance);
}

async function editorState(content) {
  const { getSchema } = await import("@tiptap/core");
  const { default: StarterKit } = await import("@tiptap/starter-kit");
  const { default: TaskList } = await import("@tiptap/extension-task-list");
  const { default: TaskItem } = await import("@tiptap/extension-task-item");
  const { EditorState, TextSelection, NodeSelection } = await import("@tiptap/pm/state");
  const { history, undo } = await import("@tiptap/pm/history");
  const schema = getSchema([
    StarterKit.configure({ link: { openOnClick: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
  ]);
  const doc = schema.nodeFromJSON({ type: "doc", content });
  let state = EditorState.create({ schema, doc, plugins: [history()] });
  return {
    schema,
    get state() {
      return state;
    },
    apply(tr) {
      state = state.apply(tr);
    },
    caret(pos) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    },
    select(from, to) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    },
    selectNode(pos) {
      state = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
    },
    type(text) {
      state = state.apply(state.tr.insertText(text));
    },
    undo() {
      return undo(state, (tr) => {
        state = state.apply(tr);
      });
    },
    // The same object shape insertPassageQuote drives in the app.
    editor() {
      const self = this;
      return {
        isDestroyed: false,
        isEditable: true,
        view: {
          get state() {
            return self.state;
          },
          dispatch: (tr) => self.apply(tr),
        },
      };
    },
    blocks() {
      const out = [];
      state.doc.forEach((node) => out.push(node.textContent));
      return out;
    },
  };
}

const paragraph = (text, marks) => ({
  type: "paragraph",
  content: text ? [{ type: "text", text, ...(marks ? { marks } : {}) }] : [],
});

test("a quote names the speaker and time when present, in the reader's language", async () => {
  const { formatPassageQuote } = await load();
  const t = await translator("en");
  assert.equal(
    formatPassageQuote({ text: "Move the mic check.", speaker: "Maya", time: "12:08" }, t),
    "“Move the mic check.” — Maya, 12:08"
  );
  assert.equal(formatPassageQuote({ text: "Hi", speaker: "Maya" }, t), "“Hi” — Maya");
  assert.equal(formatPassageQuote({ text: "Hi", time: "0:42" }, t), "“Hi” — 0:42");
  assert.equal(formatPassageQuote({ text: "Hi" }, t), "“Hi”");
  assert.equal(formatPassageQuote({ text: "  \n " }, t), "", "no empty quotes");

  const de = await translator("de");
  assert.equal(
    formatPassageQuote({ text: "Hallo", speaker: "Jonas", time: "12:08" }, de),
    "„Hallo“ – Jonas, 12:08"
  );
});

test("transcript words arrive byte for byte: no escaping, nesting or interpolation", async () => {
  const { formatPassageQuote } = await load();
  const t = await translator("en");
  const hostile =
    'a <b>&amp; "x" $t(notes.editor.transcript) {{speaker}} *bold* [link](https://x) $&';
  const quote = formatPassageQuote({ text: hostile, speaker: "{{time}} & <i>", time: "$1" }, t);
  assert.equal(quote, `“${hostile}” — {{time}} & <i>, $1`);
});

test("every locale keeps the passage text in each quote form", async () => {
  const { formatPassageQuote } = await load();
  const langs = fs
    .readdirSync(path.join(repoRoot, "src/locales"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.ok(langs.length >= 11);
  for (const lang of langs) {
    const t = await translator(lang);
    for (const passage of [
      { text: "WORDS", speaker: "SPEAKER", time: "TIME" },
      { text: "WORDS", speaker: "SPEAKER" },
      { text: "WORDS", time: "TIME" },
      { text: "WORDS" },
    ]) {
      const quote = formatPassageQuote(passage, t);
      assert.match(quote, /WORDS/, `${lang} lost the passage`);
      if (passage.speaker) assert.match(quote, /SPEAKER/, `${lang} lost the speaker`);
      else assert.doesNotMatch(quote, /SPEAKER/);
      if (passage.time) assert.match(quote, /TIME/, `${lang} lost the time`);
      else assert.doesNotMatch(quote, /TIME/);
      assert.doesNotMatch(quote, /[-]|\{\{/, `${lang} leaked a slot`);
    }
  }
});

test("a template that loses its text slot falls back to the words, never drops them", async () => {
  const { formatPassageQuote } = await load();
  assert.equal(
    formatPassageQuote({ text: "keep me", speaker: "A" }, () => "missing"),
    "keep me"
  );
});

test("passages use the exported timeline and distinguish quotes seconds apart", async () => {
  const { formatPassageTime, passageStart } = await load();
  assert.equal(formatPassageTime(undefined), undefined);
  assert.equal(formatPassageTime(Number.NaN), undefined);
  assert.equal(formatPassageTime(42.7), "0:42");
  assert.equal(formatPassageTime(3 * 3600 + 5 * 60 + 9), "3:05:09");
  const at = new Date(2026, 11, 12, 12, 8).getTime();
  const start = passageStart([{}, { timestamp: at + 24500 }, { timestamp: at }]);
  assert.equal(formatPassageTime(at, start), "0:00");
  assert.equal(formatPassageTime(at + 24500, start), "0:24");
  assert.equal(formatPassageTime(at / 1000 + 24, start / 1000), "0:24");
  assert.equal(formatPassageTime(42.7, start), "0:42");
});

test("the quote lands at the caret as one undo step, apart from the typing around it", async () => {
  const { insertPassageQuote } = await load();
  const h = await editorState([paragraph("Let people try")]);
  h.caret(1 + "Let people try".length);
  h.type(" it");
  assert.ok(insertPassageQuote(h.editor(), "“first”"));
  assert.deepEqual(h.blocks(), ["Let people try it “first”"]);
  assert.equal(h.state.selection.from, 1 + "Let people try it “first”".length);
  h.type(" now");
  assert.deepEqual(h.blocks(), ["Let people try it “first” now"]);

  assert.ok(h.undo());
  assert.deepEqual(h.blocks(), ["Let people try it “first”"], "typing after is its own step");
  assert.ok(h.undo());
  assert.deepEqual(h.blocks(), ["Let people try it"], "one undo removes the whole quote");
  assert.ok(h.undo());
  assert.deepEqual(h.blocks(), ["Let people try"], "earlier typing is untouched");
});

test("spaces separate the quote from neighbouring words without doubling", async () => {
  const { quoteInsertionTransaction } = await load();
  const h = await editorState([paragraph("before after")]);
  h.caret(1 + "before".length);
  h.apply(quoteInsertionTransaction(h.state, "Q"));
  assert.deepEqual(h.blocks(), ["before Q after"]);

  const glued = await editorState([paragraph("ab")]);
  glued.caret(2);
  glued.apply(quoteInsertionTransaction(glued.state, "Q"));
  assert.deepEqual(glued.blocks(), ["a Q b"]);
});

test("selected writing is kept: the quote follows the selection", async () => {
  const { quoteInsertionTransaction } = await load();
  const h = await editorState([paragraph("keep this text")]);
  h.select(1, 1 + "keep this".length);
  h.apply(quoteInsertionTransaction(h.state, "Q"));
  assert.deepEqual(h.blocks(), ["keep this Q text"]);
});

test("quotes are literal, unmarked text: no inherited link, no markdown parsing", async () => {
  const { quoteInsertionTransaction } = await load();
  const h = await editorState([
    paragraph("site", [{ type: "link", attrs: { href: "https://example.com" } }]),
  ]);
  h.caret(3);
  const literal = "**not bold** [x](https://evil.example) <script>";
  h.apply(quoteInsertionTransaction(h.state, literal));
  const inserted = [];
  h.state.doc.descendants((node) => {
    if (node.isText && node.text.includes("not bold")) inserted.push(node);
  });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].text.trim(), literal);
  assert.deepEqual(inserted[0].marks, [], "the quote never extends the link around the caret");
});

test("before a caret is placed, or outside text, the quote becomes a closing paragraph", async () => {
  const { quoteInsertionTransaction } = await load();
  const h = await editorState([
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    paragraph("Body"),
  ]);
  h.caret(1);
  h.apply(quoteInsertionTransaction(h.state, "Q", { append: true }));
  assert.deepEqual(h.blocks(), ["Title", "Body", "Q"], "the heading is untouched");
  assert.equal(h.state.doc.lastChild.type.name, "paragraph");

  const empty = await editorState([paragraph("Body"), paragraph("")]);
  empty.apply(quoteInsertionTransaction(empty.state, "Q", { append: true }));
  assert.deepEqual(empty.blocks(), ["Body", "Q"], "a trailing empty paragraph is reused");

  const rule = await editorState([paragraph("Body"), { type: "horizontalRule" }]);
  rule.selectNode(rule.state.doc.child(0).nodeSize);
  rule.apply(quoteInsertionTransaction(rule.state, "Q"));
  assert.deepEqual(rule.blocks(), ["Body", "", "Q"], "a selected node is never replaced");
});

test("quotes land inside task items like any paragraph", async () => {
  const { quoteInsertionTransaction } = await load();
  const h = await editorState([
    {
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph("Ship")] }],
    },
  ]);
  h.caret(3 + "Ship".length);
  h.apply(quoteInsertionTransaction(h.state, "Q"));
  assert.equal(h.state.doc.textContent, "Ship Q");
  assert.equal(h.state.doc.firstChild.type.name, "taskList");
});

test("a destroyed or read-only editor is left alone", async () => {
  const { insertPassageQuote } = await load();
  const h = await editorState([paragraph("Body")]);
  const editor = h.editor();
  assert.equal(insertPassageQuote({ ...editor, isEditable: false }, "Q"), false);
  assert.equal(insertPassageQuote({ ...editor, isDestroyed: true }, "Q"), false);
  assert.equal(insertPassageQuote(editor, ""), false);
  assert.deepEqual(h.blocks(), ["Body"]);
});
