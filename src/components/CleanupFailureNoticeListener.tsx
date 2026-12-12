import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { writeClipboardText } from "../utils/writeClipboardText";
import { notify, type NoticeInput } from "./ui/notices";
import { buildCleanupFailureNotice, CLEANUP_FAILURE_NOTICE_ID } from "./voiceNotices";
import { retryDictationCleanup } from "../helpers/retryDictationCleanup";
import { useResolvedRoute } from "../lib/routes";
import { consumeCleanupFailures, useCleanupFailureStore } from "../stores/cleanupFailureStore";
import { isDictationPanelWindow } from "../utils/windowContext";

/**
 * Tells the user AI cleanup failed for their dictation,
 * keeping the original words on screen until they are dismissed.
 */
export default function CleanupFailureNoticeListener() {
  const { t } = useTranslation();
  const cleanupRoute = useResolvedRoute("dictationCleanup");

  const pending = useCleanupFailureStore((s) => s.pending);

  useEffect(() => {
    if (pending === 0) return;
    const state = useCleanupFailureStore.getState();
    const failure = state.lastFailure ?? { message: state.lastMessage };
    // Draining first keeps a re-run of this effect from toasting the same failure twice.
    if (consumeCleanupFailures() === 0) return;
    // The panel may already be hidden after dictation; surface it so the toast is seen.
    if (isDictationPanelWindow()) {
      window.electronAPI?.showDictationPanel?.();
    }
    // Keep the failed operation, never a closure that reads the next recording.
    const operation = failure.retryCleanup;
    const rawText = failure.rawText;
    const copyCommand = failure.copyCommand;
    let shownId = CLEANUP_FAILURE_NOTICE_ID;
    const card: NoticeInput = buildCleanupFailureNotice(failure, t, {
      retry: async () => {
        if (!rawText) return;
        await retryDictationCleanup(rawText, {
          processText: operation,
          // Without paste or a changed clipboard, this may be the only copy.
          onUnchanged:
            failure.pasted === false
              ? (title: string) =>
                  notify({ id: shownId, kind: "alert", title, words: rawText, tone: "warning" })
              : undefined,
          // A failed retry explains itself on this same card, which keeps the
          // original words and Retry with the same captured operation.
          notify: (input: NoticeInput) =>
            input.id === "cleanup-recovery" && card.kind === "alert"
              ? notify({ ...card, id: shownId, title: input.title, body: input.body })
              : notify(input),
        });
      },
      openSettings: () => void window.electronAPI?.openSettingsAt?.(cleanupRoute.settingsPath),
      copyCommand: async () => {
        if (!copyCommand) return;
        const copied = await writeClipboardText(copyCommand);
        notify({
          id: "cleanup-command-copy",
          kind: copied ? "receipt" : "alert",
          title: t(copied ? "notices.wordsCard.copied" : "notices.wordsCard.copyFailed"),
          ...(!copied ? { body: t("notices.wordsCard.copyFailedHint") } : {}),
        });
      },
    });
    shownId = notify(card);
  }, [pending, t, cleanupRoute.settingsPath]);

  return null;
}
