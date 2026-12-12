import { substringMatch, type MatchRange } from "../../lib/fuzzyMatch";

// The search preview reads only what the palette already loaded. Nothing here
// fetches, parses audio or runs a command; malformed stored JSON yields nothing.

export interface PreviewLine {
  text: string;
  ranges: MatchRange[];
  heading: boolean;
  omittedBefore?: boolean;
}

export interface PreviewQuote {
  speaker: string | null;
  text: string;
  ranges: MatchRange[];
}

const MARKDOWN_LEAD = /^\s{0,3}(?:#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/;
const HEADING = /^\s{0,3}#{1,6}\s+/;

/** One display line without block markdown markers or inline emphasis marks. */
export function plainLine(line: string): string {
  return line
    .replace(MARKDOWN_LEAD, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .trim();
}

function rangesFor(query: string, text: string): MatchRange[] {
  return query.trim() ? (substringMatch(query, text)?.ranges ?? []) : [];
}

// Match the word prefixes used by helpers/noteSearch.js. Match whole words
// for display so overlapping prefixes never duplicate part of a word.
const WORD = /[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*/gu;

// SQLite's default FTS5 tokenizer ignores Latin diacritics. Only fold for
// comparison: ranges and displayed words stay in the original string.
function foldWord(word: string): string {
  return word
    .toLowerCase()
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1");
}

/** Prefer a phrase hit, then the excerpt showing more search terms. The summary wins ties. */
export function noteExcerpt(
  note: { content?: string | null; enhanced_content?: string | null },
  query: string,
  max = 6
): PreviewLine[] {
  const term = query.trim().toLowerCase();
  const tokens =
    term
      .match(WORD)
      ?.filter((word) => /[\p{L}\p{N}]/u.test(word))
      .map(foldWord) ?? [];
  let best: PreviewLine[] = [];
  let bestScore = 0;
  for (const text of [note.enhanced_content, note.content]) {
    if (!text?.trim()) continue;
    const lines: PreviewLine[] = text
      .split(/\r?\n/)
      .map((raw) => ({ text: plainLine(raw), heading: HEADING.test(raw), ranges: [] }))
      .filter((line) => line.text);
    const phrase = term ? lines.findIndex((line) => line.text.toLowerCase().includes(term)) : -1;
    if (!term || phrase >= 0) {
      const start = Math.max(0, phrase - 1);
      return lines.slice(start, start + max).map((line) => ({
        ...line,
        // Keep trailing accents on the same side of the mark as their base letter.
        ranges: rangesFor(term, line.text).map(([start, end]) => [
          start,
          end + (line.text.slice(end).match(/^\p{M}+/u)?.[0].length ?? 0),
        ]),
      }));
    }

    if (!best.length) best = lines.slice(0, max);
    if (!tokens.length || (tokens.length === 1 && !foldWord(text).includes(tokens[0]))) continue;

    // Reserve a line for each distinct hit before filling spare space with context.
    const hits = new Set<string>();
    const visible = new Set<number>();
    for (const [i, line] of lines.entries()) {
      if (visible.size === max) break;
      for (const match of line.text.matchAll(WORD)) {
        const word = foldWord(match[0]);
        let matched = false;
        for (const token of tokens) {
          if (!word.startsWith(token)) continue;
          if (!hits.has(token)) visible.add(i);
          hits.add(token);
          matched = true;
        }
        if (matched) line.ranges.push([match.index, match.index + match[0].length]);
      }
    }
    if (hits.size <= bestScore) continue;
    bestScore = hits.size;
    const start = Math.max(0, Math.min(...visible) - 1);
    for (let i = start; visible.size < max && i < lines.length; i++) visible.add(i);
    best = [...visible]
      .sort((a, b) => a - b)
      .map((i, pos, indices) => ({
        ...lines[i],
        omittedBefore: pos > 0 && i > indices[pos - 1] + 1,
      }));
  }
  return best;
}

type StoredSegment = { text?: unknown; speakerName?: unknown; speakerIsPlaceholder?: unknown };

function storedSegments(transcript: string | null | undefined): StoredSegment[] {
  if (!transcript || !transcript.trimStart().startsWith("[")) return [];
  try {
    const parsed: unknown = JSON.parse(transcript);
    return Array.isArray(parsed) ? (parsed as StoredSegment[]) : [];
  } catch {
    return [];
  }
}

/** The first stored transcript segment that contains the query. */
export function transcriptQuote(
  transcript: string | null | undefined,
  query: string
): PreviewQuote | null {
  const term = query.trim();
  if (!term) return null;
  for (const segment of storedSegments(transcript)) {
    const text = typeof segment?.text === "string" ? segment.text.trim() : "";
    const match = text ? substringMatch(term, text) : null;
    if (!match) continue;
    const name = typeof segment.speakerName === "string" ? segment.speakerName.trim() : "";
    return {
      speaker: name && !segment.speakerIsPlaceholder ? name : null,
      text,
      ranges: match.ranges,
    };
  }
  return null;
}

/** Display names from a note's stored participants (JSON strings or objects). */
export function participantNames(participants: string | null | undefined): string[] {
  if (!participants) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(participants);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((p) => {
      if (typeof p === "string") return p.trim();
      if (!p || typeof p !== "object") return "";
      const person = p as { name?: unknown; displayName?: unknown; email?: unknown };
      const label = [person.name, person.displayName, person.email].find(
        (value) => typeof value === "string" && value.trim()
      );
      return typeof label === "string" ? label.trim() : "";
    })
    .filter(Boolean);
}

/** Highlight ranges for a whole string; empty when there is no query. */
export function queryRanges(query: string, text: string): MatchRange[] {
  return rangesFor(query, text);
}
