import { forwardRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { AlertTriangle, ChevronUp } from "../icons";
import { cn } from "../lib/utils";
import { PillWaveform } from "./PillWaveform";
import { VoiceIdentityIcon } from "./VoiceIdentityIcon";
import { RESTING_WAVE_SILHOUETTE, WAVEFORM_BAR_COUNT } from "./waveformMath";
import {
  VOICE_PILL_FOOTPRINT,
  VOICE_PILL_GROW_TRANSITION,
} from "../../helpers/voicePillPresentation";

export type VoicePillState =
  | "idle"
  | "hover"
  | "recording"
  | "processing"
  | "thinking"
  | "unavailable"
  | "transcribing"
  | "cleaning"
  | "pasted"
  | "failed"
  | "cancelled"
  | "meeting"
  | "sealedPaused";

interface VoicePillProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  variant: "floating" | "panel";
  state: VoicePillState;
  getAudioLevel: () => number | null;
  expanded?: boolean;
  collapseToLogo?: boolean;
  waveformVisible?: boolean;
  waveformOnlyWhileRecording?: boolean;
  integratedWithPanel?: boolean;
  /** The cancel button's liquid skin owns the fused surface; go headless. */
  liquidFused?: boolean;
  agentMode?: boolean;
  showExpandChevron?: boolean;
  isDragging?: boolean;
  horizontalDirection?: "left" | "right";
  /** Visible text for the states that need an answer: Undo, paused, meeting. */
  label?: ReactNode;
  meetingInterrupted?: boolean;
  /** Undo window underline for the cancelled state (D3). */
  countdown?: { durationMs: number; paused: boolean; generation?: number } | null;
}

const COMPACT_CONTENT_GAP_PX = 6;
const IDENTITY_PX = 22;
const LABELLED = new Set<VoicePillState>(["cancelled", "sealedPaused", "meeting"]);
// Every working stage is the same circle under the same comet; the stage name
// stays in the accessible label.
const WORKING = new Set<VoicePillState>(["thinking", "transcribing", "cleaning"]);
// Sized from WAVEFORM_BAR_COUNT so a bar-count change can never silently
// desync the resting silhouette from the live waveform's footprint.
const RESTING_WAVE_HEIGHTS = Array.from(
  { length: WAVEFORM_BAR_COUNT },
  (_, index) => RESTING_WAVE_SILHOUETTE[index % RESTING_WAVE_SILHOUETTE.length]
);

// Mirrored by .liquid-cancel-skin[data-pill-state] in dictation-panel.css,
// which redraws this chrome while the cancel skin owns the fused surface —
// change together.
const STATE_APPEARANCE: Record<VoicePillState, string> = {
  idle: "border-border-hover bg-surface-1 text-muted-foreground dark:border-border/50",
  hover: "border-border-hover bg-surface-3 text-foreground",
  recording: "border-border-hover bg-surface-1 text-foreground",
  processing: "border-border/60 bg-surface-1 text-foreground/70",
  thinking: "border-border/60 bg-surface-1 text-foreground",
  unavailable: "border-border/60 bg-surface-1 text-muted-foreground",
  transcribing: "border-border/60 bg-surface-1 text-foreground",
  cleaning: "border-border/60 bg-surface-1 text-foreground",
  pasted: "border-border-hover bg-surface-1 text-foreground dark:border-border/50",
  failed: "bg-surface-1 text-foreground",
  cancelled: "border-border-hover bg-surface-1 text-foreground",
  meeting: "border-border-hover bg-surface-1 text-foreground",
  sealedPaused: "border-border-hover bg-surface-1 text-foreground",
};

