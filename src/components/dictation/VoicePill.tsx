import { forwardRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronUp, Square } from "../icons";
import { cn } from "../lib/utils";
import { LevelBars } from "../ui/LevelBars";
import { LOGO_BAR_SHAPE } from "../ui/levelBarsMath";
import { LocalityRing } from "../ui/LocalityRing";
import { AgentOrbit } from "./AgentOrbit";
import { VoiceIdentityIcon } from "./VoiceIdentityIcon";
import { VOICE_INK } from "./voiceInk";
import type { PillLocality } from "./pillLocality";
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
  agentPhase?: "answering";
  showExpandChevron?: boolean;
  isDragging?: boolean;
  horizontalDirection?: "left" | "right";
  /** Stage text for labelled states (transcribing, cleaning, pasted, cancelled). */
  label?: ReactNode;
  meetingInterrupted?: boolean;
  /** Where dictation goes; drawn as the ring around the identity (D4). */
  locality?: PillLocality | null;
  /** Undo window underline for the cancelled state (D3). */
  countdown?: { durationMs: number; paused: boolean; generation?: number } | null;
  /** Floating recording only: elapsed time beside the meter. */
  clock?: ReactNode;
  /** Floating recording only: an explicit Stop target inside the pill. */
  onStop?: () => void;
  stopLabel?: string;
}

const stopPropagation = (event: { stopPropagation: () => void }) => event.stopPropagation();

