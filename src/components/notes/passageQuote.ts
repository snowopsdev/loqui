import { closeHistory } from "@tiptap/pm/history";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

/** A transcript passage chosen in the source pane, ready to quote into a note. */
export interface PassageQuote {
  text: string;
  /** A real speaker name. Placeholder labels ("Speaker 2") are left out. */
  speaker?: string;
  /** The passage time as shown beside it in the transcript. */
  time?: string;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

// Private-use code points stand in for the values while the translated
// template is resolved, so transcript text never passes through i18next
// interpolation (escaping, nesting or formatting) and arrives byte for byte.
const SLOTS = { text: "", speaker: "", time: "" } as const;
const SLOT_PATTERN = /[-]/g;

export function normalizePassageText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Use the first timed passage as zero, as in the transcript exports.
 * Imported offsets already in seconds retain their original starting point. */
export function passageStart(segments: readonly { timestamp?: number }[]): number {
  let start = Infinity;
  for (const { timestamp } of segments) {
    if (typeof timestamp === "number" && timestamp >= 1e9 && timestamp < start) {
      start = timestamp;
    }
  }
  return start;
}

export function formatPassageTime(
  timestamp: number | undefined,
  start?: number
): string | undefined {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp < 0) {
    return undefined;
  }
  let total = Math.floor(timestamp);
  if (timestamp >= 1e9) {
    if (start === undefined || !Number.isFinite(start) || timestamp < start) return undefined;
    total = Math.floor((timestamp - start) / (timestamp >= 1e11 ? 1000 : 1));
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** The literal text a quote adds to a note, in the reader's language. */
export function formatPassageQuote(passage: PassageQuote, t: Translate): string {
  const text = normalizePassageText(passage.text);
  if (!text) return "";
  const speaker = passage.speaker ? normalizePassageText(passage.speaker) : "";
  const time = passage.time ? normalizePassageText(passage.time) : "";
  const key =
    speaker && time
      ? "notes.margin.quoteSpeakerTime"
      : speaker
        ? "notes.margin.quoteSpeaker"
        : time
          ? "notes.margin.quoteTime"
          : "notes.margin.quoteText";
  const template = t(key, { ...SLOTS, interpolation: { escapeValue: false } });
  // A template that lost its text slot would drop the passage; keep the words.
  if (typeof template !== "string" || !template.includes(SLOTS.text)) return text;
  const values: Record<string, string> = {
    [SLOTS.text]: text,
    [SLOTS.speaker]: speaker,
    [SLOTS.time]: time,
  };
  return template.replace(SLOT_PATTERN, (slot) => values[slot] ?? "");
}

/**
 * The words the reader highlighted inside one passage, or null when the
 * selection is empty or reaches outside it (then the whole passage is used).
 */
export function selectedTextWithin(element: HTMLElement | null): string | null {
  if (!element || typeof window === "undefined") return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) {
    return null;
  }
  const text = selection.toString().trim();
  return text || null;
}

const isSpace = (character: string) => /\s/.test(character);

/**
 * One undoable step that adds `text` as literal, unmarked text. It never
 * replaces selected writing: a range selection is kept and the quote follows
 * it. With `append`, or when the selection is not in a text block, the quote
 * becomes a paragraph at the end of the document (reusing a trailing empty
 * one). The text carries no marks, so it cannot extend a link or code span,
 * and the markdown serializer escapes it like anything else typed.
 */
export function quoteInsertionTransaction(
  state: EditorState,
  text: string,
  { append = false }: { append?: boolean } = {}
): Transaction | null {
  if (!text) return null;
  const { schema, doc, selection } = state;
  const $to = selection.$to;
  const textType = schema.nodes.text;
  // A node selection (an image, a rule) is never replaced or split around.
  const isNodeSelection = (selection as { node?: unknown }).node != null;
  const inline =
    !append &&
    !isNodeSelection &&
    $to.parent.inlineContent &&
    $to.parent.canReplaceWith($to.index(), $to.index(), textType);

  const tr = state.tr;
  let caret: number;
  if (inline) {
    const offset = $to.parentOffset;
    const parent = $to.parent;
    const before = offset > 0 ? parent.textBetween(offset - 1, offset, "", "￼") : "";
    const after =
      offset < parent.content.size ? parent.textBetween(offset, offset + 1, "", "￼") : "";
    const literal =
      (before && !isSpace(before) ? " " : "") + text + (after && !isSpace(after) ? " " : "");
    tr.insert(selection.to, schema.text(literal));
    caret = selection.to + literal.length;
  } else {
    const paragraph = schema.nodes.paragraph;
    if (!paragraph) return null;
    const last = doc.lastChild;
    if (last && last.type === paragraph && last.content.size === 0) {
      const position = doc.content.size - 1;
      tr.insert(position, schema.text(text));
      caret = position + text.length;
    } else {
      const end = doc.content.size;
      tr.insert(end, paragraph.create(null, schema.text(text)));
      caret = end + 1 + text.length;
    }
  }
  tr.setSelection(TextSelection.create(tr.doc, caret));
  // The quote starts its own undo step rather than joining the typing before it.
  closeHistory(tr);
  tr.scrollIntoView();
  return tr;
}

interface QuoteTarget {
  isDestroyed?: boolean;
  isEditable?: boolean;
  view: { state: EditorState; dispatch: (tr: Transaction) => void };
}

/**
 * Inserts a quote into a live editor as a single undo step: one Undo removes
 * the whole quote, and typing afterwards starts a new step of its own.
 */
export function insertPassageQuote(
  editor: QuoteTarget,
  text: string,
  options: { append?: boolean } = {}
): boolean {
  if (editor.isDestroyed || editor.isEditable === false) return false;
  const tr = quoteInsertionTransaction(editor.view.state, text, options);
  if (!tr) return false;
  editor.view.dispatch(tr);
  editor.view.dispatch(closeHistory(editor.view.state.tr));
  return true;
}
