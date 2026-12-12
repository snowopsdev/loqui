import type { NoteItem, TranscriptionItem } from "../../types/electron";

// Home margin → Notes hand-off: a completed dictation becomes a NEW private
// note whose body is the dictated words as literal text. Nothing here records,
// calls a provider, edits the source dictation or writes to an existing note.

const TITLE_WORDS = 6;
const TITLE_MAX_CHARS = 80;

/** Only a finished, retained dictation with words in it can seed a note. */
export function canCreateNoteFromDictation(
  item: Pick<TranscriptionItem, "status" | "text" | "deleted_at">,
  retentionEnabled: boolean
): boolean {
  return (
    retentionEnabled &&
    item.status === "completed" &&
    !item.deleted_at &&
    typeof item.text === "string" &&
    item.text.trim().length > 0
  );
}

// Characters that open inline Markdown anywhere in a line: escapes, code spans,
// emphasis, strikethrough, links/images/task boxes/mentions, autolinks and raw
// HTML, and character references (`&amp;` would otherwise lose its letters).
const INLINE_SPECIAL = /[\\`*_~[\]<&]/g;
// Line starts that open a block: headings, quotes, bullets, setext rules.
const BLOCK_START = /^[#>+\-=]/;
// "1." / "1)" opens an ordered list.
const ORDERED_START = /^(\d{1,9})([.)])/;

/**
 * Dictated words as Markdown that the note editor (tiptap-markdown over
 * markdown-it, html off) reads back as the same literal text. Each dictated
 * line becomes its own paragraph; indentation and trailing spaces are dropped,
 * so they can neither open a code block nor force a hard break.
 */
export function dictationNoteMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const escaped = line.replace(INLINE_SPECIAL, "\\$&");
      if (BLOCK_START.test(escaped)) return `\\${escaped}`;
      return escaped.replace(ORDERED_START, "$1\\$2");
    })
    .join("\n\n");
}

/** The first few dictated words, or the localized untitled label. */
export function dictationNoteTitle(text: string, untitled: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return untitled;
  let title = words.slice(0, TITLE_WORDS).join(" ");
  const cut = words.length > TITLE_WORDS || title.length > TITLE_MAX_CHARS;
  if (title.length > TITLE_MAX_CHARS) title = title.slice(0, TITLE_MAX_CHARS).trimEnd();
  return cut ? `${title}…` : title;
}

export type SaveNote = (
  title: string,
  content: string,
  noteType?: string,
  sourceFile?: string | null,
  audioDuration?: number | null,
  folderId?: number | null,
  spaceId?: number | null
) => Promise<{ success: boolean; note?: NoteItem }>;

export interface CreateNoteFromDictationDeps {
  text: string;
  untitled: string;
  saveNote: SaveNote;
  openNote: (noteId: number) => void;
  /** False once the user has left the dictation or the workspace. */
  isEligible: () => boolean;
}

export type CreateNoteFromDictationResult =
  { status: "opened"; noteId: number } | { status: "saved"; noteId: number } | { status: "failed" };

/**
 * Saves one new personal note in the private space's default folder (null
 * folder and space resolve there in the database), then opens it only if the
 * user is still on the dictation that asked for it.
 */
export async function createNoteFromDictation({
  text,
  untitled,
  saveNote,
  openNote,
  isEligible,
}: CreateNoteFromDictationDeps): Promise<CreateNoteFromDictationResult> {
  let result: Awaited<ReturnType<SaveNote>>;
  try {
    result = await saveNote(
      dictationNoteTitle(text, untitled),
      dictationNoteMarkdown(text),
      "personal",
      null,
      null,
      null,
      null
    );
  } catch {
    return { status: "failed" };
  }
  if (!result?.success || !result.note) return { status: "failed" };
  const noteId = result.note.id;
  if (!isEligible()) return { status: "saved", noteId };
  // Opening Notes unmounts Home. The workspace owns any pending read from here.
  openNote(noteId);
  return { status: "opened", noteId };
}
