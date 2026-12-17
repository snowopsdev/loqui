// Declares the handwritten face used by onboarding copy (.brand-script).
import "@fontsource-variable/caveat";
import {
  getSetupCleanupRevision,
  subscribeSetupCleanupRevision,
} from "../stores/setupCleanupAdmission";
import { useTranslation } from "react-i18next";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useSettingsStore, reasoningModelBelongsToProvider } from "../stores/settingsStore";
import { INFERENCE_SCOPES } from "../config/inferenceScopes";
import type { SettingsPatch } from "../lib/providerSwitchPlans";
import { useRouteDraftStore } from "../stores/routeDraftStore";
import { useRouteChange } from "./settings/routing/useRouteChange";
import { StagedRouteBar } from "./settings/routing/StagedRouteBar";
import { micPickerModel, selectionFor, type AudioInput } from "../utils/onboardingMic";
import { HelloStep } from "./onboarding/HelloStep";
import { useMicrophoneAccess } from "./onboarding/useMicrophoneAccess";
import { useMicLevelPreview } from "./onboarding/useMicLevelPreview";
import { MeetLoquiTour } from "./onboarding/MeetLoquiTour";
import { TryStage, usePrefersReducedMotion } from "./onboarding/TryStage";
import {
  shouldAnnounceOffStep,
  voiceFailedNotice,
  voiceReadyNotice,
} from "./onboarding/onboardingNotices";
import { useOnboardingNotifier } from "./onboarding/useOnboardingNotifier";
import "../styles/onboarding.css";
import { getDefaultHotkey, parseHotkeyList } from "../utils/hotkeys";
import { getCachedPlatform } from "../utils/platform";
import type { OnboardingPreviewConfig, OnboardingStep } from "../utils/onboardingState";
import {
  onboardingPreviewStorageKey,
  readOnboardingProgress,
  writeOnboardingProgress,
} from "../utils/onboardingState";
import {
  applyCleanupChoice,
  type CleanupChoice,
  type CleanupModelCatalog,
  type CleanupStatus,
} from "../utils/onboardingCleanup";
import modelRegistryData from "../models/modelRegistryData.json";
import { pickDefaultModelId } from "../models/providerDefaultModel";

import {
  markVisited,
  nextStep,
  previousStep,
  type OnboardingCompleteOptions,
} from "../utils/onboardingFlow";
import { OnboardingShell, type OnboardingShellProps } from "./onboarding/OnboardingShell";
import type { InstrumentRailProps } from "./onboarding/InstrumentRail";

import { SETTLE_MS, DRAW_MS, dockMark, type InstrumentMode } from "./onboarding/instrumentMath";
import { keycapLabel } from "../utils/onboardingShortcut";
import { trialContext } from "../utils/onboardingTrialContext";
import { ONBOARDING_SPEECH_MODELS, WHISPER_FALLBACK } from "../utils/onboardingSpeechModels";
import { useTrialSession } from "./onboarding/useTrialSession";
import {
  useDictationHotkey,
  useShortcutDemo,
  bindingMatches,
} from "./onboarding/useDictationHotkey";
import { useHotkeyModeInfo } from "../hooks/useHotkeyModeInfo";
import { ShortcutStep } from "./onboarding/ShortcutStep";
import { useAccessibilityGate } from "./onboarding/useAccessibilityGate";
import { useTicker } from "./onboarding/useTicker";
import { HotkeyTrial } from "./onboarding/HotkeyTrial";
import { SuccessBand } from "./onboarding/SuccessBand";
import {
  baseLanguages,
  detectVoice,
  isOnboardingVoice,
  modelDownloadBytes,
  reconcileVoice,
  shouldApplyDetectedVoice,
  spokenLocalesFor,
  voiceSupportsAll,
} from "../utils/onboardingDetection";
import { byteParts } from "../utils/onboardingDownload";
import { useSystemProfile } from "./onboarding/useSystemProfile";
import { useVoiceDownload } from "./onboarding/useVoiceDownload";
import { VoiceStep } from "./onboarding/VoiceStep";
import { DownloadChip } from "./onboarding/DownloadChip";
import { resolveRoutes, routeSnapshotFromSettings, useResolvedRoute } from "../lib/routes";
import { noteActionState, summarizeReadiness } from "../utils/onboardingReadiness";
import { ReadyStep } from "./onboarding/ReadyStep";
import { providerDisplayLabel } from "../lib/locality";
import { CleanupStep, type CleanupRemoteAttempt } from "./onboarding/CleanupStep";
import { createSetupCleanupOperation } from "./onboarding/cleanupRunner";
import {
  captureSetupCleanupSelection,
  isSetupCleanupSelectionCurrent,
  revokeSetupCleanupSelection,
} from "../services/capturedCleanupOperation";