const COMPACT_CONTENT_GAP_PX = 6;
const IDENTITY_RING_PX = 30;
const LABELLED = new Set<VoicePillState>([
  "transcribing",
  "cleaning",
  "pasted",
  "cancelled",
  "sealedPaused",
  "meeting",
]);
const GLOWING = new Set<VoicePillState>(["thinking", "transcribing", "cleaning"]);
const REST_HEIGHTS = LOGO_BAR_SHAPE.map((scale) => Math.round(scale * 20));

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
  pasted: "bg-surface-1 text-foreground",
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
    agentPhase,
    showExpandChevron = false,
    isDragging = false,
    horizontalDirection = "right",
    label,
    meetingInterrupted = false,
    locality = null,
    countdown = null,
    clock,
    onStop,
    stopLabel,
    className,
    style,
    ...props
  },
  ref
) {
  const isRecording = state === "recording";
  const isThinking = state === "thinking";
  const isUnavailable = state === "unavailable";
  const hasLabel = LABELLED.has(state) && label != null;
  const agentListening = agentMode && isRecording;
  const agentAnswering =
    agentMode &&
    agentPhase === "answering" &&
    (isThinking || state === "idle" || state === "hover");
  const showSignalGlow = GLOWING.has(state) && !agentMode && !integratedWithPanel;
  const isPanel = variant === "panel";
  const collapseToIdentity =
    collapseToLogo || isThinking || state === "failed" || agentListening || agentAnswering;
  const showCompactPill =
    !collapseToIdentity &&
    (isRecording || hasLabel || expanded || (isPanel && !waveformOnlyWhileRecording));
  const showWaveformSlot = showCompactPill && !hasLabel;
  const timed =
    Boolean(onStop) && (isRecording || isUnavailable) && !isPanel && !agentMode && showCompactPill;
  const footprint =
    state === "meeting"
      ? VOICE_PILL_FOOTPRINT[meetingInterrupted ? "meetingInterrupted" : "meeting"]
      : hasLabel
        ? VOICE_PILL_FOOTPRINT[
            state as "transcribing" | "cleaning" | "pasted" | "cancelled" | "sealedPaused"
          ]
        : timed
          ? VOICE_PILL_FOOTPRINT.recordingTimed
          : showCompactPill
            ? VOICE_PILL_FOOTPRINT.recording
            : VOICE_PILL_FOOTPRINT.idle;
  const floatingHover = !isPanel && state === "hover";
  // LevelBars holds readLevel in a ref and treats non-finite or sub-floor
  // input as silence (Plan 01 172f9df), so an inline adapter is enough.
  const readLevel = () => getAudioLevel() ?? 0;
  const identitySize = locality ? Math.round(IDENTITY_RING_PX * 0.7) : 22;

  const icon =
    state === "pasted" ? (
      <Check
        className="pill-success-check"
        size={identitySize - 4}
        strokeWidth={2.5}
        aria-hidden="true"
      />
    ) : (
      <VoiceIdentityIcon
        size={identitySize}
        agentMode={agentMode}
        className={cn(
          "voice-pill-identity-icon",
          state === "idle" && "text-foreground",
          (isUnavailable || state === "processing") && "animate-pulse"
        )}
      />
    );

  const pill = (
    <div
      ref={ref}
      className={cn(
        "voice-pill-control relative flex items-center justify-center overflow-hidden rounded-full border",
        VOICE_INK,
        showCompactPill && state !== "meeting" && "pe-1.5",
        hasLabel && state !== "meeting" && "ps-1 pe-3",
        "voice-pill-shadow",
        STATE_APPEARANCE[state],
        className
      )}
      style={{
        width: footprint.width,
        height: footprint.height,
        cursor:
          state === "processing" || isThinking || state === "transcribing" || state === "cleaning"
            ? "not-allowed"
            : isDragging
              ? "grabbing"
              : "pointer",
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
          className="voice-pill-identity-slot relative inline-grid shrink-0 place-items-center"
          style={{
            width: locality ? IDENTITY_RING_PX : 22,
            height: locality ? IDENTITY_RING_PX : 22,
          }}
          aria-hidden={locality ? undefined : "true"}
        >
          <span
            className={cn(
              "voice-pill-identity-logo absolute inset-0 grid place-items-center",
              showExpandChevron ? "translate-y-1 scale-75 opacity-0" : "scale-100 opacity-100"
            )}
          >
            {locality ? (
              <LocalityRing
                locality={locality.locality}
                label={locality.label}
                size={IDENTITY_RING_PX}
                className={cn(locality.blocked && "locality-ring--blocked")}
              >
                {icon}
              </LocalityRing>
            ) : (
              icon
            )}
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
        <div
          className="voice-pill-waveform relative grid shrink-0 place-items-center overflow-hidden"
          style={{
            // The timed pill trims the slot to the bars' own 32px.
            width: showWaveformSlot ? (timed ? 36 : 44) : 0,
            height: showWaveformSlot ? 24 : 32,
            marginInlineStart: showWaveformSlot ? COMPACT_CONTENT_GAP_PX : 0,
            transition: `width ${VOICE_PILL_GROW_TRANSITION}, height ${VOICE_PILL_GROW_TRANSITION}`,
          }}
        >
          {isRecording && !agentMode ? (
            // Mounted only while listening, so its sampling interval runs only
            // in the active state (loops are gated, DESIGN.md "Motion").
            <LevelBars
              readLevel={readLevel}
              height={20}
              className={cn(
                "voice-pill-levels",
                showCompactPill && waveformVisible ? "opacity-100" : "opacity-0"
              )}
            />
          ) : isUnavailable && showWaveformSlot ? (
            <AlertTriangle size={16} aria-hidden="true" />
          ) : showWaveformSlot && waveformVisible ? (
            <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
              {REST_HEIGHTS.map((h, i) => (
                <span
                  key={i}
                  data-level-bar-rest=""
                  className="block w-1 rounded-full bg-current opacity-60"
                  style={{ height: h }}
                />
              ))}
            </span>
          ) : null}
        </div>
      )}

      {timed ? (
        <>
          <span className="voice-pill-clock">{clock}</span>
          <button
            type="button"
            className="voice-pill-stop"
            aria-label={stopLabel}
            title={stopLabel}
            // Stop is its own target: never a drag, a menu or a pill toggle.
            onPointerDown={stopPropagation}
            onMouseDown={stopPropagation}
            onMouseUp={stopPropagation}
            onKeyDown={stopPropagation}
            onKeyUp={stopPropagation}
            onContextMenu={stopPropagation}
            onClick={(event) => {
              event.stopPropagation();
              event.preventDefault();
              onStop?.();
            }}
          >
            <Square className="size-2.5" fill="currentColor" strokeWidth={0} aria-hidden="true" />
          </button>
        </>
      ) : null}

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
        data-stage={state === "transcribing" || state === "cleaning" ? state : undefined}
        data-agent={agentMode || undefined}
      >
        <span className="processing-signal-ring" />
      </span>
      {pill}
      {agentMode && (agentListening || isThinking || agentAnswering) ? (
        <AgentOrbit
          phase={agentListening ? "listening" : agentAnswering ? "answering" : "thinking"}
          readLevel={readLevel}
        />
      ) : null}
    </span>
  );
});
