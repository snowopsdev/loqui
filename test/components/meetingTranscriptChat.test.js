const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const i18next = require("i18next");
const { initReactI18next } = require("react-i18next");
const { renderStatic } = require("../helpers/harness/reactSsr");

const SEGMENTS = [
  { id: "s1", text: "hello from mic", source: "mic", timestamp: 1 },
  { id: "s2", text: "hi from remote", source: "system", timestamp: 2, speaker: "speaker_0" },
  { id: "s3", text: "second remote line", source: "system", timestamp: 3, speaker: "speaker_0" },
];

async function renderChat(props) {
  if (!i18next.isInitialized) {
    const en = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../src/locales/en/translation.json"), "utf8")
    );
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
  }
  const mod = await import("../../src/components/notes/MeetingTranscriptChat.tsx");
  return renderStatic(mod.MeetingTranscriptChat, { segments: SEGMENTS, ...props });
}

test("rows resolve speaker labels through the live mappings", async () => {
  const unmapped = await renderChat({ speakerMappings: {} });
  assert.ok(unmapped.includes("Speaker 1"), "unmapped cluster shows its numbered label");

  const renamed = await renderChat({ speakerMappings: { speaker_0: "Alice" } });
  assert.ok(renamed.includes("Alice"), "renaming the cluster renames the rows");
  assert.ok(!renamed.includes("Speaker 1"));
});

test("consecutive rows of one speaker collapse the repeat label behind hover", async () => {
  const html = await renderChat({});
  // s3 follows s2 with the same effective speaker key.
  assert.equal(html.split("grid-rows-[0fr]").length - 1, 1);
});

test("selection ring follows selectedSegmentIds", async () => {
  const html = await renderChat({
    selectedSegmentIds: new Set(["s2"]),
    onToggleSelect: () => {},
  });
  assert.equal(html.split("ring-2 ring-primary/60").length - 1, 1);
});

test("a mapped profile without an email offers the add-contact affordance", async () => {
  const html = await renderChat({
    speakerMappings: { speaker_0: "Alice" },
    speakerProfiles: [{ id: 7, display_name: "Alice", email: null }],
    onAttachSpeakerEmail: () => {},
  });
  assert.ok(html.includes("Add contact"));

  const withEmail = await renderChat({
    speakerMappings: { speaker_0: "Alice" },
    speakerProfiles: [{ id: 7, display_name: "Alice", email: "alice@example.com" }],
    onAttachSpeakerEmail: () => {},
  });
  assert.ok(!withEmail.includes("Add contact"));
});

test("a long transcript renders only a window of rows, each animating at most once", async () => {
  const many = Array.from({ length: 500 }, (_, i) => ({
    id: `m${i}`,
    text: `line ${i}`,
    source: "system",
    timestamp: i,
    speaker: `speaker_${i % 3}`,
  }));
  const html = await renderChat({ segments: many });

  const rendered = html.split("data-index=").length - 1;
  assert.ok(rendered > 0, "the first screenful renders before the scroller is measured");
  assert.ok(rendered < 60, `expected a window, got ${rendered} of 500 rows`);
  // A remounting row must not replay its entrance while the list scrolls.
  assert.ok(html.split("agent-message-in").length - 1 <= 1);
});

test("live partials render alongside the settled rows", async () => {
  const html = await renderChat({ micPartial: "still talking" });
  assert.ok(html.includes("still talking"));
  assert.ok(html.includes("hello from mic"));
});

test("passages read as a document: speaker, time and words, all aligned to the start", async () => {
  const at = new Date(2026, 11, 12, 12, 8).getTime();
  const html = await renderChat({
    segments: [
      { id: "m1", text: "my own words", source: "mic", timestamp: at },
      {
        id: "r1",
        text: "their words",
        source: "system",
        timestamp: at + 14220,
        speaker: "speaker_0",
      },
    ],
    speakerMappings: { speaker_0: "Maya" },
  });
  assert.match(html, /margin-passage-time">0:00</);
  assert.match(html, /margin-passage-time">0:14</);
  assert.ok(html.includes(">You<"), "an unlabelled microphone line belongs to you");
  assert.ok(html.includes(">Maya<"));
  assert.ok(!/justify-end|items-end/.test(html), "no chat-bubble sides");
  // The speaker hue is a marker beside the name, never the name's ink.
  assert.match(html, /margin-speaker-dot text-speaker-1/);
  assert.doesNotMatch(html, /margin-speaker-label[^"]*text-speaker-/);
});

test("Add to notes is offered on every passage only while the note can take a quote", async () => {
  const readOnly = await renderChat({});
  assert.ok(!readOnly.includes("Add to notes"));

  const writable = await renderChat({ onQuotePassage: () => {} });
  assert.equal(writable.split(">Add to notes<").length - 1, SEGMENTS.length);
  // Each button is described by the passage it quotes.
  for (const [, id] of writable.matchAll(/aria-describedby="([^"]+)"/g)) {
    assert.ok(writable.includes(`id="${id}"`), `missing passage ${id}`);
  }
  assert.ok(!writable.includes("data-active"), "nothing is chosen until the reader picks");
});

test("Jump to live waits until the reader scrolls away from new speech", async () => {
  const html = await renderChat({ isRecording: true, onQuotePassage: () => {} });
  assert.ok(!html.includes("Jump to live"));
  assert.ok(html.includes("Add to notes"), "quotes are available while recording");
});
