import { create } from "zustand";
import { useTranslation } from "react-i18next";
import { ArchiveRestore, Copy, FileText, FolderOpen, RotateCcw, Trash2 } from "../icons";
import type {
  TranscriptionItem as TranscriptionItemType,
  TranscriptionErrorCode,
} from "../../types/electron";
import { getCachedPlatform } from "../../utils/platform";
import { formatMmSs } from "../../utils/formatDuration";
import { parseDbTimestamp } from "../../lib/homeFeed";

// One source for what a dictation can do, shared by the Home row and the
// Home margin, so both surfaces offer the same real actions with the same labels.

const platform = getCachedPlatform();

export function getShowInFolderKey(): string {
  if (platform === "win32") return "controlPanel.history.showInFolderWindows";
  if (platform === "linux") return "controlPanel.history.showInFolderLinux";
  return "controlPanel.history.showInFolder";
}

export interface TranscriptionActionHandlers {
  onCopy: (text: string) => void;
  onDelete: (id: number) => void;
  onShowAudioInFolder?: (id: number) => void;
  onRetryTranscription?: (id: number, options?: { isRecover?: boolean }) => Promise<void>;
  onOpenSettings?: () => void;
}

export interface TranscriptionMenuAction {
  key: "recover" | "retry" | "raw" | "folder" | "delete";
  icon: typeof Copy;
  label: string;
  onSelect: () => void;
  destructive?: boolean;
}

export function transcriptionState(item: TranscriptionItemType) {
  const isFailed = item.status === "failed";
  const isDiscarded = item.status === "discarded";
  const errorCode = item.error_code as TranscriptionErrorCode;
  return {
    isFailed,
    isDiscarded,
    isTranscribed: !isFailed && !isDiscarded,
    hasAudio: item.has_audio === 1,
    rawText: item.raw_text,
    isConfigError:
      errorCode === "API_KEY_MISSING" ||
      errorCode === "INVALID_KEY" ||
      errorCode === "MODEL_NOT_AVAILABLE" ||
      errorCode === "CUSTOM_ENDPOINT_INVALID",
    isLimitError: errorCode === "LIMIT_REACHED",
    isOfflineError: errorCode === "OFFLINE",
    discardedDuration:
      item.audio_duration_ms && item.audio_duration_ms > 0
        ? formatMmSs(Math.round(item.audio_duration_ms / 1000))
        : null,
  };
}

// The row and the preview can both start a retry, and either can unmount mid-request.
const useRetries = create<ReadonlySet<number>>(() => new Set<number>());

export function useTranscriptionActions(
  item: TranscriptionItemType,
  handlers: TranscriptionActionHandlers,
  options: { onToggleRaw?: () => void } = {}
) {
  const { t } = useTranslation();
  const isRetrying = useRetries((pending) => pending.has(item.id));
  const state = transcriptionState(item);

  const retry = async () => {
    if (!handlers.onRetryTranscription || useRetries.getState().has(item.id)) return;
    useRetries.setState((pending) => new Set(pending).add(item.id), true);
    try {
      await handlers.onRetryTranscription(item.id, { isRecover: state.isDiscarded });
    } finally {
      useRetries.setState((pending) => {
        const next = new Set(pending);
        next.delete(item.id);
        return next;
      }, true);
    }
  };

  const retryLabel = t(
    item.route_kind === "translation"
      ? "controlPanel.history.retryTranslationMode"
      : "controlPanel.history.retryTranscription"
  );

  const candidates: (TranscriptionMenuAction | false)[] = [
    state.isDiscarded &&
      state.hasAudio && {
        key: "recover",
        icon: ArchiveRestore,
        label: t("controlPanel.history.discarded.recover"),
        onSelect: retry,
      },
    !state.isDiscarded &&
      state.hasAudio && { key: "retry", icon: RotateCcw, label: retryLabel, onSelect: retry },
    state.isTranscribed &&
      state.rawText !== null &&
      options.onToggleRaw !== undefined && {
        key: "raw",
        icon: FileText,
        label: t("controlPanel.history.viewRawTranscript"),
        onSelect: options.onToggleRaw,
      },
    state.hasAudio && {
      key: "folder",
      icon: FolderOpen,
      label: t(getShowInFolderKey()),
      onSelect: () => handlers.onShowAudioInFolder?.(item.id),
    },
    {
      key: "delete",
      icon: Trash2,
      label: t("controlPanel.history.deleteItem"),
      onSelect: () => handlers.onDelete(item.id),
      destructive: true,
    },
  ];
  const menuActions = candidates.filter(
    (action): action is TranscriptionMenuAction => action !== false
  );
  return { state, isRetrying, retry, retryLabel, menuActions };
}

export function formatRowTime(timestamp: string, locale: string): string {
  const date = new Date(parseDbTimestamp(timestamp));
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}
