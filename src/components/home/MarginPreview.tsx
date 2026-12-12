import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight } from "lucide-react";
import { ArchiveRestore, Check, Copy, Loader2, MoreHorizontal, RotateCcw } from "../icons";
import { cn } from "../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { LocalityRing } from "../ui/LocalityRing";
import { DiscardedSummary, TranscriptionFailureDetails } from "../ui/TranscriptionItemParts";
import {
  useTranscriptionActions,
  type TranscriptionActionHandlers,
} from "../ui/transcriptionActions";
import { formatElapsed } from "../../lib/captureStatus";
import { parseDbTimestamp, transcriptionLocality } from "../../lib/homeFeed";
import { providerDisplayLabel } from "../../lib/locality";
import { formatMmSs } from "../../utils/formatDuration";
import type { NoteItem, TranscriptionItem } from "../../types/electron";
import { CreateNoteFromDictation } from "./CreateNoteFromDictation";
import { highlightParts, notePreviewLines, type HomeSelection } from "./homeSelection";

const COPIED_MS = 1500;

const PRIMARY_PILL =
  "home-pill inline-flex h-9 items-center gap-2 rounded-full bg-foreground px-4 text-ui font-semibold text-background hover:opacity-90 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-(--hm-source)";
const SECONDARY_PILL =
  "home-pill inline-flex h-9 items-center gap-2 rounded-full border border-(--hm-divider) bg-(--hm-paper) px-3 text-ui font-medium text-foreground hover:bg-foreground/5 data-[state=open]:bg-foreground/5 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-ring";

function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((part, index) =>
        part.match ? <mark key={index}>{part.text}</mark> : part.text
      )}
    </>
  );
}

