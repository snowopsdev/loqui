import { useTranslation } from "react-i18next";
import { AlertCircle } from "../icons";
import type { TranscriptionItem as TranscriptionItemType } from "../../types/electron";
import { transcriptionState } from "./transcriptionActions";

const SETTINGS_LINK_CLASS =
  "relative z-10 cursor-pointer rounded-sm text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/** What went wrong and the next step, in readable ink on any surface. */
export function TranscriptionFailureDetails({
  item,
  onOpenSettings,
  compact,
  hideIcon,
}: {
  item: TranscriptionItemType;
  onOpenSettings?: () => void;
  /** One line for the wide Home list; the margin shows the whole message. */
  compact?: boolean;
  /** The row already leads with an alert glyph. */
  hideIcon?: boolean;
}) {
  const { t } = useTranslation();
  const { hasAudio, isConfigError, isLimitError, isOfflineError } = transcriptionState(item);
  return (
    <div className="flex items-start gap-2">
      {!hideIcon && (
        <AlertCircle size={14} aria-hidden className="mt-0.5 shrink-0 text-destructive" />
      )}
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">
          {t("controlPanel.history.transcriptionFailed")}
        </p>
        {item.error_message && (
          <p
            dir="auto"
            className={
              compact
                ? "mt-0.5 truncate text-xs text-muted-foreground"
                : "mt-0.5 text-xs leading-relaxed wrap-break-word text-muted-foreground"
            }
          >
            {item.error_message}
          </p>
        )}
        {isConfigError && (
          <p className="mt-1 text-xs text-muted-foreground">
            {hasAudio ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenSettings?.()}
                  className={SETTINGS_LINK_CLASS}
                >
                  {t("controlPanel.history.failedCtaSettings")}
                </button>{" "}
                {t("controlPanel.history.failedCtaAndRetry")}
              </>
            ) : (
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className={SETTINGS_LINK_CLASS}
              >
                {t("controlPanel.history.failedCtaSettingsOnly")}
              </button>
            )}
          </p>
        )}
        {isLimitError && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("controlPanel.history.failedLimitReached")}
          </p>
        )}
        {isOfflineError && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("controlPanel.history.failedOffline")}
          </p>
        )}
      </div>
    </div>
  );
}

export function DiscardedSummary({ item }: { item: TranscriptionItemType }) {
  const { t } = useTranslation();
  const { discardedDuration } = transcriptionState(item);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium uppercase tracking-wide text-muted-foreground">
        {t("controlPanel.history.discarded.badge")}
      </span>
      <span className="truncate text-sm text-muted-foreground">
        {discardedDuration
          ? t("controlPanel.history.discarded.recordingWithDuration", {
              duration: discardedDuration,
            })
          : t("controlPanel.history.discarded.recording")}
      </span>
    </div>
  );
}
