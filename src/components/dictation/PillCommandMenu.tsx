import { useEffect, useRef } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";
import { VOICE_INK } from "./voiceInk";

interface PillCommandMenuProps {
  buttonRef: React.RefObject<HTMLDivElement | null>;
  isRecording: boolean;
  agentAllowed: boolean;
  meetingAllowed: boolean;
  isHovered: boolean;
  setWindowInteractivity: (capture: boolean) => void;
  onToggleListening: () => void;
  onAskAssistant: () => void;
  onStartMeeting: () => void;
  onHide: () => void;
  onClose: () => void;
  /** The start shortcut, shown inside the menu instead of a floating hint. */
  hint?: string;
}

const ITEM = "w-full px-3 py-2 text-start text-sm hover:bg-muted focus:bg-muted focus:outline-none";

/**
 * The pill's right-click command menu. Mounted only while open; clicking
 * outside it (and outside the pill button that anchors it) closes it.
 */
export function PillCommandMenu({
  buttonRef,
  isRecording,
  agentAllowed,
  meetingAllowed,
  isHovered,
  setWindowInteractivity,
  onToggleListening,
  onAskAssistant,
  onStartMeeting,
  onHide,
  onClose,
  hint,
}: PillCommandMenuProps): React.JSX.Element {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        onClose();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [buttonRef, onClose]);

  // Opening lands on the first visible command. Closing from the keyboard
  // hands focus back to the pill; a pointer choice leaves it alone.
  const keyboardRef = useRef(false);
  useEffect(() => {
    const pill = buttonRef.current;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => {
      if (keyboardRef.current) pill?.focus();
    };
  }, [buttonRef]);

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    keyboardRef.current = true;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    const index = items.indexOf(event.target as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? items[(index + 1) % items.length]
        : event.key === "ArrowUp"
          ? items[(index - 1 + items.length) % items.length]
          : event.key === "Home"
            ? items[0]
            : event.key === "End"
              ? items[items.length - 1]
              : null;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      onKeyDown={moveFocus}
      onPointerDown={() => {
        keyboardRef.current = false;
      }}
      className={`${VOICE_INK} absolute bottom-full end-0 mb-3 w-48 origin-bottom-right overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg backdrop-blur-sm animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-(--motion-fast) ease-(--motion-ease-enter) rtl:origin-bottom-left`}
      onMouseEnter={() => {
        setWindowInteractivity(true);
      }}
      onMouseLeave={() => {
        if (!isHovered) {
          setWindowInteractivity(false);
        }
      }}
    >
      <button role="menuitem" className={`${ITEM} font-medium`} onClick={onToggleListening}>
        {isRecording ? t("app.commandMenu.stopListening") : t("app.commandMenu.startListening")}
      </button>
      {/* Opening the Agent panel mid-recording would strand the capture with no
          surface (a translation recording becomes invisible AND un-stoppable:
          its hotkey is blocked while the panel is open and Escape belongs to the
          panel). Stop or finish the recording first. */}
      {agentAllowed && !isRecording && (
        <>
          <div role="separator" className="h-px bg-border" />
          <button role="menuitem" className={ITEM} onClick={onAskAssistant}>
            {t("app.commandMenu.askAssistant")}
          </button>
        </>
      )}
      {meetingAllowed && !isRecording && (
        <>
          <div role="separator" className="h-px bg-border" />
          <button role="menuitem" className={ITEM} onClick={onStartMeeting}>
            {t("app.commandMenu.startMeetingRecording")}
          </button>
        </>
      )}
      <div role="separator" className="h-px bg-border" />
      <button role="menuitem" className={ITEM} onClick={onHide}>
        {t("app.commandMenu.hideForNow")}
      </button>
      {hint ? (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground" dir="auto">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
