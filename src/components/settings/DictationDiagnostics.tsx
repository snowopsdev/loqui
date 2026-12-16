import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  frameStats,
  TEST_TIMEOUT_MS,
  TIMING_CHANNEL,
  type DictationSample,
} from "../../lib/dictationTiming";
import { wrapCleanupTranscript } from "../../config/prompts";
import { useResolvedRoute } from "../../lib/routes";
import { selectResolvedLLMConfig, useSettingsStore } from "../../stores/settingsStore";
import { Cpu, Mic, Clock, Check } from "../icons";
import { Button } from "../ui/button";
import { SettingsPanel, SettingsPanelRow } from "../ui/SettingsSection";

// A single status snapshot. A server can already have been running for a
// different task, so describe what is loaded, never attribute the take to it.
function RunningEngines() {
  const { t } = useTranslation();
  const [engines, setEngines] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const api = window.electronAPI;
    void Promise.allSettled([
      api.whisperServerStatus(),
      api.parakeetServerStatus(),
      api.llamaServerStatus(),
    ]).then(([whisper, parakeet, llama]) => {
      if (!live) return;
      const active = [];
      if (whisper.status === "fulfilled" && whisper.value?.running && !whisper.value.isRemote) {
        // Apple acceleration is not represented by the CUDA/Vulkan flag.
        const backend =
          whisper.value.gpuBackend?.toUpperCase() ||
          (api.getPlatform() === "darwin" ? null : "CPU");
        active.push(backend ? `Whisper · ${backend}` : "Whisper");
      }
      if (parakeet.status === "fulfilled" && parakeet.value?.running) active.push("Parakeet");
      if (llama.status === "fulfilled" && llama.value?.running) {
        const backend = llama.value.backend;
        active.push(backend ? `llama.cpp · ${backend.toUpperCase()}` : "llama.cpp");
      }
      setEngines(active);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!engines.length) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-(--margin-divider) pt-3 text-xs">
      <p className="text-muted-foreground">{t("voiceTest.engines")}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 font-medium">
        {engines.map((name) => (
          <bdi key={name}>{name}</bdi>
        ))}
      </div>
    </div>
  );
}