/** One persistent control that morphs between the pill's legible states. */
export const VoicePill = forwardRef<HTMLDivElement, VoicePillProps>(function VoicePill(
  {
    variant,
    state,
    getAudioLevel,
    expanded = false,
    collapseToLogo = false,
    waveformVisible = true,
    waveformOnlyWhileRecording = false,
    integratedWithPanel = false,
    liquidFused = false,
    agentMode = false,
    showExpandChevron = false,
    isDragging = false,
    horizontalDirection = "right",
    label,
    meetingInterrupted = false,
    countdown = null,
    className,
    style,
    ...props
  },
  ref
) {
  const isRecording = state === "recording";
  const isWorking = WORKING.has(state);
  const isUnavailable = state === "unavailable";
  const hasLabel = LABELLED.has(state) && label != null;
  // One comet serves both identities; only the palette differs. An open Live
  // Transcript panel shows its own progress rail instead.
  const showSignalGlow = isWorking && !integratedWithPanel;
  const isPanel = variant === "panel";
  const collapseToIdentity =
    collapseToLogo || isWorking || state === "failed" || state === "pasted";
  const showCompactPill =
    !collapseToIdentity &&
    (isRecording || hasLabel || expanded || (isPanel && !waveformOnlyWhileRecording));
  const showWaveformSlot = showCompactPill && !hasLabel;
  const showDivider = showWaveformSlot && waveformVisible && !isRecording && !isUnavailable;
  // The hidden divider's margins carry the compact pill's 6px icon-to-waveform
  // gap; a visible divider keeps 4px flanking its 1px rule.
  const dividerMargin = showWaveformSlot ? (showDivider ? 4 : COMPACT_CONTENT_GAP_PX / 2) : 0;
  const footprint =
    state === "meeting"
      ? VOICE_PILL_FOOTPRINT[meetingInterrupted ? "meetingInterrupted" : "meeting"]
      : hasLabel
        ? VOICE_PILL_FOOTPRINT[state as "cancelled" | "sealedPaused"]
        : showCompactPill
          ? VOICE_PILL_FOOTPRINT.recording
          : VOICE_PILL_FOOTPRINT.idle;
  const floatingHover = !isPanel && state === "hover";

  const pill = (
    <div
      ref={ref}
      className={cn(
        "voice-pill-control relative flex items-center justify-center overflow-hidden rounded-full border",
        showCompactPill && state !== "meeting" && "pe-1.5",
        hasLabel && state !== "meeting" && "px-3",
        "voice-pill-shadow",
        STATE_APPEARANCE[state],
        className
      )}
      style={{
        width: footprint.width,
        height: footprint.height,
        cursor:
          state === "processing" || isWorking ? "not-allowed" : isDragging ? "grabbing" : "pointer",
        boxShadow:
          floatingHover && !liquidFused
            ? "var(--shadow-card-hover-subtle, 0 2px 8px -2px rgb(0 0 0 / 0.1))"
            : undefined,
        transition: `width ${VOICE_PILL_GROW_TRANSITION}, height ${VOICE_PILL_GROW_TRANSITION}, padding-left ${VOICE_PILL_GROW_TRANSITION}, padding-right ${VOICE_PILL_GROW_TRANSITION}, background-color var(--motion-fast) var(--motion-ease-std), border-color var(--motion-fast) var(--motion-ease-std), box-shadow var(--motion-fast) var(--motion-ease-std)`,
        ...style,
      }}
      data-pill-state={state}
      data-horizontal-direction={horizontalDirection}
      data-integrated-with-panel={integratedWithPanel || undefined}
      data-liquid-fused={liquidFused || undefined}
      data-agent-mode={agentMode || undefined}
      data-expand-chevron={showExpandChevron || undefined}
      {...props}
    >
      {/* Transitions live in dictation-panel.css on the motion tokens (R2-M1). */}
      <div
        className="voice-pill-sheen pointer-events-none absolute inset-0 bg-gradient-to-br from-foreground/10 to-transparent"
        style={{ opacity: state === "hover" ? 0.72 : 0 }}
      />

      {state !== "meeting" ? (
        <span
          className="voice-pill-identity-slot relative inline-block shrink-0"
          style={{ width: IDENTITY_PX, height: IDENTITY_PX }}
          aria-hidden="true"
        >
          <span
            className={cn(
              "voice-pill-identity-logo absolute inset-0",
              showExpandChevron ? "translate-y-1 scale-75 opacity-0" : "scale-100 opacity-100"
            )}
          >
            <VoiceIdentityIcon
              size={IDENTITY_PX}
              agentMode={agentMode}
              className={cn(
                (state === "idle" || state === "pasted") && "text-foreground",
                (isUnavailable || state === "processing") && "animate-pulse"
              )}
            />
          </span>
          <ChevronUp
            className={cn(
              "voice-pill-expand-chevron absolute inset-0 m-auto size-5",
              showExpandChevron ? "scale-100 opacity-100" : "translate-y-1 scale-75 opacity-0"
            )}
            strokeWidth={2}
          />
        </span>
      ) : null}

      {hasLabel ? (
        state === "meeting" ? (
          label
        ) : (
          <span className="pill-stage-label ms-1.5">{label}</span>
        )
      ) : (
        <>
          <div
            className="shrink-0 overflow-hidden bg-border/60"
            style={{
              height: showWaveformSlot ? 16 : 20,
              width: showDivider ? 1 : 0,
              marginLeft: dividerMargin,
              marginRight: dividerMargin,
              opacity: showDivider ? 1 : 0,
              transition: `width ${VOICE_PILL_GROW_TRANSITION}, margin ${VOICE_PILL_GROW_TRANSITION}, opacity var(--motion-fast) var(--motion-ease-std)`,
            }}
          />
          <div
            className="voice-pill-waveform relative grid shrink-0 place-items-center overflow-hidden text-foreground"
            style={{
              width: showWaveformSlot ? 52 : 0,
              height: showWaveformSlot ? 24 : 32,
              transition: `width ${VOICE_PILL_GROW_TRANSITION}, height ${VOICE_PILL_GROW_TRANSITION}`,
            }}
          >
            {isUnavailable ? (
              showWaveformSlot && <AlertTriangle size={16} aria-hidden="true" />
            ) : (
              <>
                <div
                  className="voice-pill-levels absolute inset-0 flex items-center justify-center gap-0.75"
                  style={{ opacity: showDivider ? 1 : 0 }}
                  aria-hidden="true"
                >
                  {RESTING_WAVE_HEIGHTS.map((height, index) => (
                    <span
                      key={index}
                      className="w-0.5 rounded-full bg-current"
                      style={{ height }}
                    />
                  ))}
                </div>
                {/* Its sampling loop runs only while listening (DESIGN.md "Motion"). */}
                <PillWaveform
                  getLevel={getAudioLevel}
                  active={isRecording}
                  className={cn(
                    "voice-pill-levels absolute inset-0",
                    showWaveformSlot && waveformVisible && isRecording ? "opacity-100" : "opacity-0"
                  )}
                />
              </>
            )}
          </div>
        </>
      )}

      {countdown ? (
        <span
          key={countdown.generation}
          className="pill-countdown"
          style={
            {
              animationDuration: `${countdown.durationMs}ms`,
              "--undo-ms": `${countdown.durationMs}ms`,
            } as CSSProperties
          }
          data-paused={countdown.paused ? "true" : undefined}
          aria-hidden="true"
        />
      ) : null}

      {isUnavailable && (
        <div className="pointer-events-none absolute inset-0 rounded-full border-2 border-foreground/30 animate-pulse" />
      )}
    </div>
  );

  return (
    <span className="voice-pill-glow-anchor">
      <span
        aria-hidden="true"
        className="processing-signal-glow"
        data-active={showSignalGlow ? "true" : undefined}
        data-agent={agentMode || undefined}
      >
        <span className="processing-signal-ring" />
      </span>
      {pill}
    </span>
  );
});
