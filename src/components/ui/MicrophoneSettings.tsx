import React, { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SettingsRow } from "./SettingsSection";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { Button } from "./button";
import { RefreshCw, Mic } from "../icons";
import { isBuiltInMicrophone } from "../../utils/audioDeviceUtils";
import { useMicLevelPreview } from "../onboarding/useMicLevelPreview";
import { LevelBars } from "./LevelBars";
import {
  resolveSystemDefaultMicDevice,
  resolveMicrophoneSelection,
} from "../../helpers/microphoneSelection";
import { resolveMicDeviceSelection } from "../../helpers/micDeviceSelection";
import { MIC_WARM_HOLD_CHOICES } from "../../stores/settingsStore";

interface AudioDevice {
  kind: "audioinput";
  deviceId: string;
  label: string;
  isBuiltIn: boolean;
}

interface MicrophoneSettingsProps {
  microphoneSelectionMode: "system" | "built-in" | "specific";
  selectedMicDeviceId: string;
  selectedMicDeviceLabel: string;
  micWarmHoldSeconds: number;
  onSelectionModeChange: (mode: "system" | "built-in" | "specific") => void;
  onDeviceSelect: (deviceId: string, label: string) => void;
  onMicWarmHoldSecondsChange: (seconds: number) => void;
}

function MicrophoneCheck({ deviceId }: { deviceId: string }) {
  const { t } = useTranslation();
  const [active, setActive] = useState(false);
  const preview = useMicLevelPreview(active, deviceId);
  const [outcome, setOutcome] = useState("");
  const { status, heardVoice, silent } = preview;

  useEffect(() => {
    if (!active) return;
    if (status === "failed") {
      setOutcome("setupFlow.instrument.micError");
      setActive(false);
      return;
    }
    const stop = () => setActive(false);
    const timeout = window.setTimeout(stop, 10000);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [active, status]);
  useEffect(() => {
    if (status === "live")
      setOutcome(heardVoice ? "setupFlow.instrument.heard" : "setupFlow.instrument.nothingHeard");
  }, [heardVoice, status]);

  const message = active
    ? status === "starting"
      ? "setupFlow.hello.starting"
      : heardVoice
        ? "setupFlow.instrument.goodLevel"
        : silent
          ? "setupFlow.instrument.nothingHeard"
          : "setupFlow.instrument.waiting"
    : outcome;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-(--margin-source) px-3 py-2">
      <div className="min-w-36 flex-1 text-xs">
        <div className="flex items-center gap-2 font-medium" role="status">
          {status === "live" && <LevelBars readLevel={preview.readLevel} height={18} />}
          {message ? t(message) : t("voiceTest.mic")}
        </div>
        <p className="mt-0.5 text-muted-foreground">
          {preview.deviceLabel || t("voiceTest.micHelp")}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="rounded-full"
        onClick={() => {
          if (!active) setOutcome("");
          setActive(!active);
        }}
      >
        {t(active ? "setupFlow.try.stop" : "settingsPage.permissions.test")}
      </Button>
    </div>
  );
}

