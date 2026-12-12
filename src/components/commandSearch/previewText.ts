import { substringMatch, type MatchRange } from "../../lib/fuzzyMatch";

// The search preview reads only what the palette already loaded. Nothing here
// fetches, parses audio or runs a command; malformed stored JSON yields nothing.

export interface PreviewLine {
  text: string;
  ranges: MatchRange[];
  heading: boolean;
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

/** Prefer a phrase hit, then the body matching more search terms. The summary wins ties. */
export function noteExcerpt(
  note: { content?: string | null; enhanced_content?: string | null },
  query: string,
  max = 6
): PreviewLine[] {
  const term = query.trim().normalize("NFC").toLowerCase();
  const tokens = term.match(WORD)?.filter((word) => /[\p{L}\p{N}]/u.test(word)) ?? [];
  let best: PreviewLine[] = [];
  let bestScore = 0;
  for (const text of [note.enhanced_content, note.content]) {
    if (!text?.trim()) continue;
    const lines = text
      .normalize("NFC")
      .split(/\r?\n/)
      .map((raw) => ({ text: plainLine(raw), heading: HEADING.test(raw) }))
      .filter((line) => line.text);
    const phrase = term ? lines.findIndex((line) => line.text.toLowerCase().includes(term)) : -1;
    if (!term || phrase >= 0) {
      const start = Math.max(0, phrase - 1);
      return lines.slice(start, start + max).map((line) => ({
        ...line,
        ranges: rangesFor(term, line.text),
      }));
    }

    if (!best.length) best = lines.slice(0, max).map((line) => ({ ...line, ranges: [] }));
    // A missing single word cannot match a prefix either.
    if (!tokens.length || tokens[0] === term) continue;
    const hits = new Set<string>();
    const matches = lines.map((line) => {
      const ranges: MatchRange[] = [];
      for (const match of line.text.matchAll(WORD)) {
        const word = match[0].toLowerCase();
        let matched = false;
        for (const token of tokens) {
          if (!word.startsWith(token)) continue;
          hits.add(token);
          matched = true;
        }
        if (matched) ranges.push([match.index, match.index + match[0].length]);
      }
      return { ...line, ranges };
    });
    if (hits.size > bestScore) {
      bestScore = hits.size;
      const start = Math.max(0, matches.findIndex((line) => line.ranges.length) - 1);
      best = matches.slice(start, start + max);
    }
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
