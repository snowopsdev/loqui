import { NoticeStack, useNoticeWindowState } from "./components/ui/NoticeStack";
import { notify, getNotices, runNoticeAction, wordsCardNotice } from "./components/ui/notices";
import { useUndoCancelHotkey } from "./hooks/useUndoCancelHotkey";
import { usePillHotkey } from "./hooks/usePillHotkey";
import { getCachedPlatform } from "./utils/platform";
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import "./index.css";
import { useHotkey } from "./hooks/useHotkey";
import { formatHotkeyListLabel } from "./utils/hotkeys";
import { useWindowDrag } from "./hooks/useWindowDrag";
import { useLinuxPillInteractivity } from "./hooks/useLinuxPillInteractivity";
import { MeetingCapsule } from "./components/dictation/MeetingCapsule";
import { useMeetingRecorderRevealed } from "./hooks/useMeetingRecordingPresence";
import { formatMmSs } from "./utils/formatDuration";
import { useSetupIncomplete } from "./hooks/useSetupIncomplete";
import { useAudioRecording } from "./hooks/useAudioRecording";
import { useAssistantPanel } from "./hooks/useAssistantPanel";
import { useOnboardingAssistantDemo } from "./hooks/useOnboardingAssistantDemo";
import { markDictation } from "./lib/dictationTiming";
import { useLiveTranscriptPanel } from "./hooks/useLiveTranscriptPanel";
import { useMainWindowSizeOwner } from "./hooks/useMainWindowSizeOwner";
import { useMainProcessNotifications } from "./hooks/useMainProcessNotifications";
import { useListeningEntrancePhase } from "./hooks/useListeningEntrancePhase";
import { useWindowResizeCompensation } from "./hooks/useWindowResizeCompensation";
import { useSettingsStore } from "./stores/settingsStore";
import { useTrayQuickActions } from "./hooks/useTrayQuickActions";
import { usePillLocality, agentPillCaption } from "./components/dictation/pillLocality";
import { CondensationWords } from "./components/dictation/CondensationWords";
import { condenseWords, diffWords } from "./components/dictation/condensation";
import { useAgentAnswering } from "./hooks/useAgentAnswering";
import { PillCaption } from "./components/dictation/PillCaption";
import { useRecentOutcome } from "./hooks/useRecentOutcome";
import { usePillAutoHide } from "./hooks/usePillAutoHide";
import { disclosureCopy } from "./helpers/dictationDisclosure";
import { VoicePill } from "./components/dictation/VoicePill";
import { AssistantPanel } from "./components/dictation/AssistantPanel";
import { LiveTranscriptPanel } from "./components/dictation/LiveTranscriptPanel";
import { VoiceModePanelCore } from "./components/dictation/VoiceModePanelCore";
import { buildPillTooltipLines } from "./components/dictation/pillTooltipLines";
import { PillTooltip } from "./components/dictation/PillTooltip";
import { PillCommandMenu } from "./components/dictation/PillCommandMenu";
import { LiquidCancelButton } from "./components/dictation/LiquidCancelButton";
import { RecordingClock } from "./components/dictation/RecordingClock";
import { useRecordingStartedAt } from "./components/dictation/useRecordingStartedAt";
import { createMainWindowResizeCoordinator } from "./utils/mainWindowResizeCoordinator";
import {
  resolvePillStage,
  resolvePillOwnership,
  PILL_SEALED_PAUSED_MS,
  ASSISTANT_FOOTER_TRANSITION_TIMING,
  LIVE_TRANSCRIPT_ENTRANCE_TIMING,
  resolveLiveTranscriptEntrancePresentation,
  resolveAssistantFooterPresentation,
  resolveAgentModeActive,
  resolveListeningEntrancePresentation,
  resolveVoiceActivityPresentation,
  resolveVoiceHorizontalDirection,
  resolvePillVisualSuppression,
  resolveVoicePanelCorePresentation,
  resolveVoicePillDock,
  resolveVoicePillInteraction,
  VOICE_PILL_FOOTPRINT,
  isVoicePillActivationKey,
  shouldActivateVoicePill,
  shouldOfferLiveTranscriptReopen,
  shouldSuppressPillForAssistantActions,
  shouldShowPillRecordingControls,
} from "./helpers/voicePillPresentation";

const formatPillHotkeyLabel = (value) =>
  formatHotkeyListLabel(value)
    .replace(/\s*\+\s*/g, " + ")
    .replace(/\s+/g, " ")
    .trim();

const UNMOUNTED_RESIZE = {
  success: false,
  superseded: true,
  message: "Resize coordinator not mounted",
};

