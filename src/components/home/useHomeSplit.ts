import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * Home's own width, not the window's: the sidebar and side-panel layouts
 * change it. At this width the list and its margin each keep a readable
 * measure. ReadyStrip's next-meeting chip hides at the same width, because
 * the margin then lists Coming up.
 */
export const HOME_SPLIT_MIN_WIDTH = 880;

/** True while the element is wide enough for the list-and-margin split. */
export function useHomeSplit(ref: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Measure before paint so a wide window never flashes the narrow layout.
    const width = element.getBoundingClientRect?.().width ?? 0;
    setWide(width >= HOME_SPLIT_MIN_WIDTH);
    const Observer = typeof window !== "undefined" ? window.ResizeObserver : undefined;
    if (!Observer) return;
    const observer = new Observer((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setWide(entry.contentRect.width >= HOME_SPLIT_MIN_WIDTH);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return wide;
}
