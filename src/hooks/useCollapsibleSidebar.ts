import { useCallback, useState } from "react";
import { useMeetingRecordingStore } from "../stores/meetingRecordingStore";
import { nextSidebarPreference, resolveSidebarMode, type SidebarMode } from "../lib/sidebarMode";

export const SIDEBAR_COLLAPSED_KEY = "sidebarCollapsed";

/**
 * Loqui Margin opens on the compact rail. A fresh install has no stored value
 * and starts collapsed; an explicit "true" or "false" the user already chose
 * is kept. Storage that is missing or throws falls back to the rail.
 */
export function readSidebarCollapsed(
  storage: Pick<Storage, "getItem"> | null | undefined
): boolean {
  try {
    const stored = storage?.getItem(SIDEBAR_COLLAPSED_KEY);
    if (stored === "false") return false;
    return true;
  } catch {
    return true;
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    safeLocalStorage()?.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
  } catch {
    // Not persisted; the in-memory preference still applies this session.
  }
}

export function useCollapsibleSidebar(sidePanelLayout: boolean): {
  mode: SidebarMode;
  toggle: () => void;
} {
  const windowWidth = useMeetingRecordingStore((s) => s.windowWidth);
  const [pref, setPref] = useState(() => ({
    userCollapsed: readSidebarCollapsed(safeLocalStorage()),
    narrowExpanded: false,
  }));
  const mode = resolveSidebarMode({ ...pref, windowWidth, sidePanelLayout });
  const toggle = useCallback(() => {
    setPref((current) => {
      const next = nextSidebarPreference({ ...current, windowWidth });
      writeSidebarCollapsed(next.userCollapsed);
      return next;
    });
  }, [windowWidth]);
  return { mode, toggle };
}
