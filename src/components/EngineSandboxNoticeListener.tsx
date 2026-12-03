import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { notify } from "./ui/notices";
import { isDictationPanelWindow } from "../utils/windowContext";
import type { EngineSandboxNotice } from "../types/electron";

/**
 * Tells the user a local engine was started outside its macOS sandbox. Main
 * keeps one notice per engine for the run and announces new ones; this shows
 * each engine once per window session, however it arrives.
 */
export default function EngineSandboxNoticeListener() {
  const { t } = useTranslation();
  const shown = useRef(new Set<string>());

  useEffect(() => {
    // Only the control panel shows it; the dictation panel is transient.
    if (isDictationPanelWindow()) return;
    let cancelled = false;
    const show = (notice: EngineSandboxNotice) => {
      if (cancelled || !notice?.engine || shown.current.has(notice.engine)) return;
      shown.current.add(notice.engine);
      notify({
        title: t("app.toasts.engineSandboxUnprotected.title", { engine: notice.engine }),
        body: t("app.toasts.engineSandboxUnprotected.description"),
        kind: "notice",
        persistent: true,
      });
    };
    // Subscribe before reading, so a notice announced in between is not missed.
    const unsubscribe = window.electronAPI?.onEngineSandboxUnprotected?.(show);
    window.electronAPI
      ?.getEngineSandboxNotices?.()
      .then((notices) => notices?.forEach(show))
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [t]);

  return null;
}