export default function App() {
  const [isHovered, setIsHovered] = useState(false);
  const [isCommandMenuOpen, setIsCommandMenuOpen] = useState(false);
  const buttonRef = useRef(null);
  const pillPresenceRef = useRef(null);
  const pillCaptionRef = useRef(null);
  const [isPillTooltipVisible, setIsPillTooltipVisible] = useState(false);
  const { noticeCount, wordsCardVisible } = useNoticeWindowState();
  const noticesOnScreen = noticeCount > 0 || wordsCardVisible;
  const noticeHotkey = usePillHotkey(
    "noticePrimary",
    wordsCardVisible,
    () => {
      const card = wordsCardNotice(getNotices());
      const primary = card?.actions?.find((action) => action.primary);
      if (card && primary) void runNoticeAction(card.id, primary);
    },
    { ttlMs: 60_000 }
  );
  const { t } = useTranslation();
  const { hotkey } = useHotkey();
  const { isDragging, handleMouseDown, handleMouseUp } = useWindowDrag();

  const [dragStartPos, setDragStartPos] = useState(null);
  const [hasDragged, setHasDragged] = useState(false);

  // Floating icon auto-hide setting (read from store, synced via IPC)
  const floatingIconAutoHide = useSettingsStore((s) => s.floatingIconAutoHide);
  const panelStartPosition = useSettingsStore((s) => s.panelStartPosition);
  const pillHoveredRef = useRef(false);
  const pillFocusedRef = useRef(false);
  const hasPillFocus = () => {
    const presence = pillPresenceRef.current;
    return Boolean(presence?.contains(presence.ownerDocument.activeElement));
  };
  const [isPillFocused, setIsPillFocused] = useState(false);
  const [voiceHorizontalDirection, setVoiceHorizontalDirection] = useState(() =>
    resolveVoiceHorizontalDirection(panelStartPosition)
  );
  const [mainWindowHorizontalDirection, setMainWindowHorizontalDirection] = useState(null);

  const setWindowInteractivity = React.useCallback((shouldCapture) => {
    // Linux has one pointer-poll owner; native mouseleave must not undo its
    // drag/menu capture or strand the next hover in click-through mode.
    if (window.electronAPI?.getPlatform?.() === "linux") return;
    window.electronAPI?.setMainWindowInteractivity?.(shouldCapture);
  }, []);

  useEffect(() => {
    setWindowInteractivity(false);
    return () => setWindowInteractivity(false);
  }, [setWindowInteractivity]);

  useEffect(() => {
    let disposed = false;
    const applyDirection = (direction) => {
      if (!disposed && (direction === "left" || direction === "right")) {
        setMainWindowHorizontalDirection(direction);
      }
    };
    const unsubscribe =
      window.electronAPI?.onMainWindowHorizontalDirectionChanged?.(applyDirection);
    const initialDirection = window.electronAPI?.getMainWindowHorizontalDirection?.();
    initialDirection?.then(applyDirection).catch(() => {});
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  useWindowResizeCompensation();
  useMainProcessNotifications({ t });

  const mainWindowResizeCoordinatorRef = useRef(null);
  useEffect(() => {
    // Created in the effect, not lazily during render: React StrictMode's
    // dev-only setup→cleanup→setup cycle then disposes and recreates it
    // instead of disposing the only instance for the rest of the session.
    const coordinator = createMainWindowResizeCoordinator({
      resizeMainWindow: (sizeKey) => window.electronAPI?.resizeMainWindow?.(sizeKey),
      resizeAssistantWindowToContent: (height) =>
        window.electronAPI?.resizeAssistantWindowToContent?.(height),
    });
    mainWindowResizeCoordinatorRef.current = coordinator;
    return () => {
      coordinator.dispose();
      if (mainWindowResizeCoordinatorRef.current === coordinator) {
        mainWindowResizeCoordinatorRef.current = null;
      }
    };
  }, []);

  const requestMainWindowSize = React.useCallback(
    (sizeKey) =>
      mainWindowResizeCoordinatorRef.current?.resizeMainWindow(sizeKey) ??
      Promise.resolve(UNMOUNTED_RESIZE),
    []
  );
  const resizeLiveTranscriptToContent = React.useCallback(
    (height) =>
      mainWindowResizeCoordinatorRef.current?.resizeAssistantWindowToContent(height) ??
      Promise.resolve(UNMOUNTED_RESIZE),
    []
  );

  const onPanelOpened = React.useCallback(() => setIsHovered(false), []);

  // The assistant panel and the recording pipeline reference each other
  // (voice commands flow in, closing the panel cancels a recording), and the
  // live transcript needs recording state as effect deps. These refs break the
  // render-order cycle; both are read only at event time, never during render.
  const recordingControlsRef = useRef({});
  const liveTranscriptApiRef = useRef(null);

  // Demo sessions only exist while onboarding is incomplete — skip the IPC otherwise.
  const publishOnboardingDemoEvent = useCallback((event) => {
    if (localStorage.getItem("onboardingCompleted") === "true") return;
    window.electronAPI?.publishOnboardingDemoEvent?.(event);
  }, []);
  const runOnboardingAssistantDemo = useOnboardingAssistantDemo(
    useCallback(
      (event) => publishOnboardingDemoEvent({ ...event, kind: "assistant" }),
      [publishOnboardingDemoEvent]
    )
  );

  const assistant = useAssistantPanel({
    requestMainWindowSize,
    wordsCardVisible,
    recordingControlsRef,
    onPanelOpened,
  });
  const {
    noteDictationError,
    openRef: assistantOpenRef,
    openPanel: openAssistantPanel,
  } = assistant;

  const handleDictationError = React.useCallback(
    (options = {}) => {
      noteDictationError(options);
      liveTranscriptApiRef.current?.dismissForError();
    },
    [noteDictationError]
  );

  const handleDictationToggle = React.useCallback(() => {
    setIsCommandMenuOpen(false);
    if (!assistantOpenRef.current && !liveTranscriptApiRef.current?.openRef.current) {
      setWindowInteractivity(false);
    }
  }, [assistantOpenRef, setWindowInteractivity]);

  const setupIncomplete = useSetupIncomplete();
  const {
    isRecording,
    isProcessing,
    isAssistantVoice,
    isPreparing,
    isStopping,
    micCaptureStatus,
    toggleListening,
    stopRecording,
    cancelRecording,
    cancelProcessing,
    cancelOnboardingTake,
    getAudioLevel,
    activeSession,
    outcomePresentation,
    liveText,
    cancelHold,
    cancelled,
    undoCancel,
    pauseUndo,
    resumeUndo,
    processingStage,
    outcome,
    meetingRecording,
  } = useAudioRecording({
    isPillHovered: () => pillHoveredRef.current || (pillFocusedRef.current && hasPillFocus()),
    trialMode: setupIncomplete,
    onToggle: handleDictationToggle,
    onDemoEvent: publishOnboardingDemoEvent,
    onAssistantCommand: assistant.handleCommand,
    onOnboardingAssistantCommand: runOnboardingAssistantDemo,
    onDictationError: handleDictationError,
    getAssistantSelectionContext: assistant.getSelectionContext,
    assistantOpenRef,
  });
  const showMeetingRecorderSetting = useSettingsStore((s) => s.showMeetingRecorderOnScreen);
  const meetingRecorderRevealed = useMeetingRecorderRevealed(meetingRecording);
  const showMeetingRecorder = showMeetingRecorderSetting || meetingRecorderRevealed;
  const meetingRecorderVisible = Boolean(meetingRecording && showMeetingRecorder);
  const [meetingNow, setMeetingNow] = useState(() => Date.now());
  useEffect(() => {
    if (!meetingRecorderVisible) return;
    setMeetingNow(Date.now());
    const id = setInterval(() => setMeetingNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [meetingRecorderVisible]);
  useEffect(
    () =>
      window.electronAPI?.onMeetingRecordingOutcome?.((outcome) => {
        if (outcome.kind === "saved") {
          notify({
            id: `meeting-${outcome.sessionId}`,
            kind: "receipt",
            title: t("meetingRecorder.saved", {
              elapsed: formatMmSs(Math.round(outcome.durationMs / 1000)),
            }),
          });
        } else {
          notify({
            id: `meeting-${outcome.sessionId}`,
            kind: "alert",
            persistent: true,
            title: t(`meetingRecorder.failed.${outcome.reason}`),
            actions: [
              {
                label: t("meetingRecorder.openNotes"),
                primary: true,
                onClick: () => void window.electronAPI?.showControlPanel?.(),
              },
            ],
          });
        }
      }),
    [t]
  );
  const undoHotkey = useUndoCancelHotkey(cancelled, undoCancel);
  const recordingStartedAt = useRecordingStartedAt(isRecording);
  const isVisuallyProcessing = isProcessing || isPreparing || isStopping;

  useLayoutEffect(() => {
    recordingControlsRef.current = {
      isAssistantVoice,
      isRecording,
      isPreparing,
      isProcessing,
      cancelRecording,
      cancelProcessing,
      cancelled,
      undoCancel,
      pauseUndo,
      resumeUndo,
      processingStage,
      outcome,
      undoHotkey,
    };
  });

  const liveTranscript = useLiveTranscriptPanel({
    resizeToContent: resizeLiveTranscriptToContent,
    assistantOpenRef,
    onWillOpen: onPanelOpened,
    isRecording,
    isProcessing,
    isAssistantVoice,
  });

  useLayoutEffect(() => {
    liveTranscriptApiRef.current = liveTranscript;
  });

  // Must run before the size owner's ladder effect below: the error teardown
  // drops the live transcript's open ref, which the ladder reads this commit.
  useEffect(() => {
    if (wordsCardVisible) handleDictationError();
  }, [wordsCardVisible, handleDictationError]);

  // Direction is part of the interaction's geometry, not a live decoration.
  // Hold the origin through processing and panel exit so every close animation
  // returns to the same side from which that voice session started.
  const voiceDirectionLocked =
    isRecording || isVisuallyProcessing || assistant.mounted || liveTranscript.mounted;
  useLayoutEffect(() => {
    if (voiceDirectionLocked) return;
    setVoiceHorizontalDirection(
      mainWindowHorizontalDirection ?? resolveVoiceHorizontalDirection(panelStartPosition)
    );
  }, [mainWindowHorizontalDirection, panelStartPosition, voiceDirectionLocked]);

  const { beginThinking: beginAssistantThinking } = assistant;
  useEffect(() => {
    if (isAssistantVoice && isProcessing && assistantOpenRef.current) {
      beginAssistantThinking();
    }
  }, [isAssistantVoice, isProcessing, assistantOpenRef, beginAssistantThinking]);

  // While the Agent panel is open, plain dictation renders on the
  // opposite-edge companion pill — neither its recording nor its processing
  // may animate the footer pill here. Ownership returns at close INTENT
  // (assistant.closing), not at fade completion: beginClose hides the
  // companion immediately, so waiting for the fade would leave a running
  // recording with no visual owner for the fade duration.
  const voicePillOwnsActivity = !assistant.open || assistant.closing || isAssistantVoice;
  const voicePillIsRecording = isRecording && voicePillOwnsActivity;
  const voicePillIsProcessing = (isProcessing || isStopping) && voicePillOwnsActivity;
  const voiceActivity = resolveVoiceActivityPresentation({
    isRecording: voicePillIsRecording,
    // Mic warm-up is an acknowledged press, not work on a transcript. Keeping
    // isPreparing out of the thinking state leaves the press on the pulsing
    // "processing" mic-state pill instead of lighting the glow at hotkey time.
    isProcessing: voicePillIsProcessing,
    isAssistantVoice,
    assistantThinking: assistant.thinking || assistant.busy,
  });
  const listeningEntrancePhase = useListeningEntrancePhase(voicePillIsRecording, {
    afterAssistantFooterHandoff: assistant.open,
  });
  const listeningEntrance = resolveListeningEntrancePresentation({
    isRecording: voicePillIsRecording,
    phase: listeningEntrancePhase,
  });
  const isCompactPill = voicePillIsRecording
    ? listeningEntrance.compactPill
    : voiceActivity.compactPill;
  // BASE and RECORDING resolve to the same native box (windowConfig.js), so
  // recording edges never call setBounds — resizing the transparent window
  // always kicks a compositor frame. This flag still feeds the size ladder so
  // a menu opening over the compact pill resolves to EXPANDED geometry.
  const windowFitsCompactPill = voicePillIsRecording || voiceActivity.compactPill;

  const { wordsCardHandoffActive, panelReturnResizeActive } = useMainWindowSizeOwner({
    requestMainWindowSize,
    wordsCardVisible,
    noticeCount,
    isCommandMenuOpen,
    isCompactPill: windowFitsCompactPill,
    isDictationActive: isRecording || isVisuallyProcessing,
    assistantOpen: assistant.open,
    assistantMounted: assistant.mounted,
    assistantOpenRef,
    liveTranscriptOpen: liveTranscript.open,
    liveTranscriptMounted: liveTranscript.mounted,
    liveTranscriptOpenRef: liveTranscript.openRef,
  });

  useEffect(() => {
    if (isCommandMenuOpen || noticesOnScreen || assistant.mounted || liveTranscript.mounted) {
      setWindowInteractivity(true);
    } else if (!isHovered && !isPillFocused) {
      setWindowInteractivity(false);
    }
  }, [
    isCommandMenuOpen,
    isHovered,
    isPillFocused,
    noticesOnScreen,
    assistant.mounted,
    liveTranscript.mounted,
    setWindowInteractivity,
  ]);

  // Sync auto-hide from main process — setState directly to avoid IPC echo
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onFloatingIconAutoHideChanged?.((enabled) => {
      localStorage.setItem("floatingIconAutoHide", String(enabled));
      useSettingsStore.setState({ floatingIconAutoHide: enabled });
    });
    return () => unsubscribe?.();
  }, []);

  const isRecordingRef = useRef(isRecording);
  const isProcessingRef = useRef(isProcessing);

  useLayoutEffect(() => {
    isRecordingRef.current = isRecording;
    isProcessingRef.current = isProcessing;
  }, [isRecording, isProcessing]);

  useEffect(() => {
    // useAudioRecording keeps Esc registered until the pipeline is idle, so
    // the hotkey cancels whichever phase is running.
    const unsubscribe = window.electronAPI?.onCancelHotkeyPressed?.(() => {
      if (isRecordingRef.current) cancelRecording();
      else if (isProcessingRef.current) cancelProcessing();
    });
    return () => unsubscribe?.();
  }, [cancelRecording, cancelProcessing]);

  // The Agent companion pill's cancel button routes here: only this renderer
  // owns the recording, so it decides what "cancel" means at arrival time.
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onCancelDictation?.((options) => {
      if (options?.onboardingTake) return cancelOnboardingTake(options.onboardingTake);
      if (isRecording || isPreparing) cancelRecording();
      else if (isProcessing) cancelProcessing();
    });
    return () => unsubscribe?.();
  }, [
    isRecording,
    isPreparing,
    isProcessing,
    cancelRecording,
    cancelProcessing,
    cancelOnboardingTake,
  ]);

  // Every tray refusal surfaces the pill first, so the message is visible even
  // when the pill was hidden. useTrayQuickActions decides when one is needed.
  const refuse = useCallback(
    (messageKey) => {
      void window.electronAPI?.showDictationPanel?.();
      notify({ kind: "notice", title: t(messageKey) });
    },
    [t]
  );

  const closeCommandMenu = useCallback(() => setIsCommandMenuOpen(false), []);

  useTrayQuickActions({
    agentAllowed: true,
    policyResolved: true,
    isRecording,
    liveTranscriptMounted: liveTranscript.mounted,
    closeCommandMenu,
    openAssistantPanel,
    refuse,
  });

  const handleClose = () => {
    window.electronAPI.hideWindow();
  };

  useEffect(() => {
    const handleKeyPress = (e) => {
      if (e.key === "Escape") {
        // The assistant panel owns Escape while it is open.
        if (assistant.mounted) return;
        if (isCommandMenuOpen) {
          setIsCommandMenuOpen(false);
        } else if (isRecording) {
          cancelRecording();
        } else if (isPreparing) {
          cancelRecording();
        } else if (isProcessing) {
          cancelProcessing();
        } else {
          handleClose();
        }
      }
    };

    document.addEventListener("keydown", handleKeyPress);
    return () => document.removeEventListener("keydown", handleKeyPress);
  }, [
    isCommandMenuOpen,
    assistant.mounted,
    isRecording,
    isPreparing,
    isProcessing,
    cancelRecording,
    cancelProcessing,
  ]);

  // Determine current mic state
  const getMicState = () => {
    if (isRecording && (micCaptureStatus === "reconnecting" || micCaptureStatus === "unavailable"))
      return "unavailable";
    if (isRecording) return "recording";
    if (isVisuallyProcessing) return "processing";
    if (isHovered && !isRecording && !isVisuallyProcessing) return "hover";
    return "idle";
  };

  const micState = getMicState();

  const assistantVoiceState =
    isRecording && isAssistantVoice
      ? "listening"
      : isProcessing && isAssistantVoice
        ? "transcribing"
        : "idle";
  const anyPanelOpen = assistant.open || liveTranscript.open;
  const anyPanelMounted = assistant.mounted || liveTranscript.mounted;
  const canReopenLiveTranscript =
    shouldOfferLiveTranscriptReopen({
      manuallyCollapsed: liveTranscript.manuallyCollapsed,
      isRecording,
      isProcessing,
      isAssistantVoice,
    }) && !anyPanelMounted;
  const agentModeActive = resolveAgentModeActive({
    isAssistantVoice,
    isRecording,
    isProcessing: isVisuallyProcessing,
    assistantPanelMounted: assistant.mounted,
  });
  // Audio owns presentation while busy. A banked Agent operation keeps its
  // original destinations and intents beyond audio idle/pending consumption.
  const bankedOperation = assistant.activeOperation;
  const agentPresentationBusy = assistant.busy || assistant.thinking;
  // A new Agent owner preempts an older recording's beat, even if it settles
  // inside that beat. Typed admission is a separate exact display owner.
  const outcomeOwnerRef = useRef({ agentBusy: false, preempted: null });
  if (agentPresentationBusy && !outcomeOwnerRef.current.agentBusy) {
    outcomeOwnerRef.current.preempted = outcome;
  }
  outcomeOwnerRef.current.agentBusy = agentPresentationBusy;
  const presentedOutcome = outcome === outcomeOwnerRef.current.preempted ? null : outcome;
  const outcomeSession =
    outcomePresentation?.outcome === outcome ? outcomePresentation.session : null;
  const outcomeLocality = usePillLocality(outcomeSession, Boolean(outcome));
  const recentOutcome = useRecentOutcome(
    presentedOutcome,
    outcomeLocality.blocked ? PILL_SEALED_PAUSED_MS : undefined
  );
  const pillSession =
    isRecording || isProcessing
      ? activeSession
      : cancelled
        ? (cancelHold?.session ?? null)
        : assistant.typedPresentation
          ? assistant.typedPresentation
          : bankedOperation
            ? {
                settings: bankedOperation.settings,
                routes: bankedOperation.presentation?.routes ?? null,
                intents: bankedOperation.presentation?.intents ?? {
                  voiceAgentRequested: true,
                  translationRequested: false,
                },
              }
            : recentOutcome && !agentPresentationBusy
              ? outcomeSession
              : null;
  const pillLocality = usePillLocality(
    pillSession,
    isRecording ||
      isProcessing ||
      Boolean(cancelled || bankedOperation || agentPresentationBusy || recentOutcome)
  );
  const activationMode = useSettingsStore((s) => s.activationMode);
  const micTooltipLines = buildPillTooltipLines({
    micState,
    activationMode,
    hotkeyLabel: formatPillHotkeyLabel(hotkey),
    routeLine: pillLocality.routeLine,
    t,
  });
  const micTooltipLabel = micTooltipLines.join(" · ");
  const startHint = t(activationMode === "push" ? "pill.tooltip.hold" : "pill.tooltip.press", {
    hotkey: formatPillHotkeyLabel(hotkey),
  });
  const micTooltip = micTooltipLines.map((line, index) => (
    <span key={index} className={index === 0 ? undefined : "text-muted-foreground"}>
      {line}
    </span>
  ));
  const agentAnswering = useAgentAnswering(
    assistant.thinking,
    assistant.busy,
    assistant.responsePhase
  );
  const pillStage = resolvePillStage({
    isRecording: voicePillIsRecording,
    micUnavailable: micState === "unavailable",
    isProcessing: voicePillIsProcessing && isProcessing,
    processingStage,
    agentMode: agentModeActive,
    cancelled,
    recentOutcome,
    meetingRecording,
    showMeetingRecorder,
    isPreparing: isPreparing && voicePillOwnsActivity,
    agentResponseActive: Boolean(
      assistant.typedPresentation &&
      assistant.responsePhase?.owner &&
      (assistant.thinking || agentAnswering)
    ),
    dictationSealed: pillLocality.blocked,
  });
  const pillOwnership = resolvePillOwnership(pillStage);
  const stageLabel =
    pillStage === "transcribing"
      ? t("pill.stage.transcribing")
      : pillStage === "cleaning"
        ? t("pill.stage.cleaning")
        : pillStage === "pasted" && recentOutcome?.kind === "pasted"
          ? t("pill.stage.pasted", { count: recentOutcome.words })
          : pillStage === "cancelled"
            ? t("pill.stage.discardedUndo")
            : pillStage === "sealedPaused"
              ? t("pill.stage.paused")
              : undefined;
  const pillCaption =
    pillStage === "cancelled" && cancelled.remoteAlreadySent
      ? disclosureCopy(cancelled.remoteAlreadySent, t)
      : pillStage === "sealedPaused"
        ? t("pill.caption.sealedPaused")
        : null;
  const condensed = useMemo(() => {
    if (liveTranscript.mounted) return [];
    if (pillStage === "pasted" && liveText.cleaned) {
      const raw = `${liveText.committed} ${liveText.partial}`.trim();
      return diffWords(raw, liveText.cleaned);
    }
    if (pillStage === "recording" || pillStage === "transcribing" || pillStage === "cleaning") {
      return condenseWords(liveText.committed, liveText.partial);
    }
    return [];
  }, [liveTranscript.mounted, pillStage, liveText]);
  const agentCaption =
    !agentModeActive || pillStage === "meeting"
      ? null
      : voicePillIsRecording
        ? agentPillCaption(pillSession, "listening", t)
        : voiceActivity.isAgentThinking || agentAnswering
          ? agentPillCaption(pillSession, "thinking", t)
          : null;
  const visiblePillCaption = pillCaption ?? agentCaption;
  const agentOrbitVisible =
    agentModeActive &&
    (voicePillIsRecording ||
      assistant.thinking ||
      agentAnswering ||
      (isAssistantVoice && isProcessing));
  const readingSurfaceActive = Boolean(
    cancelled || visiblePillCaption || condensed.length || isPillTooltipVisible
  );
  useLayoutEffect(() => {
    // Captions/panels can replace a focused tooltip without a blur event. The
    // remaining DOM owns focus; another reading surface alone cannot inherit it.
    if (!pillFocusedRef.current || hasPillFocus()) return;
    pillFocusedRef.current = false;
    setIsPillFocused(false);
    if (cancelled && !pillHoveredRef.current) resumeUndo();
  }, [cancelled, visiblePillCaption, condensed, anyPanelMounted, isPillTooltipVisible, resumeUndo]);
  usePillAutoHide({
    floatingIconAutoHide,
    isRecording,
    isVisuallyProcessing,
    noticesOnScreen,
    wordsCardHandoffActive,
    assistantMounted: assistant.mounted,
    liveTranscriptMounted: liveTranscript.mounted,
    ownership: pillOwnership,
  });
  // The capsule can own the footer independently of the panel's raw actions
  // timeline. Keep both its inner animation and collapse on that same policy.
  const pillFooterPhase = pillOwnership.outranksFooter ? "pill" : assistant.footerPhase;
  const assistantFooter = resolveAssistantFooterPresentation(pillFooterPhase);
  const voicePillInteraction = resolveVoicePillInteraction({
    assistantMounted: assistant.mounted,
    liveTranscriptMounted: liveTranscript.mounted,
    isRecording,
    isProcessing,
    isHovered,
    ownership: pillOwnership,
  });
  const pillIsInteractive = voicePillInteraction.pillInteractive;
  // The cancel button pours out of the pill as a fused liquid skin — except
  // inside the Live Transcript panel, where the pill is already headless and
  // the classic bordered circle stays (with the same emergence motion).
  const [cancelSkinActive, setCancelSkinActive] = useState(false);
  const cancelFused = !liveTranscript.open;
  // isCompactPill tracks the pill's footprint through the entrance phases
  // (logo-collapsed thinking renders 40×40 even while recording). These are
  // targets, not rendered sizes: the pill transitions between footprints over
  // GROW_TRANSITION, and the skin tweens its geometry to match
  // (usePillFootprintTween in LiquidCancelButton).
  // Only the dictation this pill owns gets its clock and Stop (Agent keeps the
  // orbit; a dictation under the open Agent panel belongs to the companion).
  const pillRecordingControls = shouldShowPillRecordingControls({
    isRecording: voicePillIsRecording,
    panelOpen: anyPanelOpen,
    agentMode: agentModeActive,
  });
  // The open panel already names the processing stage and shows its progress.
  const panelOwnsStage =
    liveTranscript.open && (pillStage === "transcribing" || pillStage === "cleaning");
  const cancelPillFootprint = panelOwnsStage
    ? VOICE_PILL_FOOTPRINT.idle
    : pillRecordingControls && isCompactPill
      ? VOICE_PILL_FOOTPRINT.recordingTimed
      : (VOICE_PILL_FOOTPRINT[pillStage] ??
        (isCompactPill ? VOICE_PILL_FOOTPRINT.recording : VOICE_PILL_FOOTPRINT.idle));
  const activateVoicePill = () => {
    if (cancelled) {
      if (!hasDragged) void undoCancel();
      return;
    }
    if (!pillIsInteractive) return;
    if (canReopenLiveTranscript) {
      liveTranscript.reopen();
      return;
    }
    if (
      shouldActivateVoicePill({
        hasDragged,
        liveTranscriptMounted: liveTranscript.mounted,
        isProcessing: micState === "processing",
        isAgentThinking: voiceActivity.isAgentThinking,
      })
    ) {
      setIsCommandMenuOpen(false);
      toggleListening({ voiceAgentRequested: assistant.mounted });
    }
  };
  // Prefer a currently open mode over a sibling finishing its exit. The core
  // itself never unmounts; only these inner sections change ownership.
  const activeVoicePanel = resolveVoicePanelCorePresentation({
    assistantOpen: assistant.open,
    assistantMounted: assistant.mounted,
    liveTranscriptOpen: liveTranscript.open,
    liveTranscriptMounted: liveTranscript.mounted,
  });
  const activeVoicePanelMode = activeVoicePanel.mode;
  const liveTranscriptEntrance = resolveLiveTranscriptEntrancePresentation(
    liveTranscript.entrancePhase
  );
  const activeVoicePanelLabel =
    activeVoicePanelMode === "assistant"
      ? t("settingsPage.agentConfig.title")
      : activeVoicePanelMode === "live-transcript"
        ? t("transcriptionPreview.label")
        : undefined;
  const commonPillState =
    micState === "unavailable"
      ? "unavailable"
      : listeningEntrance.activeState ||
        (pillStage && pillStage !== "recording" ? pillStage : null) ||
        (voiceActivity.isAgentThinking ? "thinking" : null) ||
        voiceActivity.activeState ||
        (assistant.open ? (isHovered ? "hover" : "idle") : micState);
  const voicePillDock = resolveVoicePillDock({
    liveTranscriptOpen: liveTranscript.open,
    liveTranscriptEntrancePhase: liveTranscript.entrancePhase,
    assistantOpen: assistant.open,
    panelStartPosition,
    horizontalDirection: voiceHorizontalDirection,
  });
  const voicePillTravelDuration =
    liveTranscript.open && liveTranscript.entrancePhase === "encapsulate"
      ? LIVE_TRANSCRIPT_ENTRANCE_TIMING.encapsulateMs
      : LIVE_TRANSCRIPT_ENTRANCE_TIMING.horizontalMs;
  // Keep one pill DOM node alive while final Agent actions own the footer. On
  // close it can fade and travel from the panel dock instead of mounting at
  // the resting dock halfway through the surface contraction.
  const pillHasLiveActivity = voicePillIsRecording || voicePillIsProcessing;
  const assistantActionsSuppressPill = shouldSuppressPillForAssistantActions({
    assistantOpen: assistant.open,
    footerPillVisible: assistantFooter.pillVisible,
    assistantClosing: assistant.closing,
    hasLiveActivity: pillHasLiveActivity,
    ownership: pillOwnership,
  });
  // assistant.closing folds the pill into the panel's own exit: it fades with
  // the closing content, stays hidden through the surface contraction, the
  // travel, and the masked window shrink (panelReturnResizeActive picks up at
  // unmount), and materializes once at its settled dock — one beat, not a
  // condense-then-blink. Live activity opts out of that fold: the pill is the
  // only owner left once beginClose hides the companion.
  const pillVisuallySuppressed = resolvePillVisualSuppression({
    dictationErrorSuppressed: false,
    assistantActionsSuppressed: assistantActionsSuppressPill,
    assistantClosing: assistant.closing,
    panelReturnResizeActive,
    hasLiveActivity: pillHasLiveActivity,
    ownership: pillOwnership,
  });

  const showingCompactWords =
    isRecording && !pillVisuallySuppressed && !visiblePillCaption && condensed.length > 0;
  useEffect(() => {
    if (showingCompactWords) markDictation("words");
  }, [showingCompactWords]);

  useLinuxPillInteractivity({
    pillRef: pillPresenceRef,
    captionRef: pillCaptionRef,
    captureWindow: isCommandMenuOpen || noticesOnScreen || anyPanelMounted || isDragging,
    pillInteractive: pillIsInteractive && !pillVisuallySuppressed,
  });

  return (
    <div className="dictation-window">
      {/* The panel footer can hide this pill, but never unmounts it. */}
      <div
        className={`voice-pill-position voice-pill-position-${voicePillDock} fixed z-50 voice-pill-presence-fade ${
          pillVisuallySuppressed ? "pointer-events-none" : ""
        } ${pillVisuallySuppressed ? "opacity-0" : "opacity-100"}`}
        style={{
          "--voice-pill-travel-duration": `${voicePillTravelDuration}ms`,
        }}
        data-assistant-actions-suppressed={assistantActionsSuppressPill || undefined}
        aria-hidden={pillVisuallySuppressed || undefined}
      >
        <div
          ref={pillPresenceRef}
          className="assistant-pill-presence relative flex items-center"
          data-assistant-footer-phase={assistant.open ? pillFooterPhase : undefined}
          data-horizontal-direction={voiceHorizontalDirection}
          style={{
            "--assistant-pill-retreat-duration": `${ASSISTANT_FOOTER_TRANSITION_TIMING.pillRetreatMs}ms`,
            "--assistant-pill-entrance-duration": `${ASSISTANT_FOOTER_TRANSITION_TIMING.pillEntranceMs}ms`,
          }}
          onFocusCapture={(event) => {
            // Focusing the idle trigger opens its reading surface in this event.
            if (
              !readingSurfaceActive &&
              (anyPanelMounted || !event?.target?.closest(".pill-tooltip-anchor"))
            )
              return;
            const alreadyFocused = pillFocusedRef.current;
            pillFocusedRef.current = true;
            setIsPillFocused(true);
            if (cancelled && !pillHoveredRef.current && !alreadyFocused) pauseUndo();
            setWindowInteractivity(true);
          }}
          onBlurCapture={(event) => {
            if (!pillFocusedRef.current || event.currentTarget.contains(event.relatedTarget))
              return;
            pillFocusedRef.current = false;
            setIsPillFocused(false);
            if (cancelled && !pillHoveredRef.current) resumeUndo();
            if (!pillHoveredRef.current && !isCommandMenuOpen && !anyPanelMounted) {
              setWindowInteractivity(false);
            }
          }}
          onMouseEnter={() => {
            // Track the real pointer even while a panel owns input. A hold
            // opening under it must pause without waiting for another enter.
            pillHoveredRef.current = true;
            if (!pillIsInteractive) return;
            setIsHovered(true);
            if (cancelled && !pillFocusedRef.current) pauseUndo();
            setWindowInteractivity(true);
          }}
          onMouseLeave={() => {
            pillHoveredRef.current = false;
            setIsHovered(false);
            if (cancelled && !pillFocusedRef.current) resumeUndo();
            if (!pillIsInteractive) return;
            if (!pillFocusedRef.current && !isCommandMenuOpen && !assistant.mounted) {
              setWindowInteractivity(false);
            }
          }}
        >
          <PillTooltip
            content={canReopenLiveTranscript ? t("transcriptionPreview.label") : micTooltip}
            disabled={
              anyPanelMounted ||
              isCommandMenuOpen ||
              Boolean(visiblePillCaption) ||
              condensed.length > 0
            }
            elementRef={pillCaptionRef}
            onVisibilityChange={setIsPillTooltipVisible}
            align={panelStartPosition === "center" ? "center" : voiceHorizontalDirection}
          >
            <VoicePill
              ref={buttonRef}
              variant={anyPanelOpen ? "panel" : "floating"}
              state={
                commonPillState === "thinking" &&
                agentModeActive &&
                !assistant.thinking &&
                assistant.busy
                  ? "idle"
                  : commonPillState
              }
              label={
                pillStage === "meeting" ? (
                  <MeetingCapsule
                    presence={meetingRecording}
                    now={meetingNow}
                    onStop={() =>
                      void window.electronAPI?.requestStopMeetingRecording?.(
                        meetingRecording.sessionId
                      )
                    }
                  />
                ) : panelOwnsStage ? undefined : (
                  stageLabel
                )
              }
              meetingInterrupted={
                pillStage === "meeting" && Boolean(meetingRecording?.interruption)
              }
              aria-keyshortcuts={pillStage === "cancelled" && undoHotkey.held ? "Alt+Z" : undefined}
              locality={pillLocality}
              countdown={
                pillStage === "cancelled" && cancelHold
                  ? { ...cancelHold, paused: cancelled.paused }
                  : null
              }
              clock={<RecordingClock startedAt={recordingStartedAt} />}
              onStop={pillRecordingControls ? () => void stopRecording() : undefined}
              stopLabel={t("capture.stopRecording")}
              expanded={!anyPanelOpen && isCompactPill}
              collapseToLogo={
                listeningEntrance.collapseToLogo || assistantFooter.collapsePillToLogo
              }
              waveformVisible={listeningEntrance.waveformVisible}
              waveformOnlyWhileRecording={anyPanelMounted}
              integratedWithPanel={liveTranscript.open}
              liquidFused={cancelSkinActive}
              agentMode={agentModeActive}
              agentPhase={agentAnswering ? "answering" : undefined}
              showExpandChevron={canReopenLiveTranscript && isHovered}
              getAudioLevel={getAudioLevel}
              isDragging={isDragging}
              horizontalDirection={voiceHorizontalDirection}
              role={
                pillStage === "meeting" || pillRecordingControls
                  ? "group"
                  : pillIsInteractive
                    ? "button"
                    : "status"
              }
              tabIndex={pillIsInteractive ? 0 : undefined}
              aria-label={
                pillStage === "meeting"
                  ? t("meetingRecorder.groupAria")
                  : (stageLabel ??
                    (canReopenLiveTranscript
                      ? t("transcriptionPreview.label")
                      : assistant.mounted
                        ? t("settingsPage.agentConfig.title")
                        : liveTranscript.mounted
                          ? t("transcriptionPreview.label")
                          : micTooltipLabel))
              }
              onMouseDown={(e) => {
                if (anyPanelMounted) {
                  setHasDragged(false);
                  return;
                }
                setIsCommandMenuOpen(false);
                setDragStartPos({ x: e.clientX, y: e.clientY });
                setHasDragged(false);
                handleMouseDown(e);
              }}
              onMouseMove={(e) => {
                if (anyPanelMounted) return;
                if (dragStartPos && !hasDragged) {
                  const distance = Math.sqrt(
                    Math.pow(e.clientX - dragStartPos.x, 2) +
                      Math.pow(e.clientY - dragStartPos.y, 2)
                  );
                  if (distance > 5) {
                    // 5px threshold for drag
                    setHasDragged(true);
                  }
                }
              }}
              onMouseUp={(e) => {
                if (anyPanelMounted) return;
                handleMouseUp(e);
                setDragStartPos(null);
              }}
              onClick={(e) => {
                activateVoicePill();
                e.preventDefault();
              }}
              onKeyDown={(event) => {
                if (
                  event.target !== event.currentTarget ||
                  event.repeat ||
                  !isVoicePillActivationKey(event.key)
                )
                  return;
                event.preventDefault();
                activateVoicePill();
              }}
              onContextMenu={(e) => {
                if (anyPanelMounted) return;
                e.preventDefault();
                if (!hasDragged) {
                  setWindowInteractivity(true);
                  setIsCommandMenuOpen((prev) => !prev);
                }
              }}
            />
          </PillTooltip>
          {pillStage === "cancelled" && undoHotkey.held ? (
            <kbd className="pill-undo-shortcut" dir="ltr" aria-hidden="true">
              {getCachedPlatform() === "darwin" ? "⌥Z" : "Alt+Z"}
            </kbd>
          ) : null}
          {visiblePillCaption ? (
            <PillCaption
              elementRef={pillCaptionRef}
              horizontalDirection={voiceHorizontalDirection}
              gapPx={!pillCaption && agentCaption && agentOrbitVisible ? 14 : 8}
            >
              {visiblePillCaption}
            </PillCaption>
          ) : condensed.length > 0 ? (
            <PillCaption elementRef={pillCaptionRef} horizontalDirection={voiceHorizontalDirection}>
              <CondensationWords words={condensed} />
            </PillCaption>
          ) : null}
          <LiquidCancelButton
            visible={voicePillInteraction.cancelVisible}
            fused={cancelFused}
            pillWidth={cancelPillFootprint.width}
            pillHeight={cancelPillFootprint.height}
            pillState={commonPillState}
            ariaLabel={
              isRecording ? t("app.buttons.cancelRecording") : t("app.buttons.cancelProcessing")
            }
            onCancel={() => {
              if (isRecording) cancelRecording();
              else cancelProcessing();
            }}
            onFusedSkinChange={setCancelSkinActive}
          />
          {!anyPanelMounted && isCommandMenuOpen && (
            <PillCommandMenu
              buttonRef={buttonRef}
              isRecording={isRecording}
              agentAllowed={true}
              meetingAllowed={true}
              isHovered={isHovered}
              setWindowInteractivity={setWindowInteractivity}
              onToggleListening={() => {
                toggleListening();
              }}
              onAskAssistant={() => {
                setIsCommandMenuOpen(false);
                void openAssistantPanel();
              }}
              onStartMeeting={() => {
                setIsCommandMenuOpen(false);
                void window.electronAPI?.startManualMeeting?.();
              }}
              onHide={() => {
                setIsCommandMenuOpen(false);
                setWindowInteractivity(false);
                handleClose();
              }}
              onClose={() => setIsCommandMenuOpen(false)}
              hint={isRecording ? undefined : startHint}
            />
          )}
        </div>
      </div>

      <VoiceModePanelCore
        mode={activeVoicePanelMode}
        open={activeVoicePanel.open}
        closing={activeVoicePanelMode === "assistant" && assistant.closing}
        stage={
          activeVoicePanelMode === "live-transcript" ? liveTranscriptEntrance.coreStage : "content"
        }
        horizontalDirection={voiceHorizontalDirection}
        label={activeVoicePanelLabel}
        measurementRevision={
          activeVoicePanelMode === "live-transcript" ? liveTranscript.measurementText : null
        }
        onPreferredHeightChange={liveTranscript.requestHeight}
        onClosingFadeComplete={assistant.completeContentFade}
      >
        {activeVoicePanelMode === "assistant" && assistant.mounted && (
          <AssistantPanel
            pendingCommand={assistant.pendingCommand}
            onCommandConsumed={assistant.handleCommandConsumed}
            onCommandDiscarded={assistant.handleCommandDiscarded}
            onCommandSettled={assistant.handleCommandSettled}
            onCommandResponse={assistant.handleCommandResponse}
            onCommandResponseCancelled={assistant.handleCommandResponseCancelled}
            initialConversationId={assistant.conversationId}
            onConversationIdChange={assistant.setConversationId}
            voiceState={assistantVoiceState}
            thinking={assistant.thinking && assistant.open}
            open={assistant.open}
            footerPhase={assistant.footerPhase}
            horizontalDirection={voiceHorizontalDirection}
            onClose={assistant.handleClose}
            onBusyChange={assistant.setBusy}
            onAdmissionPresentation={assistant.handleTypedAdmission}
            onAdmissionResponse={assistant.handleTypedResponse}
            onResponseReadyChange={assistant.setResponseReady}
            onResponseContent={assistant.handleResponseContent}
            onConversationReset={assistant.handleConversationReset}
            onSelectionContextChange={assistant.handleSelectionContextChange}
          />
        )}

        {activeVoicePanelMode !== "assistant" && liveTranscript.mounted && (
          <LiveTranscriptPanel
            text={liveTranscript.text}
            measurementText={liveTranscript.measurementText}
            micUnavailable={micState === "unavailable"}
            phase={liveTranscript.phase}
            recording={isRecording && !isAssistantVoice}
            processingStage={processingStage}
            recordingStartedAt={recordingStartedAt}
            session={pillSession}
            onStop={() => void stopRecording()}
            controlsVisible={liveTranscriptEntrance.controlsVisible}
            contentVisible={liveTranscriptEntrance.contentVisible}
            onCollapse={() => liveTranscript.close({ suppress: true })}
            onHoldChange={liveTranscript.holdFinal}
          />
        )}
      </VoiceModePanelCore>
      <NoticeStack
        placement="pill"
        horizontalDirection={voiceHorizontalDirection}
        primaryHotkeyLabel={
          noticeHotkey.held ? (getCachedPlatform() === "darwin" ? "⌥↵" : "Alt+Enter") : null
        }
      />
    </div>
  );
}
