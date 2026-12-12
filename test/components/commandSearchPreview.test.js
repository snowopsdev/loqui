const test = require("node:test");
const assert = require("node:assert/strict");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");
const en = require("../../src/locales/en/translation.json");

const loadText = () => import("../../src/components/commandSearch/previewText.ts");

test("excerpts start one line before the hit, drop markdown markers and keep headings", async () => {
  const { noteExcerpt } = await loadText();
  const body = [
    "# Design review",
    "",
    "Intro line",
    "## Next steps",
    "- [x] Move the **mic check** up",
    "1. Test the shortcut on Linux",
    "Share a [build](https://example.test) with Maya",
  ].join("\n");
  const lines = noteExcerpt({ content: body }, "mic check", 3);
  assert.deepEqual(
    lines.map((line) => [line.text, line.heading]),
    [
      ["Next steps", true],
      ["Move the mic check up", false],
      ["Test the shortcut on Linux", false],
    ]
  );
  assert.deepEqual(lines[1].ranges, [[9, 18]]);
  assert.deepEqual(lines[0].ranges, []);
  assert.equal(
    noteExcerpt({ content: body }, "", 2)[0].text,
    "Design review",
    "no query reads from the top"
  );
  assert.equal(noteExcerpt({ content: body }, "", 7).at(-1).text, "Share a build with Maya");
  const scattered = {
    content: "Launch in April. The budget is approved.",
    enhanced_content: "April launch",
  };
  assert.deepEqual(noteExcerpt(scattered, "launch budget")[0].ranges, [
    [0, 6],
    [21, 27],
  ]);
  const longNote = {
    content: "Café opening\n1\n2\n3\n4\n5\n6\nLaunch in April",
    enhanced_content: "Launch overview",
  };
  const excerpt = noteExcerpt(longNote, "cafe launch");
  assert.equal(excerpt.length, 6);
  assert.deepEqual(
    excerpt.flatMap(({ text, ranges }) => ranges.map(([a, b]) => text.slice(a, b))),
    ["Café", "Launch"]
  );
  assert.equal(excerpt.at(-1).omittedBefore, true);
  assert.deepEqual(noteExcerpt({ content: null }, "x"), []);
});

test("transcript quotes name real speakers only and tolerate malformed storage", async () => {
  const { transcriptQuote, participantNames } = await loadText();
  const stored = JSON.stringify([
    { text: "Let people try it first.", speakerName: "Speaker 1", speakerIsPlaceholder: true },
    { text: "Could you send me a build when the mic check is ready?", speakerName: "Maya" },
    { text: "Placeholder mic check", speakerName: "Speaker 2", speakerIsPlaceholder: true },
  ]);
  const quote = transcriptQuote(stored, "MIC CHECK");
  assert.equal(quote.speaker, "Maya");
  assert.equal(quote.text, "Could you send me a build when the mic check is ready?");
  assert.deepEqual(quote.ranges, [[35, 44]]);
  const anonymous = transcriptQuote(stored, "placeholder");
  assert.equal(anonymous.speaker, null, "a placeholder label is not presented as a person");
  assert.equal(transcriptQuote(stored, ""), null);
  assert.equal(transcriptQuote("not json", "mic"), null);
  assert.equal(transcriptQuote("[{", "mic"), null);
  assert.deepEqual(
    participantNames(
      JSON.stringify([
        { email: "maya@example.test", displayName: "Maya", self: false },
        { email: "alex@example.test", displayName: null, self: false },
        "Sam",
        42,
      ])
    ),
    ["Maya", "alex@example.test", "Sam"]
  );
  assert.deepEqual(participantNames("{"), []);
});

async function loadPreview(t) {
  installBrowserGlobals(t, { window: { electronAPI: {} } });
  const vite = await createRendererServer(t, {
    cachePrefix: "loqui-search-preview-",
    noExternal: ["react-i18next"],
    mockModules: {
      "react-i18next": `const en = ${JSON.stringify(en)}; const t = (key, args = {}) => { let value = key.split('.').reduce((v, k) => v?.[k], en); if (value && typeof value === 'object' && 'count' in args) value = value[args.count === 1 ? 'one' : 'other']; if (value === undefined) { const base = key.split('.'); const leaf = base.pop(); const parent = base.reduce((v, k) => v?.[k], en); value = parent?.[leaf + (args.count === 1 ? '_one' : '_other')] ?? key; } return String(value).replace(/{{(.*?)}}/g, (_, k) => args[k] ?? k); }; export const useTranslation = () => ({ t, i18n: { language: 'en', resolvedLanguage: 'en' } });`,
    },
  });
  return (await vite.ssrLoadModule("/components/commandSearch/SearchPreview.tsx")).SearchPreview;
}

