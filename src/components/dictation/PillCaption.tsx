import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

// Matches the bottom offset of .pill-caption in dictation-panel.css.
const CAPTION_GAP_PX = 8;

export function PillCaption({
  children,
  horizontalDirection,
  elementRef,
  role = "status",
  className,
}: {
  children: ReactNode;
  horizontalDirection: "left" | "right" | "center";
  elementRef?: RefObject<HTMLDivElement | null>;
  /** Tooltip reuses the same bounded reading surface without live announcements. */
  role?: "status" | "tooltip";
  className?: string;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const captionRef = elementRef ?? ownRef;
  useLayoutEffect(() => {
    const element = captionRef.current;
    if (!element) return;
    // The sampler below runs while a caption is up; write only real changes so
    // a resting caption costs reads, not style invalidations.
    let placed = "";
    const fit = () => {
      const anchor = element.parentElement?.getBoundingClientRect();
      if (!anchor) return;
      const width = element.getBoundingClientRect().width;
      const preferred =
        horizontalDirection === "left"
          ? anchor.x
          : horizontalDirection === "center"
            ? anchor.x + (anchor.width - width) / 2
            : anchor.x + anchor.width - width;
      const left = `${Math.max(12, Math.min(preferred, window.innerWidth - 12 - width)) - anchor.x}px`;
      const maxHeight = `${Math.max(0, anchor.y - CAPTION_GAP_PX - 12)}px`;
      if (placed === `${left} ${maxHeight}`) return;
      placed = `${left} ${maxHeight}`;
      element.style.left = left;
      element.style.right = "auto";
      element.style.maxHeight = maxHeight;
    };
    fit();
    // Track actual moving dock/footprint geometry, including CSS travel during
    // panel return. This bounded functional sampling exists only with a caption.
    const timer = setInterval(fit, 50);
    window.addEventListener("resize", fit);
    return () => {
      clearInterval(timer);
      window.removeEventListener("resize", fit);
    };
  }, [captionRef, horizontalDirection, children]);
  return (
    <div
      ref={captionRef}
      className={`pill-caption${className ? ` ${className}` : ""}`}
      tabIndex={0}
      data-direction={horizontalDirection}
      role={role}
      aria-live={role === "status" ? "polite" : undefined}
    >
      {children}
    </div>
  );
}