function formatStamp(ms: number, locale: string): string {
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function PreviewHeader({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="me-auto text-title text-foreground">{title}</h2>
      {aside}
    </header>
  );
}

function Meta({ parts }: { parts: Array<string | null | false | undefined> }) {
  const shown = parts.filter((part): part is string => Boolean(part));
  if (shown.length === 0) return null;
  return (
    <p className="mt-1 text-ui font-normal tabular-nums text-muted-foreground">
      {shown.join(" · ")}
    </p>
  );
}

function DictationPreview({
  item,
  words,
  query,
  handlers,
}: {
  item: TranscriptionItem;
  words: number;
  query: string;
  handlers: TranscriptionActionHandlers;
}) {
  const { t, i18n } = useTranslation();
  const { state, isRetrying, retry, retryLabel, menuActions } = useTranscriptionActions(
    item,
    handlers
  );
  const { isFailed, isDiscarded, isTranscribed, hasAudio, rawText } = state;
  const [copied, setCopied] = useState<"text" | "raw" | null>(null);
  const copiedTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    },
    []
  );
  const copy = (which: "text" | "raw", text: string) => {
    handlers.onCopy(text);
    setCopied(which);
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
  };

  const locality = transcriptionLocality(item.provider);
  const localityLabel = locality
    ? t(`locality.${locality.locality}`, {
        provider:
          locality.locality === "remote" ? providerDisplayLabel(locality.providerId, t) : "",
      })
    : null;
  const kind = t(
    item.route_kind === "translation" ? "routes.names.translation" : "table.kind.dictation"
  );
  // Recovery leads: a failed or discarded capture's first action is to get it back.
  const recovery = hasAudio && (isFailed || isDiscarded);
  const overflow = menuActions.filter(
    (action) => !(recovery && (action.key === "retry" || action.key === "recover"))
  );

  return (
    <>
      <PreviewHeader
        title={kind}
        aside={
          locality &&
          localityLabel && (
            <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
              <LocalityRing size={14} locality={locality.locality} label={localityLabel} />
              <span aria-hidden>{localityLabel}</span>
            </span>
          )
        }
      />
      <Meta
        parts={[
          formatStamp(parseDbTimestamp(item.timestamp), i18n.language),
          isTranscribed && item.audio_duration_ms != null && formatElapsed(item.audio_duration_ms),
          isTranscribed && t("home.history.words", { count: words }),
        ]}
      />

      {isFailed ? (
        <div className="mt-5 rounded-lg border border-(--hm-divider) bg-(--hm-paper) p-3">
          <TranscriptionFailureDetails item={item} onOpenSettings={handlers.onOpenSettings} />
        </div>
      ) : isDiscarded ? (
        <div className="mt-5">
          <DiscardedSummary item={item} />
        </div>
      ) : (
        <p
          dir="auto"
          data-margin-text
          className="mt-5 text-heading font-normal leading-relaxed wrap-break-word whitespace-pre-wrap text-foreground select-text"
        >
          <Highlighted text={item.text} query={query} />
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        {isTranscribed && (
          <button
            type="button"
            onClick={() => copy("text", item.text)}
            aria-label={t("controlPanel.history.copyText")}
            className={PRIMARY_PILL}
          >
            {copied === "text" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            <span aria-live="polite">
              {copied === "text" ? t("common.copied") : t("common.copy")}
            </span>
          </button>
        )}
        <CreateNoteFromDictation item={item} disabled={isRetrying} className={SECONDARY_PILL} />
        {recovery && (
          <button type="button" onClick={retry} disabled={isRetrying} className={PRIMARY_PILL}>
            {isRetrying ? (
              <Loader2 size={15} aria-hidden className="animate-spin" />
            ) : isDiscarded ? (
              <ArchiveRestore size={15} aria-hidden />
            ) : (
              <RotateCcw size={15} aria-hidden />
            )}
            {isDiscarded ? t("controlPanel.history.discarded.recover") : retryLabel}
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={isRetrying}
              aria-label={t("controlPanel.history.moreActions")}
              className={cn(SECONDARY_PILL, "w-9 justify-center px-0")}
            >
              {isRetrying && !recovery ? (
                <Loader2 size={15} aria-hidden className="animate-spin" />
              ) : (
                <MoreHorizontal size={15} aria-hidden />
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {overflow.map(({ key, icon: Icon, label, onSelect, destructive }) => (
              <DropdownMenuItem
                key={key}
                onSelect={onSelect}
                className={cn(
                  "gap-2.5 focus-visible:ring-2 focus-visible:ring-ring",
                  destructive && "text-destructive focus:bg-background focus:text-destructive"
                )}
              >
                <Icon size={14} className="shrink-0" />
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {isTranscribed && rawText !== null && (
        <section className="mt-7 border-t border-(--hm-divider) pt-4" data-margin-original>
          <h3 className="text-ui font-semibold text-foreground">
            {t("setupFlow.cleanup.original")}
          </h3>
          <p
            dir="auto"
            className="mt-1.5 text-body wrap-break-word whitespace-pre-wrap text-muted-foreground select-text"
          >
            <Highlighted text={rawText} query={query} />
          </p>
          {rawText === item.text ? (
            <p className="mt-2 text-caption italic text-muted-foreground">
              {t("controlPanel.history.noAiProcessing")}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => copy("raw", rawText)}
              className="home-pill home-accent-link mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-sm text-ui font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {copied === "raw" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
              <span aria-live="polite">
                {copied === "raw"
                  ? t("common.copied")
                  : t("controlPanel.history.copyRawTranscript")}
              </span>
            </button>
          )}
        </section>
      )}
    </>
  );
}

function NotePreview({
  kind,
  note,
  at,
  query,
  onOpenNote,
}: {
  kind: "note" | "meeting";
  note: NoteItem;
  at: number;
  query: string;
  onOpenNote: (noteId: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const lines = notePreviewLines(note.content, query);
  const duration =
    kind === "meeting" && note.audio_duration_seconds != null && note.audio_duration_seconds > 0
      ? formatMmSs(Math.round(note.audio_duration_seconds))
      : null;
  return (
    <>
      <PreviewHeader title={t(kind === "meeting" ? "table.kind.meeting" : "table.kind.note")} />
      <Meta parts={[formatStamp(at, i18n.language), duration]} />
      <h3 dir="auto" className="mt-5 text-heading text-foreground wrap-break-word">
        <Highlighted text={note.title || t("notes.list.untitledNote")} query={query} />
      </h3>
      {lines.length > 0 && (
        <div className="mt-2 space-y-1.5" data-margin-excerpt>
          {lines.map((line, index) => (
            <p
              key={index}
              dir="auto"
              className="text-body wrap-break-word text-foreground/80 select-text"
            >
              <Highlighted text={line} query={query} />
            </p>
          ))}
        </div>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => onOpenNote(note.id)} className={PRIMARY_PILL}>
          {t("agentMode.tools.openNote")}
          <ArrowUpRight size={15} aria-hidden className="rtl:-scale-x-100" />
        </button>
      </div>
    </>
  );
}

export interface MarginPreviewProps {
  selection: HomeSelection | null;
  query: string;
  handlers: TranscriptionActionHandlers;
  onOpenNote: (noteId: number) => void;
  /** Coming up, so the calendar stays one glance away beside the list. */
  calendar: ReactNode;
}

export function MarginPreview({
  selection,
  query,
  handlers,
  onOpenNote,
  calendar,
}: MarginPreviewProps) {
  const { t } = useTranslation();
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // New selections open at the heading, even after reading a long dictation.
    if (pane.current) pane.current.scrollTop = 0;
  }, [selection?.key]);
  return (
    <aside
      ref={pane}
      aria-label={t("transcriptionPreview.label")}
      data-home-margin
      className="home-margin__pane flex min-h-0 w-[clamp(20rem,40%,32rem)] shrink-0 flex-col overflow-y-auto border-s border-(--hm-divider) bg-(--hm-source) px-7 pt-7 pb-8"
    >
      {selection && (
        <div key={selection.key} className="home-preview" data-preview-kind={selection.kind}>
          {selection.kind === "dictation" ? (
            <DictationPreview
              item={selection.item}
              words={selection.words}
              query={query}
              handlers={handlers}
            />
          ) : (
            <NotePreview
              kind={selection.kind}
              note={selection.note}
              at={selection.at}
              query={query}
              onOpenNote={onOpenNote}
            />
          )}
        </div>
      )}
      <div className={cn(selection && "mt-10 border-t border-(--hm-divider) pt-3")}>{calendar}</div>
    </aside>
  );
}
