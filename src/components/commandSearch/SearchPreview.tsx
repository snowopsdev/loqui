import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Captions, CircleAlert, Copy, Check } from "lucide-react";
import { useUiLocale } from "../../hooks/useUiLocale";
import { highlightSegments, type MatchRange } from "../../lib/fuzzyMatch";
import { countWords, transcriptionLocality } from "../../lib/homeFeed";
import { providerDisplayLabel } from "../../lib/locality";
import { formatRelativeTime } from "../../utils/dateFormatting";
import { formatMmSs } from "../../utils/formatDuration";
import { LocalityRing } from "../ui/LocalityRing";
import type { PaletteRow } from "./paletteSections";
import { noteExcerpt, participantNames, queryRanges, transcriptQuote } from "./previewText";

export interface SearchPreviewProps {
  /** The keyboard/hover selection. Previewing never runs or opens it. */
  row: PaletteRow | undefined;
  query: string;
  /** The same title and breadcrumb the selected row shows. */
  title: string;
  meta: string;
  hint: string;
  actionsRef: React.Ref<HTMLElement>;
  onFocus: () => void;
  onOpen: () => void;
}

function Marked({ text, ranges }: { text: string; ranges: MatchRange[] }) {
  return (
    <>
      {highlightSegments(text, ranges).map((segment, index) =>
        segment.match ? (
          <mark key={index}>{segment.text}</mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        )
      )}
    </>
  );
}

const KIND_KEY: Record<PaletteRow["kind"], string> = {
  note: "chat.sources.note",
  meeting: "chat.sources.meeting",
  transcript: "table.kind.dictation",
  conversation: "commandSearch.meta.chat",
  container: "mention.folderMeta",
  command: "commandSearch.sections.commands",
  seeAllTranscripts: "table.kind.dictation",
  ask: "chat.assistant",
};

/**
 * The lavender margin beside the result list. It renders only data the palette
 * already holds for the selected row, so moving the selection never fetches,
 * opens a note or runs a command. Only the footer button (or Enter in the
 * query field) acts, through the same path as clicking the row.
 */
