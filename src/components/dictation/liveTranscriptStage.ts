export type LiveTranscriptPhase = "listening" | "live" | "cleanup" | "final";

/** Existing transcriptionPreview copy names each stage of the capture. */
export const LIVE_TRANSCRIPT_STAGE_LABEL_KEY = {
  listening: "transcriptionPreview.listening",
  cleanup: "transcriptionPreview.polishing",
  final: "transcriptionPreview.ready",
} as const;

export type LiveTranscriptStage = keyof typeof LIVE_TRANSCRIPT_STAGE_LABEL_KEY;

/** What the capture is doing now: still hearing, being finished, or done. */
export function liveTranscriptStage(
  phase: LiveTranscriptPhase,
  processing: boolean
): LiveTranscriptStage {
  if (phase === "final") return "final";
  return phase === "cleanup" || processing ? "cleanup" : "listening";
}
