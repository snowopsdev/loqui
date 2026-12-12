// One opt-in sample in the voice renderer. The settings window only receives
// durations and a cleanup outcome. No audio, transcript, model or session IDs.
export const TIMING_CHANNEL = "loqui-dictation-timing";
export const TEST_TIMEOUT_MS = 120_000;
const MAX_FRAMES = 1800;

export interface DictationSample {
  micMs: number;
  previewMs: number | null;
  finalMs: number;
  cleanup: "failed" | "finished" | "off";
  frames: number[];
}

export function frameStats(frames: number[]) {
  if (!frames.length) return null;
  const sorted = [...frames].sort((a, b) => a - b);
  return {
    median:
      (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted[sorted.length - 1],
  };
}

type Stage = "start" | "recording" | "words" | "stop" | "cleaning" | "done" | "fallback" | "abort";

function createSample(finish: (sample: DictationSample | null) => void) {
  let start: number | undefined,
    mic: number | undefined,
    words: number | undefined,
    stop: number | undefined;
  let cleaning = false;
  let raf = 0;
  const frames: number[] = [];
  let previous: number | undefined;
  const frame = () => {
    const now = performance.now();
    if (previous !== undefined) frames.push(Math.round((now - previous) * 10) / 10);
    previous = now;
    if (frames.length < MAX_FRAMES) raf = requestAnimationFrame(frame);
  };
  const dispose = () => cancelAnimationFrame(raf);
  const mark = (stage: Stage) => {
    const now = performance.now();
    if (stage === "start") {
      if (start !== undefined) return finish(null);
      start = now;
      return;
    }
    if (start === undefined) return;
    if (stage === "abort") return finish(null);
    if (stage === "recording" && mic === undefined && stop === undefined) {
      mic = now;
      raf = requestAnimationFrame(frame);
    }
    if (stage === "words" && mic !== undefined && stop === undefined) words ??= now;
    if (stage === "stop") {
      stop ??= now;
      dispose();
    }
    if (stage === "cleaning") cleaning = true;
    if (stage === "done" || stage === "fallback") {
      if (mic === undefined || stop === undefined) return finish(null);
      finish({
        micMs: mic - start,
        previewMs: words === undefined ? null : words - start,
        finalMs: now - stop,
        cleanup: stage === "fallback" ? "failed" : cleaning ? "finished" : "off",
        frames,
      });
    }
  };
  return { mark, dispose };
}

let current: ReturnType<typeof createSample> | undefined;
export function markDictation(stage: Stage) {
  current?.mark(stage);
}

export function listenForTimingTest() {
  if (typeof window === "undefined" || typeof window.BroadcastChannel !== "function") return;
  const channel = new window.BroadcastChannel(TIMING_CHANNEL);
  let timer: number, request: string;
  const stop = () => {
    window.clearTimeout(timer);
    current?.dispose();
    current = undefined;
  };
  channel.onmessage = ({ data }) => {
    if (data?.cancel === request && current) stop();
    if (typeof data?.measure !== "string") return;
    stop();
    request = data.measure;
    current = createSample((sample) => {
      stop();
      channel.postMessage({ request, sample });
    });
    timer = window.setTimeout(stop, TEST_TIMEOUT_MS);
  };
  return () => {
    stop();
    channel.close();
  };
}