interface StepView {
  rail: InstrumentRailProps;
  primary?: OnboardingShellProps["primary"];
  onSkip?: () => void;
  finishLaterLabel?: string;
  content: ReactNode;
}

interface Props {
  onComplete: (options?: OnboardingCompleteOptions) => void;
  onExplore?: () => void;
  initialStep?: OnboardingStep;
  previewConfig?: OnboardingPreviewConfig;
}

function isCommittedVoice(
  settings: ReturnType<typeof useSettingsStore.getState>,
  model: string | null
) {
  if (settings.transcriptionMode !== "local") return false;
  return model === WHISPER_FALLBACK
    ? settings.localTranscriptionProvider === "whisper" && settings.whisperModel === model
    : settings.localTranscriptionProvider === "nvidia" && settings.parakeetModel === model;
}

const cleanupModelCatalog: CleanupModelCatalog = {
  owns: reasoningModelBelongsToProvider,
  defaultModel: (provider) =>
    pickDefaultModelId(modelRegistryData.cloudProviders.find((entry) => entry.id === provider)),
};

export default function OnboardingFlow({
  onComplete,
  onExplore,
  initialStep,
  previewConfig,
}: Props) {
  const config = previewConfig;
  const progressStorageKey = config ? onboardingPreviewStorageKey(config) : undefined;
  const storedProgress = useMemo(
    () => readOnboardingProgress(progressStorageKey),
    [progressStorageKey]
  );
  const firstStep = initialStep ?? config?.step ?? storedProgress.step;
  const [step, setStep] = useState<OnboardingStep>(firstStep);
  const [visited, setVisited] = useState<OnboardingStep[]>(() =>
    markVisited(storedProgress.visited, firstStep)
  );
  useEffect(() => {
    writeOnboardingProgress({ step, visited }, progressStorageKey);
  }, [progressStorageKey, step, visited]);
  const { t } = useTranslation();
  const { requestPatch: requestRoutePatch } = useRouteChange();
  useSyncExternalStore(
    subscribeSetupCleanupRevision,
    getSetupCleanupRevision,
    getSetupCleanupRevision
  );
  const [updatesEnabled, setUpdatesEnabled] = useState(true);
  const useCleanupModel = useSettingsStore((s) => s.useCleanupModel);
  const cleanupMode = useSettingsStore((s) => s.cleanupMode);
  const cleanupProvider = useSettingsStore((s) => s.cleanupProvider);
  const autoPasteEnabled = useSettingsStore((s) => s.autoPasteEnabled);
  const dataRetentionEnabled = useSettingsStore((s) => s.dataRetentionEnabled);
  const setDataRetentionEnabled = useSettingsStore((s) => s.setDataRetentionEnabled);
  const platform = (
    config?.platform === "macos"
      ? "darwin"
      : config?.platform === "linux"
        ? "linux"
        : getCachedPlatform()
  ) as "darwin" | "linux" | "win32";
  const device = platform === "darwin" ? "Mac" : "Other";
  // T12: the existing dictation preference is the only microphone selection authority.
  const mic = useMicrophoneAccess();
  const micMode = useSettingsStore((s) => s.microphoneSelectionMode);
  const micId = useSettingsStore((s) => s.selectedMicDeviceId);
  const micLabel = useSettingsStore((s) => s.selectedMicDeviceLabel);
  const [helloInputs, setHelloInputs] = useState<AudioInput[]>([]);
  const micPicker = micPickerModel(helloInputs, micMode, micId, micLabel);
  const helloPreview = useMicLevelPreview(
    step === "welcome" && mic.access === "granted",
    micPicker.previewDeviceId
  );
  // T18 consumes this device-bound evidence. Never transfer an old device's proof.
  const micSelection = JSON.stringify([micMode, micId, micLabel, micPicker.previewDeviceId]);
  const [micHeardSelection, setMicHeard] = useState<string | null>(null);
  const listeningSelection = useRef<string | null>(null);
  useEffect(() => {
    setMicHeard(null);
  }, [micSelection]);
  useEffect(() => setHelloInputs(helloPreview.inputs), [helloPreview.inputs]);
  useEffect(() => {
    if (helloPreview.status !== "live") listeningSelection.current = null;
    else {
      listeningSelection.current ??= micSelection;
      if (helloPreview.heardVoice && listeningSelection.current === micSelection)
        setMicHeard(micSelection);
    }
  }, [helloPreview.status, helloPreview.heardVoice, micSelection]);
  const micHeard = micHeardSelection === micSelection;
  const pickMicrophone = (value: string) => {
    setMicHeard(null);
    const { mode, device: picked } = selectionFor(value, helloInputs);
    const store = useSettingsStore.getState();
    if (picked) store.setSelectedMicDevice(picked.deviceId, picked.label);
    store.setMicrophoneSelectionMode(mode);
  };
  const changeUpdates = (value: boolean) => {
    setUpdatesEnabled(value);
    void window.electronAPI?.updates?.preferences?.({ enabled: value });
  };

  const initialCleanupChoice: CleanupChoice = !useCleanupModel
    ? "none"
    : cleanupMode === "local"
      ? "local"
      : cleanupProvider === "codex"
        ? "codex"
        : cleanupMode === "providers"
          ? "provider"
          : "none";
  const [cleanupChoice, setCleanupChoice] = useState<CleanupChoice>(initialCleanupChoice);
  const [cleanupStatus, setCleanupStatus] = useState<CleanupStatus>(
    useCleanupModel ? "ready" : "skipped"
  );

  useEffect(() => {
    if (!window.electronAPI?.updates?.status) return;
    void window.electronAPI.updates
      .status()
      .then((status) => {
        if (typeof status.enabled === "boolean") setUpdatesEnabled(status.enabled);
      })
      .catch(() => {});
  }, []);

  const goTo = useCallback((next: OnboardingStep) => {
    revokeSetupCleanupSelection();
    cleanupRequestRef.current += 1;
    setCleanupStatus((status) => (status === "checking" ? "pending" : status));
    setStep(next);
    setVisited((current) => markVisited(current, next));
  }, []);
  const finish = useCallback(
    (options?: OnboardingCompleteOptions) => {
      closedRef.current = true;
      cleanupRequestRef.current += 1;
      writeOnboardingProgress({ completed: true, step: "finish" }, progressStorageKey);
      onComplete(options);
    },
    [onComplete, progressStorageKey]
  );
  const finishLater = useCallback(() => {
    closedRef.current = true;
    cleanupRequestRef.current += 1;
    writeOnboardingProgress({ explored: true, step, visited }, progressStorageKey);
    onExplore?.();
    onComplete();
  }, [onComplete, onExplore, progressStorageKey, step, visited]);
  const skip = () => {
    const next = nextStep(step);
    if (next) goTo(next);
    else finish();
  };
  const back = () => {
    const previous = previousStep(step);
    if (previous) goTo(previous);
  };
  const advance = () => {
    skip();
  };

  // Shared motion preference and the requested key; only main can acknowledge registration.
  const reducedMotion = usePrefersReducedMotion();
  const settingsHotkey =
    parseHotkeyList(useSettingsStore((s) => s.dictationKey || s.activeDictationKey))[0] ||
    getDefaultHotkey();
  const hotkeyLabel = keycapLabel(settingsHotkey, platform);
  const activationMode = useSettingsStore((s) => s.activationMode);

  // [T13] Voice: detection, explicit commit, per-model download
  const profile = useSystemProfile();
  const pick = useMemo(() => (profile ? detectVoice(profile) : null), [profile]);
  // undefined = untouched, so the detected pick applies; null = deliberately no compatible voice
  // (a language no on-device voice hears). Only undefined falls back to detection (R2-I04).
  const [chosenModel, setChosenModel] = useState<string | null | undefined>(() => {
    if (
      localStorage.getItem("localTranscriptionProvider") === "whisper" &&
      localStorage.getItem("whisperModel") === WHISPER_FALLBACK
    )
      return WHISPER_FALLBACK;
    const stored = localStorage.getItem("parakeetModel");
    return !shouldApplyDetectedVoice(stored) && isOnboardingVoice(stored) ? stored : undefined;
  });
  const [chosenLanguage, setChosenLanguage] = useState<string | null>(null);
  const spokenLanguages = chosenLanguage
    ? [chosenLanguage]
    : spokenLocalesFor(profile?.locales ?? [], pick?.languages ?? []);
  const selectedModel =
    chosenModel === undefined ||
    (profile?.sherpaSupported === false && chosenModel !== null && chosenModel !== WHISPER_FALLBACK)
      ? (pick?.modelId ?? null)
      : chosenModel;
  const isWhisper = selectedModel === WHISPER_FALLBACK;
  const voiceCompatible =
    selectedModel !== null && voiceSupportsAll(selectedModel, spokenLanguages);
  const voiceDownload = useVoiceDownload(selectedModel);
  const selectedVoiceRef = useRef(selectedModel);
  selectedVoiceRef.current = selectedModel;
  const voiceState = voiceDownload.state;
  const voiceStatus = voiceState.status;
  const voiceBusy =
    voiceStatus === "downloading" || voiceStatus === "installing" || voiceStatus === "cancelling";
  const changeModel = (modelId: string) => {
    if (voiceBusy || !isOnboardingVoice(modelId) || !voiceSupportsAll(modelId, spokenLanguages))
      return;
    useRouteDraftStore.getState().discard();
    setChosenModel(modelId);
  };
  const changeLanguage = (language: string) => {
    if (voiceBusy) return; // locked while a transfer runs (I03)
    useRouteDraftStore.getState().discard();
    setChosenLanguage(language);
    setChosenModel(reconcileVoice(selectedModel, [language], profile?.sherpaSupported).modelId);
  };
  // I02: dictation becomes local, including from self-hosted. Meeting and upload routes stay as they are.
  const commitVoice = async (): Promise<boolean> => {
    if (
      !selectedModel ||
      !voiceCompatible ||
      voiceStatus === "checking" ||
      voiceStatus === "cancelling"
    )
      return false;
    const store = useSettingsStore.getState();
    const result = await requestRoutePatch("dictationStt", {
      transcriptionMode: "local",
      useLocalWhisper: true,
      ...(isWhisper
        ? { localTranscriptionProvider: "whisper" as const, whisperModel: selectedModel }
        : { localTranscriptionProvider: "nvidia" as const, parakeetModel: selectedModel }),
    });
    if (typeof result === "string" || (!result.applied && result.plan.kind !== "noop"))
      return false;
    store.setSpokenLanguages(spokenLanguages);
    store.setPreferredLanguage(
      isWhisper && baseLanguages(spokenLanguages).length > 1 ? "auto" : spokenLanguages[0]
    );
    return true;
  };
  const voicePrimary = async () => {
    if (!(await commitVoice())) return;
    if (voiceStatus === "idle" || voiceStatus === "error" || voiceStatus === "cancelled")
      voiceDownload.start();
    goTo("try");
  };
  // F04: installation is a candidate fact, never authority to admit recording.
  // Plan03's resolved route remains the readiness authority; no new renderer readiness flags.
  const dictationRoute = useResolvedRoute("dictationStt");
  const voiceCommitted = useSettingsStore(
    (s) => voiceCompatible && isCommittedVoice(s, selectedModel)
  );
  const useLocalSpeech = useSettingsStore((s) => s.useLocalWhisper);
  const localVoiceActive =
    useLocalSpeech &&
    dictationRoute.model ===
      (selectedModel ? ONBOARDING_SPEECH_MODELS.find((m) => m.id === selectedModel)?.name : null) &&
    voiceStatus === "ready" &&
    voiceCommitted &&
    dictationRoute.locality === "device" &&
    dictationRoute.host === null &&
    dictationRoute.state.status === "ready";
  // T15: current Plan03 route admits the overlay demo; setup never captures audio.
  const context = useSettingsStore(trialContext);
  const expectedBinding = { hotkey: settingsHotkey, activationMode };
  const trialSession = useTrialSession(
    step === "try" && localVoiceActive,
    context,
    expectedBinding
  );
  const trial = trialSession.state;
  const lastTake = trialSession.lastTake;
  const trialProofCurrent = localVoiceActive && lastTake?.context === context;
  const keycap = useDictationHotkey(
    step === "try" || step === "shortcuts" || step === "finish",
    expectedBinding
  );
  const shortcutProofCurrent =
    trialProofCurrent &&
    lastTake?.usedHotkey === true &&
    bindingMatches(lastTake.binding, expectedBinding) &&
    bindingMatches(keycap.binding, expectedBinding);
  useShortcutDemo(step === "shortcuts");
  const modeInfo = useHotkeyModeInfo("dictation", settingsHotkey);
  // Current main acknowledgement fences both mirrored presses and historical trial proof.
  const shortcutProven =
    bindingMatches(keycap.binding, expectedBinding) &&
    ((keycap.presses > 0 && keycap.lastStyle !== null) || shortcutProofCurrent);
  const accessibility = useAccessibilityGate(
    platform,
    step === "try" || step === "shortcuts" || step === "finish"
  );
  const nowMs = useTicker(trial.phase === "recording" || trial.phase === "cancelled");
  const [docked, setDocked] = useState(false);
  useEffect(() => {
    if (trial.successes < 1 || docked) return;
    if (reducedMotion) {
      setDocked(true);
      return;
    }
    const timer = setTimeout(
      () => dockMark(() => setDocked(true), { reducedMotion, doc: document }),
      SETTLE_MS + DRAW_MS
    );
    return () => clearTimeout(timer);
  }, [docked, reducedMotion, trial.successes]);
  const downloadRail: InstrumentMode | null =
    voiceState.status === "downloading"
      ? {
          kind: "download",
          percent: voiceState.percent,
          downloadedBytes: voiceState.downloadedBytes,
          totalBytes: voiceState.totalBytes,
        }
      : voiceStatus === "error"
        ? { kind: "error", reason: "download" }
        : null;
  const voiceSize = byteParts(selectedModel ? (modelDownloadBytes(selectedModel) ?? 0) : 0);

  // Fence notices and announcements to an observed transfer for this model.
  // Installed snapshots and navigation cannot create or replay a receipt.
  const {
    milestone: voiceMilestone,
    transferId: voiceTransferId,
    start: startVoiceDownload,
  } = voiceDownload;
  const notify = useOnboardingNotifier();
  const transfers = useRef(
    new Map<string, { id: number; settled: boolean; milestones: Set<number> }>()
  );
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    if (!selectedModel || voiceTransferId === null) return;
    let transfer = transfers.current.get(selectedModel);
    if (transfer?.id !== voiceTransferId) {
      transfer = { id: voiceTransferId, settled: false, milestones: new Set() };
      transfers.current.set(selectedModel, transfer);
      setAnnouncement("");
    }
    if (transfer.settled) return;
    if (voiceStatus === "downloading" || voiceStatus === "installing") {
      const milestone = voiceMilestone;
      if (milestone !== null && !transfer.milestones.has(milestone)) {
        transfer.milestones.add(milestone);
        setAnnouncement(t("setupFlow.download.announcePercent", { percent: milestone }));
      }
      return;
    }
    if (voiceStatus !== "ready" && voiceStatus !== "error" && voiceStatus !== "cancelled") return;
    transfer.settled = true;
    if (voiceStatus === "ready") {
      setAnnouncement(t("setupFlow.download.announceReady"));
      if (shouldAnnounceOffStep(step)) notify(voiceReadyNotice(t));
    } else if (voiceState.status === "error" && shouldAnnounceOffStep(step)) {
      const failedModel = selectedModel;
      notify(
        voiceFailedNotice(t, voiceState.message, () => {
          if (
            isCommittedVoice(useSettingsStore.getState(), failedModel) &&
            selectedVoiceRef.current === failedModel
          ) {
            startVoiceDownload();
          } else goTo("speech");
        })
      );
    }
  }, [
    goTo,
    notify,
    selectedModel,
    step,
    t,
    voiceMilestone,
    voiceTransferId,
    startVoiceDownload,
    voiceState,
    voiceStatus,
  ]);

  const cleanupRequestRef = useRef(0);
  const closedRef = useRef(false);
  useEffect(() => {
    closedRef.current = false;
    return () => {
      // Finishing or leaving setup supersedes any check still in flight.
      closedRef.current = true;
      cleanupRequestRef.current += 1;
    };
  }, []);
  const chooseCleanup = useCallback(
    async (choice: CleanupChoice, codexModel?: string) => {
      if (closedRef.current) return;
      const request = ++cleanupRequestRef.current;
      // Explicit setup intent supersedes the existing review/request, including
      // a coalesced A→B→A pick. It never becomes execution authority by itself.
      revokeSetupCleanupSelection();
      useRouteDraftStore.getState().discard();
      setCleanupChoice(choice);
      let availabilityRevision: number | null = getSetupCleanupRevision();
      await applyCleanupChoice({
        choice,
        codexModel,
        settings: useSettingsStore.getState(),
        bridge: window.electronAPI,
        catalog: cleanupModelCatalog,
        setStatus: setCleanupStatus,
        isCurrent: () =>
          !closedRef.current &&
          cleanupRequestRef.current === request &&
          (availabilityRevision === null || availabilityRevision === getSetupCleanupRevision()),
        requestPatch: async (choicePatch) => {
          // The planner takes over request/commit ownership once availability
          // has settled. Its own commit may advance the selection revision.
          availabilityRevision = null;
          const patch: SettingsPatch = { ...choicePatch };
          const reuseKey = config
            ? `${onboardingPreviewStorageKey(config)}.reuseCleanup`
            : "loqui.onboarding.reuseCleanup";
          if (choicePatch.useCleanupModel && localStorage.getItem(reuseKey) === "true") {
            const state = useSettingsStore.getState();
            for (const scope of [
              "chatIntelligence",
              "dictationTranslation",
              "dictationAgent",
              "noteFormatting",
            ] as const) {
              const keys = INFERENCE_SCOPES[scope].storeKeys;
              if (state[keys.model]) continue;
              Object.assign(patch, {
                [keys.mode]: choicePatch.cleanupMode,
                [keys.provider]: choicePatch.cleanupProvider,
                [keys.model]: choicePatch.cleanupModel,
                [keys.cloudMode]: state.cleanupCloudMode,
                [keys.cloudBaseUrl]: state.cleanupCloudBaseUrl,
                [keys.remoteUrl]: state.cleanupRemoteUrl,
              });
            }
          }
          const result = await requestRoutePatch("dictationCleanup", patch);
          return result === "staged"
            ? "review"
            : typeof result === "string" || (!result.applied && result.plan.kind !== "noop")
              ? "failed"
              : "ready";
        },
      });
    },
    [config, requestRoutePatch]
  );
  // Review never grants consent for the uncommitted choice. Apply/Discard
  // re-read the committed route, while the shared bar retains its exact Undo.
  const cleanupDraft = useRouteDraftStore((s) => s.draft);
  useEffect(() => {
    if (cleanupDraft?.routeId === "dictationCleanup") return;
    if (cleanupStatus !== "review") return;
    const committed = useSettingsStore.getState();
    setCleanupChoice(
      !committed.useCleanupModel
        ? "none"
        : committed.cleanupMode === "local"
          ? "local"
          : committed.cleanupProvider === "codex"
            ? "codex"
            : "provider"
    );
    setCleanupStatus(committed.useCleanupModel ? "ready" : "skipped");
  }, [cleanupDraft, useCleanupModel, cleanupStatus]);

  const reuseStorageKey = progressStorageKey
    ? `${progressStorageKey}.reuseCleanup`
    : "loqui.onboarding.reuseCleanup";
  const [reuseCleanup, setReuseCleanup] = useState(
    () => localStorage.getItem(reuseStorageKey) === "true"
  );
  // Setup-session disclosure survives step unmounts. No content, result,
  // running state, consent or operation authority is retained here.
  const [lastCleanupRemoteAttempt, setLastCleanupRemoteAttempt] =
    useState<CleanupRemoteAttempt | null>(null);
  const cleanupRoute = useResolvedRoute("dictationCleanup");
  const selectedCodexModel =
    cleanupDraft?.routeId === "dictationCleanup" &&
    cleanupDraft.kind === "patch" &&
    cleanupDraft.patch.cleanupProvider === "codex"
      ? cleanupDraft.patch.cleanupModel
      : cleanupRoute.providerId === "codex"
        ? (cleanupRoute.model ?? undefined)
        : undefined;
  const choiceProviderId =
    cleanupChoice === "codex" ? "codex" : cleanupChoice === "provider" ? "openai" : null;
  const cleanupProviderLabel =
    cleanupStatus !== "ready"
      ? providerDisplayLabel(choiceProviderId, t)
      : cleanupRoute.locality === "network"
        ? (cleanupRoute.host ?? providerDisplayLabel(null, t))
        : providerDisplayLabel(cleanupRoute.providerId ?? choiceProviderId, t);
  const cleanupSelection = captureSetupCleanupSelection();
  const noteRoute = useResolvedRoute("noteRecordingStt");
  const summary = summarizeReadiness({
    speechRoute: dictationRoute,
    noteRoute,
    localVoiceActive,
    voiceDownload: voiceStatus,
    microphone: mic.access,
    micHeard,
    trialSucceeded: trialProofCurrent,
    platform,
    accessibilityGranted: accessibility.granted,
    shortcutProven,
    shortcutLabel: hotkeyLabel,
    activationMode,
    cleanupChoice,
    cleanupStatus,
    cleanupRoute,
    cleanupProviderLabel,
  });
  const noteAction = noteActionState({ route: noteRoute, microphone: mic.access });
  const noteMicrophone = useRef(mic.access);
  noteMicrophone.current = mic.access;
  // Re-read Plan03 at the action boundary: a stale rendered button grants nothing.
  const dictateNote = () => {
    const latest = resolveRoutes(routeSnapshotFromSettings(useSettingsStore.getState())).find(
      (route) => route.id === "noteRecordingStt"
    );
    if (
      !latest ||
      noteActionState({ route: latest, microphone: noteMicrophone.current }).status !== "ready"
    )
      return;
    finish({ next: { kind: "dictate-note" } });
  };
  const stepView = (): StepView => {
    if (step === "shortcuts")
      return {
        rail: {
          title: t("setupFlow.rail.shortcuts.title"),
          body: t(`setupFlow.rail.shortcuts.body${device}`),
          mode: downloadRail ?? { kind: "idle" },
        },
        primary: { label: t("setupFlow.continue"), onClick: advance },
        onSkip: skip,
        finishLaterLabel: t("setupFlow.finishLater"),
        content: (
          <ShortcutStep
            platform={platform}
            hotkey={settingsHotkey}
            hotkeyLabel={hotkeyLabel}
            activationMode={activationMode}
            pushSupported={modeInfo.loaded && modeInfo.supportsPushToTalk}
            keycap={keycap}
            accessibilityMissing={accessibility.granted === false}
            onGrantAccessibility={accessibility.request}
            autoPasteEnabled={autoPasteEnabled}
            onAutoPasteChange={(value) => useSettingsStore.getState().setAutoPasteEnabled(value)}
            onActivationModeChange={(mode) => useSettingsStore.getState().setActivationMode(mode)}
            onHotkeyChange={(value) => useSettingsStore.getState().setDictationKey(value)}
          />
        ),
      };

    if (step === "cleanup")
      return {
        rail: {
          title: t("setupFlow.rail.cleanup.title"),
          body: t(`setupFlow.rail.cleanup.body${device}`),
          mode: downloadRail ?? { kind: "idle" },
        },
        primary: { label: t("setupFlow.continue"), onClick: advance },
        onSkip: skip,
        finishLaterLabel: t("setupFlow.finishLater"),
        content: (
          <>
            <CleanupStep
              choice={cleanupChoice}
              status={cleanupStatus}
              onChoose={chooseCleanup}
              codexModel={selectedCodexModel}
              userText={lastTake?.rawText ?? lastTake?.text ?? null}
              route={cleanupRoute}
              providerLabel={cleanupProviderLabel}
              lastRemoteAttempt={lastCleanupRemoteAttempt}
              onRemoteAttempt={setLastCleanupRemoteAttempt}
              selection={cleanupSelection}
              isSelectionCurrent={isSetupCleanupSelectionCurrent}
              runCleanup={createSetupCleanupOperation}
              reuse={reuseCleanup}
              onReuseChange={(value) => {
                setReuseCleanup(value);
                localStorage.setItem(reuseStorageKey, String(value));
                if (cleanupChoice !== "none") void chooseCleanup(cleanupChoice, selectedCodexModel);
              }}
            />
            <StagedRouteBar placement="inline" shortcut={false} />
          </>
        ),
      };

    if (step === "welcome")
      return {
        rail: {
          title: t(`setupFlow.rail.${step}.title`),
          body: t(`setupFlow.rail.${step}.body${device}`),
          mode:
            helloPreview.status === "live"
              ? { kind: "listening", heardVoice: helloPreview.heardVoice }
              : { kind: "idle" },
          readLevel: helloPreview.readLevel,
        },
        primary: { label: t("setupFlow.hello.start"), onClick: advance },
        finishLaterLabel: t("setupFlow.lookAroundFirst"),
        content: (
          <HelloStep
            platform={platform}
            access={mic.access}
            preview={helloPreview}
            picker={micPicker}
            onPickMicrophone={pickMicrophone}
            onAllow={() => void mic.request()}
            onRecheck={() => void mic.check()}
          />
        ),
      };
    if (step === "speech")
      return {
        rail: {
          title: t(`setupFlow.rail.${step}.title`),
          body: t(`setupFlow.rail.${step}.body${device}`),
          mode: downloadRail ?? { kind: "idle" },
        },
        primary: {
          label:
            voiceStatus === "ready" || voiceBusy
              ? t("setupFlow.continue")
              : t("setupFlow.voice.download", {
                  size: t(`setupFlow.units.${voiceSize.unit}`, { value: voiceSize.value }),
                }),
          onClick: voicePrimary,
          disabled: !voiceCompatible || voiceStatus === "checking" || voiceStatus === "cancelling",
          describedBy: voiceCompatible ? undefined : "onb-voice-blocked",
        },
        onSkip: skip,
        finishLaterLabel: t("setupFlow.finishLater"),
        content: (
          <VoiceStep
            platform={platform}
            profile={profile}
            pick={pick}
            selectedModel={selectedModel}
            onSelectModel={changeModel}
            language={chosenLanguage ?? spokenLanguages[0] ?? profile?.locales[0] ?? "en-US"}
            onLanguageChange={changeLanguage}
            spokenLanguages={spokenLanguages}
            languageLocked={voiceBusy}
            compatible={voiceCompatible}
            blockedId="onb-voice-blocked"
            download={voiceState}
            onStartDownload={voiceDownload.start}
            onCancelDownload={() => void voiceDownload.cancel()}
          />
        ),
      };
    if (step === "try")
      return {
        rail: {
          title: t("setupFlow.rail.try.title"),
          body: t(`setupFlow.rail.try.body${device}`),
          mode: !localVoiceActive
            ? (downloadRail ?? { kind: "idle" })
            : trial.phase === "recording"
              ? { kind: "listening", heardVoice: trial.heardVoice }
              : trial.phase === "processing"
                ? { kind: "processing" }
                : trial.phase === "success"
                  ? { kind: "success" }
                  : trial.phase === "error"
                    ? {
                        kind: "error",
                        reason:
                          trial.errorKind === "microphone"
                            ? "microphone"
                            : trial.errorKind === "noAudio"
                              ? "noAudio"
                              : "other",
                      }
                    : { kind: "idle" },
          readLevel: trialSession.readLevel,
        },
        onSkip: skip,
        finishLaterLabel: t("setupFlow.finishLater"),
        content: (
          <TryStage
            key={selectedModel}
            download={voiceState}
            voiceCommitted={voiceCommitted}
            trialReady={localVoiceActive}
            onStart={() => (voiceCommitted ? voiceDownload.start() : goTo("speech"))}
            onCancel={() => void voiceDownload.cancel()}
            onChooseVoice={() => goTo("speech")}
            tour={
              <MeetLoquiTour
                hotkeyLabel={hotkeyLabel}
                activationMode={activationMode}
                platform={platform}
                reducedMotion={reducedMotion}
              />
            }
          >
            <div
              onKeyDown={(event) => {
                if (
                  event.key === "Escape" &&
                  (trial.phase === "recording" || trial.phase === "processing")
                )
                  void trialSession.cancel();
              }}
            >
              <HotkeyTrial
                platform={platform}
                trial={trial}
                nowMs={nowMs}
                hotkeyLabel={hotkeyLabel}
                activationMode={activationMode}
                keycap={keycap}
                usedHotkey={trialSession.usedHotkey}
                accessibilityMissing={accessibility.granted !== true}
                cleanupCode={trialSession.cleanupCode}
                available={trialSession.available}
                controlError={trialSession.controlError}
                undoAvailable={trialSession.undoAvailable}
                onUndo={() => void trialSession.undo()}
                onToggle={() => void trialSession.toggle()}
                onCancel={() => void trialSession.cancel()}
                onGrantAccessibility={accessibility.request}
                onRetryCleanup={() => void trialSession.retryCleanup()}
                onTurnCleanupOff={() => void chooseCleanup("none")}
                onBackToVoice={() => goTo("speech")}
                onChangeMicrophone={() => goTo("welcome")}
              />
            </div>
            {trialProofCurrent ? (
              <SuccessBand onPersonalize={() => goTo("cleanup")} onFinish={() => goTo("finish")} />
            ) : null}
          </TryStage>
        ),
      };
    return {
      rail: {
        title: t("setupFlow.rail.finish.title"),
        body: t(`setupFlow.rail.finish.body${device}`),
        mode: downloadRail ?? { kind: "idle" },
      },
      content: (
        <ReadyStep
          platform={platform}
          summary={summary}
          note={noteAction}
          noteProviderLabel={
            noteRoute.locality === "network" && noteRoute.host
              ? noteRoute.host
              : providerDisplayLabel(noteAction.providerId, t)
          }
          onResume={goTo}
          onDictateNote={dictateNote}
          onOpenSettings={(path) => finish({ next: { kind: "open-settings", path } })}
          onOpenWorkspace={() => finish()}
          privacy={{
            historyEnabled: dataRetentionEnabled,
            onHistoryChange: setDataRetentionEnabled,
            updatesEnabled,
            onUpdatesChange: changeUpdates,
          }}
        />
      ),
    };
  };
  const view = stepView();
  return (
    <OnboardingShell
      step={step}
      visited={visited}
      platform={platform}
      rail={view.rail}
      docked={docked}
      onNavigate={goTo}
      onBack={step === "welcome" ? undefined : back}
      onSkip={view.onSkip}
      finishLater={
        view.finishLaterLabel ? { label: view.finishLaterLabel, onClick: finishLater } : undefined
      }
      primary={view.primary}
      announcement={announcement}
      footerStart={
        step === "speech" || step === "try" ? undefined : (
          <DownloadChip state={voiceState} onStart={voiceDownload.start} />
        )
      }
    >
      {view.content}
    </OnboardingShell>
  );
}