function Timings({ sample }: { sample: DictationSample }) {
  const { t, i18n } = useTranslation();
  const milliseconds = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: "millisecond",
    maximumFractionDigits: 1,
  });
  const { frames } = sample;
  const stats = frameStats(frames);
  const rows = [
    [Mic, t("voiceTest.active"), milliseconds.format(sample.micMs)],
    [
      Clock,
      t("voiceTest.first"),
      sample.previewMs === null ? "—" : milliseconds.format(sample.previewMs),
    ],
    [Check, t("voiceTest.result"), milliseconds.format(sample.finalMs)],
    [
      Cpu,
      t("setupFlow.cleanup.label"),
      t(
        sample.cleanup === "failed"
          ? "home.history.chips.failed"
          : sample.cleanup === "finished"
            ? "common.done"
            : "voiceTest.skipped"
      ),
    ],
  ] as const;

  return (
    <>
      <SettingsPanelRow>
        <dl className="space-y-3 text-xs tabular-nums">
          {rows.map(([Icon, label, value]) => (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="flex items-center gap-2">
                <Icon className="size-4 text-(--margin-accent)" aria-hidden />
                {label}
              </dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
        <RunningEngines />
      </SettingsPanelRow>
      {stats && (
        <SettingsPanelRow>
          <details className="text-xs tabular-nums">
            <summary className="cursor-pointer rounded font-medium text-(--margin-accent) focus-visible:outline-ring">
              {t("voiceTest.frames")} · p95 {milliseconds.format(stats.p95)}
            </summary>
            <p className="mt-2 text-muted-foreground">{t("voiceTest.renderer")}</p>
            <svg
              aria-hidden="true"
              viewBox="0 0 400 60"
              preserveAspectRatio="none"
              className="my-3 h-16 w-full text-(--margin-accent)"
            >
              <polyline
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                vectorEffect="non-scaling-stroke"
                points={frames
                  .map(
                    (v, i) =>
                      `${((400 * i) / Math.max(1, frames.length - 1)).toFixed(1)},${(58 - (56 * v) / Math.max(1, stats.max)).toFixed(1)}`
                  )
                  .join(" ")}
              />
            </svg>
            <dl className="flex flex-wrap justify-between gap-2">
              {[
                [t("voiceTest.median"), stats.median],
                ["p95", stats.p95],
                [t("voiceTest.longest"), stats.max],
              ].map(([name, ms]) => (
                <div key={name}>
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="mt-1 font-medium">{milliseconds.format(Number(ms))}</dd>
                </div>
              ))}
            </dl>
          </details>
        </SettingsPanelRow>
      )}
    </>
  );
}

function LocalModelTest({
  model,
  label,
  disabled,
}: {
  model: string;
  label: string;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState<number | "testing" | "failed" | null>(null);
  const run = async () => {
    setResult("testing");
    const start = performance.now();
    try {
      const response = await window.electronAPI.processLocalReasoning(
        wrapCleanupTranscript("good morning we can meet on friday"),
        model,
        null,
        {
          inferenceScope: "dictationCleanup",
          language: "en",
          systemPrompt: "Return only the sentence with corrected punctuation and capitalization.",
          temperature: 0,
          maxTokens: 64,
          disableThinking: true,
        }
      );
      setResult(
        response.success && response.text?.trim() ? Math.round(performance.now() - start) : "failed"
      );
    } catch {
      setResult("failed");
    }
  };
  return (
    <SettingsPanelRow>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-36 flex-1">
          <div className="flex items-center gap-2 font-medium">
            <Cpu className="size-4 shrink-0 text-(--margin-accent)" aria-hidden />
            <bdi className="break-all">{label}</bdi>
          </div>
          <p className="mt-1 text-muted-foreground">{t("voiceTest.direct")}</p>
        </div>
        <span role="status" className="font-medium tabular-nums">
          {typeof result === "number"
            ? new Intl.NumberFormat(i18n.language, { style: "unit", unit: "millisecond" }).format(
                result
              )
            : result === "failed"
              ? t("home.history.chips.failed")
              : ""}
        </span>
        <Button
          className="scroll-mt-20 text-foreground"
          variant="outline-flat"
          size="sm"
          onClick={run}
          disabled={disabled || result === "testing"}
        >
          {t(result === "testing" ? "settingsPage.selfHosted.testing" : "voiceTest.model")}
        </Button>
      </div>
    </SettingsPanelRow>
  );
}

export default function DictationDiagnostics() {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  const [sample, setSample] = useState<DictationSample | null | undefined>();
  const route = useResolvedRoute("dictationCleanup");
  const model = useSettingsStore((s) => {
    const config = selectResolvedLLMConfig(s, "dictationCleanup");
    return s.useCleanupModel && config.mode === "local" ? config.model : "";
  });
  useEffect(() => {
    if (!waiting) return;
    const channel = new BroadcastChannel(TIMING_CHANNEL);
    const request = crypto.randomUUID();
    const finish = (result: DictationSample | null) => {
      setSample(result);
      setWaiting(false);
    };
    channel.onmessage = ({ data }) => {
      if (data?.request === request) finish(data.sample);
    };
    channel.postMessage({ measure: request });
    const timer = window.setTimeout(() => finish(null), TEST_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timer);
      channel.postMessage({ cancel: request });
      channel.close();
    };
  }, [waiting]);

  return (
    <SettingsPanel>
      <SettingsPanelRow settingId="dictationTiming">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-44 flex-1 text-xs">
            <h3 className="text-sm font-semibold">{t("voiceTest.title")}</h3>
            <p role="status" className="mt-1 leading-relaxed text-muted-foreground">
              {t(
                waiting
                  ? "voiceTest.wait"
                  : sample === null
                    ? "voiceTest.empty"
                    : sample
                      ? "voiceTest.measured"
                      : "voiceTest.help"
              )}
            </p>
          </div>
          <Button
            className="scroll-mt-20 before:hidden"
            size="sm"
            variant={waiting ? "outline-flat" : "default"}
            disabled={typeof globalThis.BroadcastChannel !== "function"}
            onClick={() => {
              setSample(undefined);
              setWaiting(!waiting);
            }}
          >
            {t(waiting ? "common.cancel" : "voiceTest.measure")}
          </Button>
        </div>
      </SettingsPanelRow>
      {sample && <Timings sample={sample} />}
      {model && route.locality === "device" && !route.host && route.state.status === "ready" && (
        <LocalModelTest key={model} model={model} label={route.model || model} disabled={waiting} />
      )}
    </SettingsPanel>
  );
}