export const MicrophoneSettings: React.FC<MicrophoneSettingsProps> = ({
  microphoneSelectionMode,
  selectedMicDeviceId,
  selectedMicDeviceLabel,
  micWarmHoldSeconds,
  onSelectionModeChange,
  onDeviceSelect,
  onMicWarmHoldSecondsChange,
}) => {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [systemDefaultLabel, setSystemDefaultLabel] = useState("");
  const [systemDefaultId, setSystemDefaultId] = useState("");

  const loadDevices = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      if ((import.meta.env.DEV && window.loquiBrowserPreview) || !navigator.mediaDevices) {
        setError(t("microphoneSettings.errors.unableToAccess"));
        return;
      }
      // Acquiring the mic just to read labels interrupts other audio (pauses
      // music on macOS), so only do it when labels are missing (no permission yet).
      let allDevices = await navigator.mediaDevices.enumerateDevices();
      const hasLabels = allDevices.some((d) => d.kind === "audioinput" && d.label);
      if (!hasLabels) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        allDevices = await navigator.mediaDevices.enumerateDevices();
      }

      const audioInputs = allDevices
        .filter((d) => d.kind === "audioinput")
        .map((d) => ({
          kind: "audioinput" as const,
          deviceId: d.deviceId,
          label: d.label || `Microphone ${d.deviceId.slice(0, 8)}`,
          isBuiltIn: isBuiltInMicrophone(d.label),
        }));

      setDevices(audioInputs);
      const resolvedSelection = resolveMicDeviceSelection(
        audioInputs,
        selectedMicDeviceId,
        selectedMicDeviceLabel
      );
      if (
        resolvedSelection.device &&
        (resolvedSelection.status === "remapped" || !selectedMicDeviceLabel)
      ) {
        onDeviceSelect(resolvedSelection.device.deviceId, resolvedSelection.device.label);
      }
      const nativeDefault = await window.electronAPI?.getSystemDefaultMicrophone?.();
      const resolvedDefault = resolveSystemDefaultMicDevice(audioInputs, nativeDefault);
      setSystemDefaultId(resolvedDefault.device?.deviceId || "");
      setSystemDefaultLabel(nativeDefault?.name || resolvedDefault.device?.label || "");
    } catch {
      setError(t("microphoneSettings.errors.unableToAccess"));
    } finally {
      setIsLoading(false);
    }
  }, [onDeviceSelect, selectedMicDeviceId, selectedMicDeviceLabel, t]);

  useEffect(() => {
    loadDevices();

    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices || (import.meta.env.DEV && window.loquiBrowserPreview)) return;
    const handleDeviceChange = () => loadDevices();
    mediaDevices.addEventListener("devicechange", handleDeviceChange);

    return () => {
      mediaDevices.removeEventListener("devicechange", handleDeviceChange);
    };
  }, [loadDevices]);

  const builtInDevice = devices.find((d) => d.isBuiltIn);
  const selectedDevice = devices.find((d) => d.deviceId === selectedMicDeviceId);
  const testDeviceId =
    microphoneSelectionMode === "system"
      ? systemDefaultId
      : resolveMicrophoneSelection(devices, {
          microphoneSelectionMode,
          selectedMicDeviceId,
          selectedMicDeviceLabel,
        }).device?.deviceId;
  const selectorValue =
    microphoneSelectionMode === "system"
      ? "__system__"
      : microphoneSelectionMode === "built-in"
        ? "__built-in__"
        : selectedMicDeviceId || "__specific__";

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-foreground">
            {t("microphoneSettings.inputDevice")}
          </label>
          <Button
            variant="ghost"
            size="icon"
            onClick={loadDevices}
            disabled={isLoading}
            className="size-7"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
          </Button>
        </div>

        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : (
          <Select
            value={selectorValue}
            onValueChange={(value) => {
              if (value === "__system__") {
                onSelectionModeChange("system");
                return;
              }
              if (value === "__built-in__") {
                onSelectionModeChange("built-in");
                return;
              }
              const device = devices.find((candidate) => candidate.deviceId === value);
              if (!device) return;
              onDeviceSelect(value, device.label);
              onSelectionModeChange("specific");
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder={t("microphoneSettings.selectPlaceholder")}>
                {microphoneSelectionMode === "system"
                  ? `${t("microphoneSettings.systemDefault")}${systemDefaultLabel ? ` — ${systemDefaultLabel}` : ""}`
                  : microphoneSelectionMode === "built-in"
                    ? t("microphoneSettings.preferBuiltIn.label")
                    : selectedDevice?.label || t("microphoneSettings.unknownDevice")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__system__">{t("microphoneSettings.systemDefault")}</SelectItem>
              <SelectItem value="__built-in__">
                {t("microphoneSettings.preferBuiltIn.label")}
              </SelectItem>
              {devices
                .filter((device) => device.deviceId !== "default")
                .map((device) => (
                  <SelectItem key={device.deviceId} value={device.deviceId}>
                    {device.label}
                    {device.isBuiltIn && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {t("microphoneSettings.builtIn")}
                      </span>
                    )}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        )}

        <p className="text-xs text-muted-foreground">{t("microphoneSettings.helpText")}</p>
      </div>

      {microphoneSelectionMode === "built-in" && builtInDevice && (
        <div className="p-3 bg-success/10 dark:bg-success/20 border border-success/30 rounded-lg">
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4 text-success dark:text-success" />
            <span className="text-sm text-success dark:text-success">
              {t("microphoneSettings.using", { device: builtInDevice.label })}
            </span>
          </div>
        </div>
      )}

      {microphoneSelectionMode === "built-in" && !builtInDevice && devices.length > 0 && (
        <div className="p-3 bg-warning/10 dark:bg-warning/20 border border-warning/30 rounded-lg">
          <p className="text-sm text-warning dark:text-warning">
            {t("microphoneSettings.noBuiltInDetected")}
          </p>
        </div>
      )}

      {!isLoading && !error && testDeviceId && (
        <MicrophoneCheck key={testDeviceId} deviceId={testDeviceId} />
      )}
      <SettingsRow
        label={t("microphoneSettings.warmHold.label")}
        description={t("microphoneSettings.warmHold.description")}
      >
        <Select
          value={String(micWarmHoldSeconds)}
          onValueChange={(value) => onMicWarmHoldSecondsChange(Number(value))}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {/* Derived from the store's whitelist so a new option can't silently
                snap to 0 in the setter; its label key is the value itself. */}
            {MIC_WARM_HOLD_CHOICES.map((seconds) => (
              <SelectItem key={seconds} value={String(seconds)}>
                {t(`microphoneSettings.warmHold.options.${seconds}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
      {micWarmHoldSeconds > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("microphoneSettings.warmHold.privacyNote")}
        </p>
      )}
    </div>
  );
};

export default MicrophoneSettings;
