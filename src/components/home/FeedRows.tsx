import { ChevronRight, FileText, Layers, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/utils";
import { formatElapsed } from "../../lib/captureStatus";
import type { HomeEntry } from "../../lib/homeFeed";

// eslint-disable-next-line react-refresh/only-export-components -- Task12 publishes this pure formatting API alongside feed rows.
export function formatClockTime(ms: number, locale?: string): string {
  return new Date(ms).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

type SessionEntry = Extract<HomeEntry, { kind: "session" }>;
type NoteEntry = Extract<HomeEntry, { kind: "note" | "meeting" }>;

const ROW_CLASS =
  "home-row relative grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-3 px-3 py-3 text-start transition-colors duration-(--motion-fast) ease-(--motion-ease-std) motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

// First readable line of a note, for the row's second line.
function firstLine(content: string | null | undefined): string {
  if (!content) return "";
  for (const line of content.split(/\r?\n/)) {
    const text = line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "");
    if (text.trim()) return text.replace(/\*\*|__|`/g, "").trim();
  }
  return "";
}

export function SessionRow({
  entry,
  expanded,
  onToggle,
  containsSelection,
  children,
}: {
  entry: SessionEntry;
  expanded: boolean;
  onToggle: () => void;
  /** Wide Home: the margin shows one of this session's captures. */
  containsSelection?: boolean;
  children?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div data-session={entry.key} data-home-entry="session">
      <button
        type="button"
        aria-expanded={expanded}
        // Collapsed, the header stands in for the capture shown in the margin.
        data-selected={containsSelection && !expanded ? "true" : undefined}
        onClick={onToggle}
        className={cn(ROW_CLASS, "items-center hover:bg-foreground/4")}
      >
        <Layers size={16} aria-hidden className="text-muted-foreground" />
        <span className="min-w-0 truncate text-ui text-foreground">
          {entry.durationMs == null
            ? t("home.history.sessionNoDuration", { count: entry.items.length })
            : t("home.history.session", {
                count: entry.items.length,
                duration: formatElapsed(entry.durationMs),
              })}
        </span>
        <span className="flex items-center gap-2 text-caption">
          <span className="tabular-nums text-muted-foreground">
            {formatClockTime(entry.at, i18n.language)}
          </span>
          <span className="home-accent-link flex items-center gap-1 font-medium">
            {t(expanded ? "home.history.collapse" : "home.history.expand")}
            <ChevronRight
              size={12}
              aria-hidden
              className={cn(
                "transition-transform duration-(--motion-fast) ease-(--motion-ease-std) motion-reduce:transition-none",
                // Points along the reading direction, then down when open.
                expanded ? "rotate-90" : "rtl:-scale-x-100"
              )}
            />
          </span>
        </span>
      </button>
      {expanded && (
        <div className="ms-[1.375rem] border-s border-(--hm-divider) ps-1">{children}</div>
      )}
    </div>
  );
}

export function NoteFeedRow({
  entry,
  onOpen,
  onSelect,
  selected,
}: {
  entry: NoteEntry;
  onOpen: (noteId: number) => void;
  /** Wide Home: a click chooses the note for the margin; double-click or Enter opens it. */
  onSelect?: () => void;
  selected?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const Icon = entry.kind === "meeting" ? Users : FileText;
  const kindLabel = t(
    entry.kind === "meeting" ? "home.history.meetingRow" : "home.history.noteRow"
  );
  const snippet = firstLine(entry.note.content);
  const selectable = onSelect !== undefined;
  return (
    <button
      type="button"
      data-home-entry={entry.kind}
      data-home-select={selectable ? `n:${entry.note.id}` : undefined}
      data-selected={selected ? "true" : undefined}
      aria-current={selected ? "true" : undefined}
      onClick={selectable ? onSelect : () => onOpen(entry.note.id)}
      onDoubleClick={selectable ? () => onOpen(entry.note.id) : undefined}
      className={cn(ROW_CLASS, !selectable && "hover:bg-foreground/4")}
    >
      <Icon
        size={16}
        aria-hidden
        className={cn(
          "home-row__glyph mt-0.5",
          entry.kind === "meeting" ? "text-ai" : "text-muted-foreground"
        )}
      />
      <span className="min-w-0">
        <span
          dir="auto"
          className="home-row__title block truncate text-body font-medium text-foreground"
        >
          {entry.note.title || t("notes.list.untitledNote")}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <span className="shrink-0">{kindLabel}</span>
          {snippet && (
            <>
              <span aria-hidden>·</span>
              <span dir="auto" className="truncate">
                {snippet}
              </span>
            </>
          )}
        </span>
      </span>
      <span className="text-caption tabular-nums text-muted-foreground">
        {formatClockTime(entry.at, i18n.language)}
      </span>
    </button>
  );
}
