import type { NoteItem, TranscriptionItem } from "../../types/electron";
import { countWords, type HomeFeed } from "../../lib/homeFeed";

// Wide Home shows one chosen entry in its margin. Selection is a stable key,
// so a page, a filter or a deletion never leaves the margin on a stale record.

export type HomeSelection =
  | {
      kind: "dictation";
      key: string;
      item: TranscriptionItem;
      words: number;
      /** The session that folds this dictation, if any. */
      sessionKey: string | null;
    }
  | { kind: "note" | "meeting"; key: string; at: number; note: NoteItem };

export const dictationKey = (id: number) => `t:${id}`;
export const noteKey = (id: number) => `n:${id}`;

/** Every entry the margin can show, in reading order. */
export function selectableEntries(feed: HomeFeed): HomeSelection[] {
  const out: HomeSelection[] = [];
  for (const group of feed.groups) {
    for (const entry of group.entries) {
      if (entry.kind === "dictation") {
        out.push({
          kind: "dictation",
          key: dictationKey(entry.item.id),
          item: entry.item,
          words: entry.words,
          sessionKey: null,
        });
      } else if (entry.kind === "session") {
        for (const item of entry.items)
          out.push({
            kind: "dictation",
            key: dictationKey(item.id),
            item,
            words: countWords(item.text),
            sessionKey: entry.key,
          });
      } else {
        out.push({ kind: entry.kind, key: noteKey(entry.note.id), at: entry.at, note: entry.note });
      }
    }
  }
  return out;
}

/**
 * The chosen entry when it is still listed. Otherwise the entry that took its
 * place (a deleted or filtered row hands the margin to its neighbour), and
 * the newest entry when nothing was chosen yet.
 */
export function resolveSelection(
  entries: readonly HomeSelection[],
  key: string | null,
  previousOrder: readonly string[] = []
): HomeSelection | null {
  if (entries.length === 0) return null;
  if (key) {
    const found = entries.find((entry) => entry.key === key);
    if (found) return found;
    const index = previousOrder.indexOf(key);
    if (index >= 0) {
      // Prefer the next surviving entry from the old order, then the previous.
      const live = new Set(entries.map((entry) => entry.key));
      const after = previousOrder.slice(index + 1).find((k) => live.has(k));
      const before = previousOrder
        .slice(0, index)
        .reverse()
        .find((k) => live.has(k));
      const next = after ?? before;
      if (next) return entries.find((entry) => entry.key === next) ?? entries[0];
    }
  }
  return entries[0];
}

// Markdown punctuation that reads as noise in a plain preview.
const LINE_MARKERS = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/;

/**
 * A short plain-text excerpt of a note. When the in-view search matches, the
 * excerpt starts just before the first matching line, so the reason the note
 * is listed is visible.
 */
export function notePreviewLines(
  content: string | null | undefined,
  query = "",
  max = 8
): string[] {
  if (!content) return [];
  const lines = content
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(LINE_MARKERS, "")
        .replace(/\*\*|__|`/g, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .trim()
    )
    .filter(Boolean);
  const needle = query.trim().toLocaleLowerCase();
  const first = needle ? lines.findIndex((line) => line.toLocaleLowerCase().includes(needle)) : -1;
  const offset = Math.max(0, first - 1);
  return lines.slice(offset, offset + max);
}

/** Splits text around case-insensitive matches of the in-view search. */
export function highlightParts(
  text: string,
  query: string
): Array<{ text: string; match: boolean }> {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle || !text) return [{ text, match: false }];
  const lower = text.toLocaleLowerCase();
  // Case folding can change length (e.g. "İ"); only highlight when it does not.
  if (lower.length !== text.length) return [{ text, match: false }];
  const parts: Array<{ text: string; match: boolean }> = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), match: false });
    parts.push({ text: text.slice(at, at + needle.length), match: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}
