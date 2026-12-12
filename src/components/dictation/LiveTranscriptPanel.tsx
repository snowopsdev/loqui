import { useMemo } from "react";
import { Check, ChevronDown, Copy, Monitor, Square } from "../icons";
import { useTranslation } from "react-i18next";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { useStickToBottom } from "../../hooks/useStickToBottom";
import { splitTranscriptForShimmer } from "../../utils/liveTranscriptPresentation";
import {
  LIVE_TRANSCRIPT_STAGE_LABEL_KEY,
  liveTranscriptStage,
  type LiveTranscriptPhase,
} from "./liveTranscriptStage";
import { liveTranscriptRouteLine, type PillSession } from "./pillLocality";
import { RecordingClock } from "./RecordingClock";

export type { LiveTranscriptPhase };

interface LiveTranscriptPanelProps {
  text: string;
  measurementText: string;
  phase: LiveTranscriptPhase;
  /** The mic is open for this transcript's own dictation. */
  recording: boolean;
  micUnavailable?: boolean;
  /** The pipeline's reported stage after Stop ("transcribing" | "cleaning"). */
  processingStage?: string | null;
  recordingStartedAt?: number | null;
  /** Frozen routes for the model line; without one the line stays hidden. */
  session?: PillSession | null;
  controlsVisible: boolean;
  contentVisible: boolean;
  onStop?: () => void;
  onCollapse: () => void;
  onHoldChange?: (held: boolean) => void;
}

const COPIED_RESET_MS = 1600;
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const ICON_BUTTON = `inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-3 hover:text-foreground disabled:pointer-events-none disabled:opacity-35 ${FOCUS_RING}`;
// Header and text share one fade. The size mirror repeats the text's block padding.
const CONTENT_FADE =
  "transition-[opacity,transform] delay-0 duration-(--motion-fast) ease-(--motion-ease-enter)";
const TEXT_PADDING_BLOCK = "pb-3 pt-1";

export function LiveTranscriptPanel({
  text,
  measurementText,
  phase,
  recording,
  micUnavailable = false,
  processingStage = null,
  recordingStartedAt = null,
  session,
  controlsVisible,
  contentVisible,
  onStop,
  onCollapse,
  onHoldChange,
}: LiveTranscriptPanelProps) {
  const { t } = useTranslation();
  const {
    scrollRef,
    handleScroll,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  } = useStickToBottom<HTMLDivElement>(text, { resetToTop: !text });
  const { copied, copy: handleCopy } = useCopyFeedback(text, { resetMs: COPIED_RESET_MS });
  const stage = liveTranscriptStage({ phase, recording, processingStage });
  const waitingForMic = recording && micUnavailable;
  const shouldShimmer = Boolean(text) && stage !== "final";
  const shimmerParts = useMemo(
    () => (shouldShimmer ? splitTranscriptForShimmer(text) : { settled: text, active: "" }),
    [shouldShimmer, text]
  );
  const routeLine = session === undefined ? "" : liveTranscriptRouteLine(session, stage, t);
  const working = stage === "transcribing" || stage === "cleaning";
  const hold = {
    onMouseEnter: () => onHoldChange?.(true),
    onMouseLeave: () => onHoldChange?.(false),
  };
  const fade = contentVisible
    ? "translate-y-0 opacity-100"
    : "pointer-events-none translate-y-2 opacity-0";

  return (
    <>
      <header
        {...hold}
        className={`flex h-12 shrink-0 items-center justify-between gap-2 ps-5 pe-3 pt-2 ${CONTENT_FADE} ${fade}`}
        aria-hidden={!contentVisible}
      >
        {/* Announced by the pill's own label; this line is for the eye. */}
        <p className="live-transcript-phase" data-phase={waitingForMic ? "unavailable" : stage}>
          <span className="live-transcript-phase__dot" aria-hidden="true" />
          <span className="truncate" aria-live="polite">
            {t(
              waitingForMic
                ? "app.mic.waitingForMicrophone"
                : LIVE_TRANSCRIPT_STAGE_LABEL_KEY[stage]
            )}
          </span>
          {recording ? (
            <RecordingClock startedAt={recordingStartedAt} className="live-transcript-clock" />
          ) : null}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={!contentVisible || !text.trim()}
            tabIndex={contentVisible ? 0 : -1}
            className={ICON_BUTTON}
            aria-label={copied ? t("transcriptionPreview.copied") : t("transcriptionPreview.copy")}
            title={t("transcriptionPreview.copy")}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
          <button
            type="button"
            onClick={onCollapse}
            disabled={!contentVisible}
            tabIndex={contentVisible ? 0 : -1}
            className={ICON_BUTTON}
            aria-label={t("transcriptionPreview.collapse", { defaultValue: "Collapse transcript" })}
            title={t("transcriptionPreview.collapse", { defaultValue: "Collapse transcript" })}
          >
            <ChevronDown className="size-4" />
          </button>
        </div>
      </header>

      <main
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        {...hold}
        data-panel-scroll-region
        className={`agent-chat-scroll min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 ${TEXT_PADDING_BLOCK} ${CONTENT_FADE} ${fade}`}
        aria-label={t("transcriptionPreview.label")}
        aria-busy={shouldShimmer}
        aria-hidden={!contentVisible}
        aria-live="polite"
      >
        {text ? (
          <p
            dir="auto"
            className="select-text whitespace-pre-wrap break-words text-base leading-relaxed text-foreground"
          >
            <span>{shimmerParts.settled}</span>
            {shimmerParts.active && (
              <span className="inline-response-shimmer">{shimmerParts.active}</span>
            )}
          </p>
        ) : (
          <p className="text-base leading-relaxed text-muted-foreground">
            {t("transcriptionPreview.waitingForInput")}
          </p>
        )}
      </main>

      {routeLine || working ? (
        <div
          className={`live-transcript-route ${CONTENT_FADE} ${fade}`}
          data-working={working || undefined}
          aria-hidden={!contentVisible}
        >
          {routeLine ? (
            <>
              <Monitor className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate" title={routeLine}>
                {routeLine}
              </span>
            </>
          ) : null}
        </div>
      ) : null}

      {/* The speaking pill docks at this footer's start edge with its cancel. */}
      <footer
        {...hold}
        className="flex h-16 shrink-0 items-center justify-end px-4 rtl:justify-start"
      >
        {recording && onStop ? (
          <button
            type="button"
            onClick={onStop}
            disabled={!controlsVisible}
            tabIndex={controlsVisible ? 0 : -1}
            aria-hidden={!controlsVisible}
            className={`live-transcript-stop ${
              controlsVisible
                ? "translate-x-0 opacity-100"
                : "pointer-events-none translate-x-2 rtl:-translate-x-2 opacity-0"
            }`}
            aria-label={t("capture.stopRecording")}
          >
            <Square className="size-3" fill="currentColor" strokeWidth={0} aria-hidden="true" />
            {t("meetingRecorder.stop")}
          </button>
        ) : null}
      </footer>

      <div
        data-panel-size-source
        className={`pointer-events-none absolute inset-x-5 top-0 invisible ${TEXT_PADDING_BLOCK}`}
        aria-hidden="true"
      >
        <p dir="auto" className="whitespace-pre-wrap break-words text-base leading-relaxed">
          {measurementText || t("transcriptionPreview.waitingForInput")}
        </p>
      </div>
    </>
  );
}
