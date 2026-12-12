import React, { Fragment } from "react";
import type { SidebarMode } from "../lib/sidebarMode";
import { shortcutHint } from "../lib/workspaceShortcuts";
import { useTranslation } from "react-i18next";
import { ChevronLeft, PanelLeftClose, PanelLeftOpen } from "./icons";
import { Button } from "./ui/button";
import WindowControls from "./WindowControls";
import { cn } from "./lib/utils";
import { getCachedPlatform } from "../utils/platform";

const platform = getCachedPlatform();

// Controls inside the drag region must opt out or the click starts a window drag.
const noDragStyle = { WebkitAppRegion: "no-drag" } as React.CSSProperties;

const toggleIconClass =
  "text-muted-foreground group-hover:text-foreground transition-colors duration-(--motion-fast) ease-(--motion-ease-std) rtl:scale-x-[-1]";

interface ControlPanelTopBarProps {
  breadcrumb: string[];
  /**
   * Makes an ancestor crumb a real control. Called with the crumb's index; the
   * current page (the last crumb) is never a control. Omit, or return false
   * from `canSelectCrumb`, to keep a crumb as plain text.
   */
  onSelectCrumb?: (index: number) => void;
  canSelectCrumb?: (index: number) => boolean;
  sidebarMode: SidebarMode;
  onToggleSidebar: () => void;
  /** Meeting mode or a narrow window with an open note: sidebar hidden, back button shown. */
  isSidePanelLayout: boolean;
  onExitSidePanel: () => void;
  /** Global actions; hidden in the side-panel layout. */
  actions?: React.ReactNode;
  /** Live status (the meeting recording pill); stays in every layout. */
  status?: React.ReactNode;
}

// Loqui Margin: one slim hairline header over the paper. Search moved to the
// rail and ⌘K / Ctrl+K, so the bar holds only the path, live status, capture
// and the window controls.
export default function ControlPanelTopBar({
  breadcrumb,
  onSelectCrumb,
  canSelectCrumb,
  sidebarMode,
  onToggleSidebar,
  isSidePanelLayout,
  onExitSidePanel,
  actions,
  status,
}: ControlPanelTopBarProps) {
  const { t } = useTranslation();
  // With the sidebar out of the way the container's start edge sits under the
  // macOS traffic lights, so the leading controls shift past them.
  const clearTrafficLights = platform === "darwin" && sidebarMode !== "expanded";
  const toggleLabel = `${t(sidebarMode === "expanded" ? "sidebar.collapse" : "sidebar.expand")} ${shortcutHint("toggleSidebar", platform)}`;

  return (
    <header
      className={cn(
        // The title column keeps at least 120px. The trailing column sizes to its
        // content first; when space runs out only an inline status such as the
        // meeting pill gives way (its title wraps anywhere, clamped to one line,
        // so its min-content is small). Actions and window controls never shrink.
        "margin-topbar grid h-12 shrink-0 grid-cols-[minmax(120px,1fr)_auto] items-center gap-4 px-3",
        "transition-[padding] duration-(--motion-base) ease-(--motion-ease-std) motion-reduce:transition-none",
        clearTrafficLights && (sidebarMode === "rail" ? "ltr:ps-5" : "ltr:ps-[76px]")
      )}
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {isSidePanelLayout ? (
          <Button
            variant="outline-flat"
            size="sm"
            onClick={onExitSidePanel}
            className="h-7 gap-1 px-2.5 ps-1.5"
            data-no-window-drag=""
            style={noDragStyle}
          >
            <ChevronLeft size={14} strokeWidth={1.8} className="rtl:rotate-180" />
            {t("controlPanel.backToNotes")}
          </Button>
        ) : (
          <>
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label={toggleLabel}
              aria-expanded={sidebarMode === "expanded"}
              title={toggleLabel}
              data-no-window-drag=""
              style={noDragStyle}
              className="group relative z-40 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg outline-none transition-colors duration-(--motion-fast) ease-(--motion-ease-std) motion-reduce:transition-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/5"
            >
              {sidebarMode !== "expanded" ? (
                <PanelLeftOpen size={16} className={toggleIconClass} />
              ) : (
                <PanelLeftClose size={16} className={toggleIconClass} />
              )}
            </button>
            <nav
              aria-label={t("controlPanel.breadcrumb")}
              className="flex min-w-0 items-center gap-1.5"
            >
              {breadcrumb.slice(0, -1).map((crumb, index) => (
                <Fragment key={`${index}-${crumb}`}>
                  {onSelectCrumb && (canSelectCrumb?.(index) ?? true) ? (
                    <button
                      type="button"
                      dir="auto"
                      onClick={() => onSelectCrumb(index)}
                      data-no-window-drag=""
                      style={noDragStyle}
                      className="margin-crumb max-w-40 truncate text-ui text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {crumb}
                    </button>
                  ) : (
                    <span dir="auto" className="max-w-40 truncate text-ui text-muted-foreground">
                      {crumb}
                    </span>
                  )}
                  <span aria-hidden className="text-ui text-muted-foreground">
                    /
                  </span>
                </Fragment>
              ))}
              <h1
                dir="auto"
                aria-current="page"
                className="truncate text-ui! font-semibold! leading-none! tracking-normal! text-foreground"
              >
                {breadcrumb.at(-1)}
              </h1>
            </nav>
          </>
        )}
      </div>

      {/* No min-w-0 here: the auto column's floor is this group's min-content, so
          actions and window controls keep their size and only the status narrows. */}
      <div className="flex items-center justify-end gap-2">
        {status && (
          // empty:hidden: the pill renders nothing while no meeting records.
          <div
            data-no-window-drag=""
            style={noDragStyle}
            className="flex min-w-0 items-center empty:hidden"
          >
            {status}
          </div>
        )}
        {!isSidePanelLayout && actions && (
          <div data-no-window-drag="" style={noDragStyle} className="flex shrink-0 items-center">
            {actions}
          </div>
        )}
        {platform !== "darwin" && (
          <div data-no-window-drag="" style={noDragStyle} className="ms-auto shrink-0">
            <WindowControls />
          </div>
        )}
      </div>
    </header>
  );
}