export function SearchPreview({
  row,
  query,
  title,
  meta,
  hint,
  actionsRef,
  onFocus,
  onOpen,
}: SearchPreviewProps) {
  const { t } = useTranslation();
  const locale = useUiLocale();
  const term = query.trim();
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    []
  );

  if (!row) {
    return (
      <aside className="margin-search__margin" aria-label={t("transcriptionPreview.label")}>
        <div className="margin-search__scroll">
          <p className="margin-search__muted">
            {term ? t("commandSearch.noResults") : t("commandSearch.emptyState")}
          </p>
        </div>
      </aside>
    );
  }

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(null), 1500);
    } catch {
      // The text stays visible and selectable when the clipboard is unavailable.
    }
  };

  const details: string[] = [];
  let body: React.ReactNode = null;
  let locality: React.ReactNode = null;
  let status: React.ReactNode = null;
  let secondary: React.ReactNode = null;
  let primary = t("commandSearch.footer.open");

  switch (row.kind) {
    case "note":
    case "meeting": {
      const note = row.note;
      if (meta) details.push(meta);
      const when = formatRelativeTime(note.updated_at, t, locale);
      if (when) details.push(when);
      const people = participantNames(note.participants);
      if (people.length) details.push(people.join(", "));
      if (note.audio_duration_seconds) details.push(formatMmSs(note.audio_duration_seconds));
      const lines = noteExcerpt(note, term);
      const quote = transcriptQuote(note.transcript, term);
      body = (
        <>
          {lines.length > 0 && (
            <div className="margin-search__body" dir="auto">
              {lines.map((line, index) => {
                const Tag = line.heading ? "h4" : "p";
                return (
                  <Tag key={index} dir="auto">
                    {line.omittedBefore && "… "}
                    <Marked text={line.text} ranges={line.ranges} />
                  </Tag>
                );
              })}
            </div>
          )}
          {quote && (
            <section className="margin-search__quote">
              <p className="margin-search__source">
                <Captions size={14} aria-hidden />
                <span dir="auto">{quote.speaker ?? t("notes.editor.transcript")}</span>
              </p>
              <p dir="auto">
                <Marked text={quote.text} ranges={quote.ranges} />
              </p>
            </section>
          )}
        </>
      );
      break;
    }
    case "transcript": {
      const item = row.transcript;
      const when = formatRelativeTime(item.created_at, t, locale);
      if (when) details.push(when);
      const words = countWords(item.text);
      if (words) details.push(t("home.history.words", { count: words }));
      if (item.audio_duration_ms)
        details.push(formatMmSs(Math.round(item.audio_duration_ms / 1000)));
      const place = transcriptionLocality(item.provider);
      if (place) {
        const label = t(`locality.${place.locality}`, {
          provider: place.locality === "remote" ? providerDisplayLabel(place.providerId, t) : "",
        });
        locality = (
          <span className="margin-search__locality">
            <LocalityRing size={16} locality={place.locality} label={label} />
            <span aria-hidden>{label}</span>
          </span>
        );
      }
      if (item.status === "failed" || item.status === "discarded") {
        status = (
          <p className="margin-search__status" role="note">
            <CircleAlert size={14} aria-hidden />
            {t(
              item.status === "failed"
                ? "controlPanel.history.transcriptionFailed"
                : "controlPanel.history.discarded.badge"
            )}
          </p>
        );
      }
      const raw = item.raw_text?.trim();
      body = (
        <>
          {item.text && (
            <p className="margin-search__text" dir="auto">
              <Marked text={item.text} ranges={row.ranges} />
            </p>
          )}
          {raw && raw !== item.text.trim() && (
            <section className="margin-search__quote">
              <h4>{t("controlPanel.history.rawTranscript")}</h4>
              <p dir="auto">
                <Marked text={raw} ranges={queryRanges(term, raw)} />
              </p>
            </section>
          )}
        </>
      );
      if (item.text)
        secondary = (
          <button
            type="button"
            className="margin-search__action"
            onClick={() => void copy(`t-${item.id}`, item.text)}
          >
            {copied === `t-${item.id}` ? (
              <Check size={14} aria-hidden />
            ) : (
              <Copy size={14} aria-hidden />
            )}
            {copied === `t-${item.id}` ? t("common.copied") : t("controlPanel.history.copyText")}
          </button>
        );
      break;
    }
    case "conversation": {
      details.push(t("commandSearch.meta.chat"));
      const when = formatRelativeTime(row.conversation.updated_at, t, locale);
      if (when) details.push(when);
      const excerpt = row.conversation.last_message?.trim();
      if (excerpt)
        body = (
          <p className="margin-search__text" dir="auto">
            <Marked
              text={excerpt.slice(0, 600)}
              ranges={queryRanges(term, excerpt.slice(0, 600))}
            />
          </p>
        );
      break;
    }
    case "container":
      if (meta) details.push(meta);
      break;
    case "command":
      // A command preview names it and its shortcut; it runs only on request.
      primary = title;
      break;
    case "seeAllTranscripts":
      break;
    case "ask":
      primary = t("commandSearch.commands.askAssistant");
      break;
  }

  const heading = row.kind === "transcript" ? null : title;
  return (
    <aside className="margin-search__margin" aria-label={t("transcriptionPreview.label")}>
      <div key={row.key} className="margin-search__reveal">
        <div className="margin-search__scroll">
          <header className="margin-search__kicker">
            <h3>{t(KIND_KEY[row.kind])}</h3>
            {locality}
            {hint && (
              <kbd dir="ltr" className="margin-search__kbd">
                {hint}
              </kbd>
            )}
          </header>
          {details.length > 0 && (
            <p className="margin-search__details" dir="auto">
              {details.join(" · ")}
            </p>
          )}
          {heading && (
            <h2 className="margin-search__title" dir="auto">
              <Marked text={heading} ranges={"ranges" in row ? row.ranges : []} />
            </h2>
          )}
          {status}
          {body}
        </div>
        <footer ref={actionsRef} className="margin-search__actions" onFocus={onFocus}>
          <button type="button" className="margin-search__action" data-primary onClick={onOpen}>
            <span dir="auto" className="truncate">
              {primary}
            </span>
            <ArrowUpRight size={14} aria-hidden className="rtl:-scale-x-100" />
          </button>
          {secondary}
        </footer>
      </div>
    </aside>
  );
}
