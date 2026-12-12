export type LiveTranscriptPhase = "listening" | "live" | "cleanup" | "final";

/** Existing transcriptionPreview and pill copy names each stage of the capture. */
export const LIVE_TRANSCRIPT_STAGE_LABEL_KEY = {
  listening: "transcriptionPreview.listening",
  transcribing: "pill.stage.transcribing",
  cleaning: "pill.stage.cleaning",
  final: "transcriptionPreview.ready",
} as const;

export type LiveTranscriptStage = keyof typeof LIVE_TRANSCRIPT_STAGE_LABEL_KEY;

/**
 * One stage at a time. The mic is open only while recording; after Stop the
 * words are transcribing until the pipeline reports that cleanup actually
 * started. A preview hold that merely expects cleanup never claims it.
 */
export function liveTranscriptStage({
  phase,
  recording,
  processingStage,
}: {
  phase: LiveTranscriptPhase;
  recording: boolean;
  processingStage?: string | null;
}): LiveTranscriptStage {
  if (recording) return "listening";
  if (phase === "final") return "final";
  return processingStage === "cleaning" ? "cleaning" : "transcribing";
}
