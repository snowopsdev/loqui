process.env.TZ = "UTC";
const assert = require("node:assert/strict");
const test = require("node:test");
const { row } = require("../helpers/harness/historyFixture");

const load = () => import("../../src/components/home/homeSelection.ts");
const feedOf = async (transcriptions, notes = []) => {
  const { buildHomeFeed } = await import("../../src/lib/homeFeed.ts");
  return buildHomeFeed({ transcriptions, notes, filter: "all", query: "" });
};
const note = (id, over = {}) => ({
  id,
  title: `Note ${id}`,
  content: "",
  note_type: "personal",
  updated_at: "2026-10-14 08:00:00",
  ...over,
});

test("the margin can show every dictation, session capture and note, in reading order", async () => {
  const { selectableEntries } = await load();
  const feed = await feedOf(
    [
      row(3, { timestamp: "2026-10-14 19:51:00" }),
      row(2, { timestamp: "2026-10-14 19:49:00" }),
      row(1, { timestamp: "2026-10-14 12:00:00", status: "failed" }),
    ],
    [note(7, { note_type: "meeting" })]
  );
  const entries = selectableEntries(feed);
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ["t:3", "t:2", "t:1", "n:7"]
  );
  assert.equal(entries[0].sessionKey, "session-3", "folded captures name their session");
  assert.equal(entries[2].sessionKey, null);
  assert.equal(entries[3].kind, "meeting");
});

test("selection follows the newest entry until one is chosen, and survives a page", async () => {
  const { resolveSelection } = await load();
  const entries = [{ key: "t:3" }, { key: "t:2" }, { key: "n:7" }];
  assert.equal(resolveSelection(entries, null).key, "t:3");
  assert.equal(resolveSelection(entries, "n:7").key, "n:7");
  assert.equal(resolveSelection([], "n:7"), null);
});

test("a deleted or filtered-out choice hands the margin to its neighbour, never to the top", async () => {
  const { resolveSelection } = await load();
  const before = ["t:5", "t:4", "t:3", "t:2"];
  const after = [{ key: "t:5" }, { key: "t:4" }, { key: "t:2" }];
  assert.equal(resolveSelection(after, "t:3", before).key, "t:2", "the next entry takes its place");
  const lastGone = [{ key: "t:5" }, { key: "t:4" }, { key: "t:3" }];
  assert.equal(resolveSelection(lastGone, "t:2", before).key, "t:3", "then the previous one");
  assert.equal(resolveSelection(after, "t:9", before).key, "t:5", "unknown keys start over");
});

test("note excerpts read as plain text and open near the search match", async () => {
  const { notePreviewLines } = await load();
  const content = [
    "# Agenda",
    "- [x] Test the **built-in** mic",
    "1. Try the `shortcut`",
    "> See [the guide](https://example.invalid)",
    "",
    "Ship the Linux build",
    "Follow up",
  ].join("\n");
  assert.deepEqual(notePreviewLines(content), [
    "Agenda",
    "Test the built-in mic",
    "Try the shortcut",
    "See the guide",
    "Ship the Linux build",
    "Follow up",
  ]);
  assert.deepEqual(notePreviewLines(content, "linux", 2), [
    "See the guide",
    "Ship the Linux build",
  ]);
  assert.deepEqual(notePreviewLines(null), []);
});

test("search matches are marked without changing the text", async () => {
  const { highlightParts } = await load();
  const parts = highlightParts("Send the Linux build; linux again", "LINUX");
  assert.equal(parts.map((part) => part.text).join(""), "Send the Linux build; linux again");
  assert.deepEqual(
    parts.filter((part) => part.match).map((part) => part.text),
    ["Linux", "linux"]
  );
  assert.deepEqual(highlightParts("plain", " "), [{ text: "plain", match: false }]);
});
