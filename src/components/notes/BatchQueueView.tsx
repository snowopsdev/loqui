import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, X, Loader2, Clock, Trash2 } from "../icons";
import { Button } from "../ui/button";
import { cn } from "../lib/utils";
import type { QueueItem } from "../../stores/batchQueueStore";
import "../margin-tools.css";

interface BatchQueueViewProps {
  queue: QueueItem[];
  byokMaxFileSizeMb: number;
  completedCount: number;
  failedCount: number;
  totalCount: number;
  isProcessing: boolean;
  onRemoveItem: (id: string) => void;
  onCancelAll: () => void;
  onClearQueue: () => void;
  onOpenNote?: (noteId: number) => void;
}

function StatusIcon({ status }: { status: QueueItem["status"] }) {
  switch (status) {
    case "done":
      return <Check size={13} className="shrink-0 text-success" aria-hidden="true" />;
    case "error":
      return <X size={13} className="shrink-0 text-destructive" aria-hidden="true" />;
    case "queued":
      return <Clock size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
    default:
      // Violet, not orange: a queued file is work in progress, not live voice.
      return (
        <Loader2
          size={13}
          className="shrink-0 animate-spin text-[color:var(--margin-accent)] motion-reduce:animate-none"
          aria-hidden="true"
        />
      );
  }
}

interface BatchWarningIndicatorProps {
  transcriptionWarning: boolean;
  diarizationWarning: boolean;
  t: (key: string) => string;
}

export function BatchWarningIndicator({
  transcriptionWarning,
  diarizationWarning,
  t,
}: BatchWarningIndicatorProps): JSX.Element | null {
  const messages: string[] = [];
  if (transcriptionWarning) messages.push(t("notes.upload.partialWarning"));
  if (diarizationWarning) messages.push(t("notes.upload.diarizationWarning"));
  if (messages.length === 0) return null;

  const label = messages.join(" ");
  return (
    <span className="flex shrink-0" role="img" title={label} aria-label={label}>
      <AlertTriangle size={11} className="text-warning" />
    </span>
  );
}

export default function BatchQueueView({
  queue,
  byokMaxFileSizeMb,
  completedCount,
  failedCount,
  totalCount,
  isProcessing,
  onRemoveItem,
  onCancelAll,
  onClearQueue,
  onOpenNote,
}: BatchQueueViewProps) {
  const { t } = useTranslation();
  const allDone =
    queue.length > 0 && queue.every((i) => i.status === "done" || i.status === "error");
  // Failed items still count as settled so the bar reaches 100% when the run ends.
  const overallProgress =
    totalCount > 0 ? Math.round(((completedCount + failedCount) / totalCount) * 100) : 0;

  return (
    <div className="margin-tool-arrive">
      <div className="mb-3">
        <div className="mb-2 flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-foreground">
            {t("notes.upload.queueProgress", {
              completed: completedCount,
              total: totalCount,
            })}
            {failedCount > 0 && (
              <span className="font-normal text-destructive">
                {" · "}
                {t("notes.upload.queueFailed", { n: failedCount })}
              </span>
            )}
          </p>
          {allDone && (
            <button type="button" onClick={onClearQueue} className="margin-tool-link">
              {t("notes.upload.clearQueue")}
            </button>
          )}
        </div>
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-[color:var(--margin-divider)]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={overallProgress}
          aria-label={t("notes.upload.queueProgress", {
            completed: completedCount,
            total: totalCount,
          })}
        >
          <div
            className="h-full rounded-full bg-[color:var(--margin-accent)] transition-[width] duration-(--motion-base) ease-(--motion-ease-std) motion-reduce:transition-none"
            style={{ width: `${overallProgress}%` }}
          />
        </div>
      </div>

      <ul className="margin-tool-list max-h-[300px] overflow-y-auto">
        {queue.map((item) => (
          <li
            key={item.id}
            data-status={item.status}
            className="margin-tool-row margin-tool-row-compact"
          >
            <StatusIcon status={item.status} />
            <span dir="auto" className="margin-tool-row-title flex-1">
              {item.name}
            </span>

            {item.status === "downloading" && (
              <div className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-[color:var(--margin-divider)]">
                <div
                  className={cn(
                    "h-full rounded-full bg-[color:var(--margin-accent)] transition-[width] duration-(--motion-base) ease-(--motion-ease-std) motion-reduce:transition-none",
                    // Percent 0 = size unknown: pulse instead of an empty bar.
                    !item.progress && "animate-pulse motion-reduce:animate-none"
                  )}
                  style={{ width: item.progress ? `${item.progress}%` : "100%" }}
                />
              </div>
            )}

            {item.status === "done" && (
              <BatchWarningIndicator
                transcriptionWarning={!!item.warning}
                diarizationWarning={!!item.diarizationWarning}
                t={t}
              />
            )}

            {item.status === "done" && item.noteId && onOpenNote && (
              <button
                type="button"
                onClick={() => onOpenNote(item.noteId!)}
                className="margin-tool-link shrink-0"
                aria-label={t("notes.upload.openNote")}
              >
                {t("notes.upload.openNote")}
              </button>
            )}

            {item.status === "error" && item.error && (
              <span
                className="max-w-32 shrink-0 truncate text-caption text-destructive"
                title={t(`notes.upload.${item.error}`, {
                  defaultValue: item.error,
                  size: byokMaxFileSizeMb,
                })}
              >
                {t(`notes.upload.${item.error}`, {
                  defaultValue: item.error,
                  size: byokMaxFileSizeMb,
                })}
              </span>
            )}

            {item.status === "queued" && (
              <button
                type="button"
                onClick={() => onRemoveItem(item.id)}
                data-destructive="true"
                className="margin-tool-row-action"
                aria-label={t("notes.upload.removeFromQueue")}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>

      {isProcessing && !allDone && (
        <div className="mt-3 flex justify-center">
          <Button variant="ghost" size="sm" onClick={onCancelAll} className="h-8 text-sm">
            {t("notes.upload.cancelAll")}
          </Button>
        </div>
      )}
    </div>
  );
}