const note = {
  id: 9,
  title: "Design review",
  content: "Intro\n## Next steps\nMove the mic check up\nShare a build",
  enhanced_content: "A summary without the matching words",
  note_type: "meeting",
  participants: JSON.stringify([{ displayName: "Maya" }, { displayName: "Alex" }]),
  transcript: JSON.stringify([
    { text: "Send a build when the mic check is ready", speakerName: "Maya" },
  ]),
  audio_duration_seconds: 872,
  space_id: 1,
  folder_id: null,
  updated_at: "2026-12-12 10:15:00",
};

test("a note preview reads only the row's own data and offers one explicit Open", async (t) => {
  const SearchPreview = await loadPreview(t);
  let opened = 0;
  const html = renderToStaticMarkup(
    createElement(SearchPreview, {
      row: { kind: "meeting", key: "meeting-9", note, ranges: [] },
      query: "mic check",
      title: "Design review",
      meta: "Personal",
      hint: "",
      onOpen: () => opened++,
    })
  );
  assert.equal(opened, 0, "rendering a preview never opens the result");
  assert.match(html, /<aside class="margin-search__margin" aria-label="Preview"/);
  assert.match(html, /<h3>Meeting<\/h3>/);
  assert.match(html, /Personal · [^<]+ · Maya, Alex · 14:32/);
  assert.match(html, /<h4 dir="auto">Next steps<\/h4>/);
  assert.match(html, /Move the <mark>mic check<\/mark> up/);
  assert.match(html, /margin-search__source[\s\S]*Maya[\s\S]*<mark>mic check<\/mark> is ready/);
  assert.match(html, /<button type="button" class="margin-search__action" data-primary="true">/);
  assert.match(html, />Open</);
});

test("a dictation preview shows locality, recovery state, raw text and a copy action", async (t) => {
  const SearchPreview = await loadPreview(t);
  const transcript = {
    id: 4,
    text: "Ship the mic check",
    raw_text: "ship the uh mic check",
    created_at: "2026-12-12 13:52:00",
    timestamp: "2026-12-12 13:52:00",
    provider: "local-whisper",
    status: "failed",
    audio_duration_ms: 4200,
  };
  const html = renderToStaticMarkup(
    createElement(SearchPreview, {
      row: { kind: "transcript", key: "transcript-4", transcript, ranges: [[9, 18]] },
      query: "mic check",
      title: transcript.text,
      meta: "",
      hint: "",
      onOpen: () => {},
    })
  );
  assert.match(html, /<h3>Dictation<\/h3>/);
  assert.match(html, /aria-label="On this device"/);
  assert.match(html, /Transcription failed/);
  assert.match(html, /Ship the <mark>mic check<\/mark>/);
  assert.match(html, /Raw Transcript[\s\S]*ship the uh <mark>mic check<\/mark>/);
  assert.match(html, /4 words · 00:04/);
  assert.match(html, /Copy text/);
  assert.doesNotMatch(html, /margin-search__title/, "the text itself is the heading");

  const remote = renderToStaticMarkup(
    createElement(SearchPreview, {
      row: {
        kind: "transcript",
        key: "transcript-5",
        transcript: { ...transcript, id: 5, provider: null, status: "completed", raw_text: null },
        ranges: [],
      },
      query: "",
      title: transcript.text,
      meta: "",
      hint: "",
      onOpen: () => {},
    })
  );
  assert.doesNotMatch(
    remote,
    /locality|Transcription failed|Raw Transcript/,
    "no guessed locality"
  );
});

test("a command preview names the command and its shortcut without running it", async (t) => {
  const SearchPreview = await loadPreview(t);
  let ran = 0;
  const command = { id: "toggleTheme", run: () => ran++, icon: () => null, keywords: [] };
  const html = renderToStaticMarkup(
    createElement(SearchPreview, {
      row: {
        kind: "command",
        key: "command-toggleTheme",
        command,
        label: "Toggle dark theme",
        ranges: [],
      },
      query: "theme",
      title: "Toggle dark theme",
      meta: "",
      hint: "Ctrl+Shift+L",
      onOpen: () => ran++,
    })
  );
  assert.equal(ran, 0);
  assert.match(html, /<h3>Commands<\/h3>/);
  assert.match(html, /<kbd dir="ltr" class="margin-search__kbd">Ctrl\+Shift\+L<\/kbd>/);
  assert.match(
    html,
    /data-primary="true"><span dir="auto" class="truncate">Toggle dark theme<\/span>/
  );

  const empty = renderToStaticMarkup(
    createElement(SearchPreview, {
      row: undefined,
      query: "zz",
      title: "",
      meta: "",
      hint: "",
      onOpen() {},
    })
  );
  assert.match(empty, /No results/);
  assert.doesNotMatch(empty, /<button/);
});
