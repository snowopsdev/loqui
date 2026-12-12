import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioLines } from "lucide-react";
import { Button } from "./button";
import { Tooltip } from "./tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Copy, Loader2, AlertCircle, Archive, Languages, MoreVertical } from "../icons";
import type { TranscriptionItem as TranscriptionItemType } from "../../types/electron";
import { cn } from "../lib/utils";
import { formatElapsed } from "../../lib/captureStatus";
import { transcriptionLocality } from "../../lib/homeFeed";
import { providerDisplayLabel } from "../../lib/locality";
import { LocalityRing } from "./LocalityRing";
import { DiscardedSummary, TranscriptionFailureDetails } from "./TranscriptionItemParts";
import {
  formatRowTime,
  useTranscriptionActions,
  type TranscriptionActionHandlers,
} from "./transcriptionActions";

const ACTION_BUTTON_CLASS =
  "relative z-10 h-7 w-7 rounded-full text-muted-foreground dark:text-muted-foreground hover:text-foreground dark:hover:text-foreground hover:bg-foreground/8 dark:hover:bg-foreground/8 data-[state=open]:bg-foreground/8 dark:data-[state=open]:bg-foreground/8 data-[state=open]:text-foreground dark:data-[state=open]:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

interface TranscriptionItemProps extends TranscriptionActionHandlers {
  item: TranscriptionItemType;
  words?: number;
  focused?: boolean;
  nested?: boolean;
  /**
   * Wide Home: the row is one entry in a list whose margin shows the whole
   * dictation. Choosing the row selects it instead of copying, and the
   * original moves to the margin.
   */
  onSelect?: () => void;
  selected?: boolean;
}

export default function TranscriptionItem({
  item,
  onCopy,
  onDelete,
  onShowAudioInFolder,
  onRetryTranscription,
  onOpenSettings,
  words,
  focused,
  nested,
  onSelect,
  selected,
}: TranscriptionItemProps) {
  const { t, i18n } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const labelId = useId();
  const selectable = onSelect !== undefined;
  const { state, isRetrying, menuActions } = useTranscriptionActions(
    item,
    { onCopy, onDelete, onShowAudioInFolder, onRetryTranscription, onOpenSettings },
    // The margin shows the original beside a selectable row.
    { onToggleRaw: selectable ? undefined : () => setIsExpanded((expanded) => !expanded) }
  );
  const { isFailed, isDiscarded, isTranscribed, rawText } = state;

  const formattedTime = formatRowTime(item.timestamp, i18n.language);
  const locality = transcriptionLocality(item.provider);
  const providerLabel =
    locality?.locality === "remote" ? providerDisplayLabel(locality.providerId, t) : null;
  // Mouse convenience; the visible Copy button is the keyboard/AT path.
  // Selecting text never copies the whole row.
  const copyUnlessSelecting = () => {
    if (window.getSelection()?.toString()) return;
    onCopy(item.text);
  };

  const isTranslation = item.route_kind === "translation";
  const Glyph = isFailed
    ? AlertCircle
    : isDiscarded
      ? Archive
      : isTranslation
        ? Languages
        : AudioLines;

  return (
    <div
      data-transcript-id={item.id}
      data-home-entry="dictation"
      data-focused={focused ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-status={item.status}
      data-nested={nested ? "true" : undefined}
      className={cn(
        "home-row group/row relative grid grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-3 px-3 py-3 transition-colors duration-(--motion-fast) ease-(--motion-ease-std) motion-reduce:transition-none",
        isFailed && !selected && "bg-destructive/5"
      )}
    >
      {selectable && (
        // Stretched over the row so the whole entry is one target; the row's
        // own controls sit above it. Arrow keys move between these (HistoryView).
        <button
          type="button"
          data-home-select={`t:${item.id}`}
          aria-current={selected ? "true" : undefined}
          aria-labelledby={labelId}
          onClick={onSelect}
          className="absolute inset-0 z-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        />
      )}
      <Glyph
        size={16}
        aria-hidden
        className={cn(
          "home-row__glyph mt-0.5 shrink-0",
          isFailed ? "text-destructive" : "text-muted-foreground"
        )}
      />

      <div id={labelId} className="col-start-2 row-start-1 min-w-0">
        {isFailed ? (
          <TranscriptionFailureDetails
            item={item}
            onOpenSettings={onOpenSettings}
            compact={selectable}
            hideIcon
          />
        ) : isDiscarded ? (
          <DiscardedSummary item={item} />
        ) : (
          <p
            dir="auto"
            className={cn(
              "text-body wrap-break-word whitespace-pre-wrap text-foreground",
              selectable ? "home-row__title line-clamp-1 font-medium" : "line-clamp-4"
            )}
            onClick={selectable ? undefined : copyUnlessSelecting}
          >
            {item.text}
          </p>
        )}
        {(isTranscribed || isDiscarded) && (
          <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption tabular-nums text-muted-foreground">
            {isTranscribed && item.audio_duration_ms != null && (
              <span>{formatElapsed(item.audio_duration_ms)}</span>
            )}
            {isTranscribed && words != null && (
              <span>
                {item.audio_duration_ms != null && "· "}
                {t("home.history.words", { count: words })}
              </span>
            )}
            {locality && (
              <span className="inline-flex shrink-0 ps-1" data-history-locality>
                <LocalityRing
                  size={14}
                  locality={locality.locality}
                  label={t(`locality.${locality.locality}`, { provider: providerLabel ?? "" })}
                />
              </span>
            )}
          </span>
        )}
      </div>

      <div className="col-start-3 row-start-1 flex flex-col items-end gap-1">
        <span className="text-caption tabular-nums text-muted-foreground">{formattedTime}</span>
        <div
          data-row-actions="true"
          className="-me-1.5 flex items-center gap-1 text-muted-foreground"
        >
          {isTranscribed && (
            <Tooltip content={t("controlPanel.history.copyText")}>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("controlPanel.history.copyText")}
                onClick={() => onCopy(item.text)}
                className={ACTION_BUTTON_CLASS}
              >
                <Copy size={13} />
              </Button>
            </Tooltip>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                disabled={isRetrying}
                aria-label={t("controlPanel.history.moreActions")}
                className={ACTION_BUTTON_CLASS}
              >
                {isRetrying ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <MoreVertical size={13} />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menuActions.map(({ key, icon: Icon, label, onSelect: run, destructive }) => (
                <DropdownMenuItem
                  key={key}
                  onSelect={run}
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
      </div>

      {!selectable && isTranscribed && rawText !== null && (
        <div
          inert={!isExpanded}
          className={cn(
            "col-start-2 col-span-2 grid transition-[grid-template-rows] duration-(--motion-base) ease-(--motion-ease-std) motion-reduce:transition-none",
            isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="mt-2 border-t border-border/70 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-caption font-medium uppercase tracking-wider text-muted-foreground">
                  {t("controlPanel.history.rawTranscript")}
                </span>
                <Tooltip content={t("controlPanel.history.copyRawTranscript")}>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("controlPanel.history.copyRawTranscript")}
                    onClick={() => onCopy(rawText)}
                    className={cn(ACTION_BUTTON_CLASS, "h-5 w-5 rounded-sm")}
                  >
                    <Copy size={10} />
                  </Button>
                </Tooltip>
              </div>
              <p dir="auto" className="mt-1 text-caption leading-relaxed text-muted-foreground">
                {rawText}
              </p>
              {rawText === item.text && (
                <p className="mt-1 text-caption italic text-muted-foreground">
                  {t("controlPanel.history.noAiProcessing")}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
