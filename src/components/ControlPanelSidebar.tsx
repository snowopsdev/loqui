import { useTranslation } from "react-i18next";
import { Search, Settings } from "./icons";
import { LoquiBrand } from "./LoquiBrand";
import { Tooltip } from "./ui/tooltip";
import { cn } from "./lib/utils";
import { MicStatusCard, CaptureRail } from "./MicStatusCard";
import SpacesTree from "./notes/SpacesTree";
import { useControlPanelNavItems, type ControlPanelView } from "./controlPanelNav";
import { useWorkspaceNavigation } from "./workspaceNavigation";
import { useLiveClock, type CaptureStatusModel } from "../hooks/useCaptureStatus";
import { useCreateNote } from "../hooks/useCreateNote";
import { useHotkey } from "../hooks/useHotkey";
import { useNoteTreeActions } from "../hooks/useNoteTreeActions";
import { useRecentNotes } from "../hooks/useRecentNotes";
import { ROUTE_IDS, useResolvedRoutes } from "../lib/routes";
import { captureRouteIds } from "../lib/captureStatus";
import { shortcutHint } from "../lib/workspaceShortcuts";
import type { SidebarMode } from "../lib/sidebarMode";
import { formatHotkeyLabel, parseHotkeyList } from "../utils/hotkeys";
import { getCachedPlatform } from "../utils/platform";

interface Props {
  mode: SidebarMode;
  capture: CaptureStatusModel;
  activeView: ControlPanelView;
  onViewChange: (view: ControlPanelView) => void;
  onOpenSettings: (section?: string) => void;
  /** Opens the command search; the same palette as ⌘K / Ctrl+K. */
  onOpenSearch: () => void;
}

const RECENT_LIMIT = 4;

export default function ControlPanelSidebar({
  mode,
  capture,
  activeView,
  onViewChange,
  onOpenSettings,
  onOpenSearch,
}: Props) {
  const { t } = useTranslation();
  const platform = getCachedPlatform();
  const isMac = platform === "darwin";
  const rail = mode === "rail";
  const navItems = useControlPanelNavItems();
  const navigation = useWorkspaceNavigation();
  // Lifecycle selects the configured route category. During active capture,
  // MicStatusCard labels this configuration as Next capture (R2).
  const routes = useResolvedRoutes();
  const ids = captureRouteIds(capture);
  const routeFor = (id: (typeof ROUTE_IDS)[number]) => routes[ROUTE_IDS.indexOf(id)];
  const route = routeFor(ids.speech);
  const textRoute = ids.text ? routeFor(ids.text) : null;
  const { hotkey } = useHotkey();
  const treeActions = useNoteTreeActions();
  const { createNoteIn } = useCreateNote();
  const recent = useRecentNotes(RECENT_LIMIT);
  const now = useLiveClock(capture.kind === "listening");

  // Rail items share one shape: a 40px square in the rail, a full-width row
  // when expanded. Colours come from .margin-rail-item (margin-workspace.css).
  const itemClass = cn(
    "margin-rail-item relative flex h-10 items-center gap-2.5 rounded-lg text-ui",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    rail ? "mx-auto w-10 justify-center" : "w-full px-2.5"
  );

  const row = (item: (typeof navItems)[number]) => {
    const isActive = activeView === item.id;
    const Icon = item.icon;
    const hint = item.shortcut ? ` ${shortcutHint(item.shortcut, platform)}` : "";
    return (
      <Tooltip key={item.id} content={`${item.label}${hint}`}>
        <button
          type="button"
          onClick={() => onViewChange(item.id)}
          aria-current={isActive ? "page" : undefined}
          aria-label={rail ? item.label : undefined}
          className={itemClass}
        >
          <span
            aria-hidden
            className={cn(
              "absolute start-0 top-2 bottom-2 w-0.5 rounded-full bg-nav-marker opacity-0 transition-opacity duration-(--motion-fast) ease-(--motion-ease-std)",
              isActive && "opacity-100"
            )}
          />
          <Icon size={18} />
          {!rail && <span className="margin-rail-label truncate">{item.label}</span>}
        </button>
      </Tooltip>
    );
  };

  const searchLabel = t("commandSearch.title");

  const section = (labelKey: string, children: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      {!rail && (
        <div className="margin-rail-label px-2.5 pb-1 text-caption font-semibold text-muted-foreground">
          {t(labelKey)}
        </div>
      )}
      {children}
    </div>
  );

  return (
    // `dark` scopes the dark tokens to the rail in both themes, so the tree,
    // mic card and wordmark read correctly on the dark surface.
    <div
      data-sidebar-mode={mode}
      className="margin-rail dark relative flex h-full flex-col"
      style={{ width: "100%" }}
    >
      {/* Drag strip: the same height as the header, taller under macOS traffic lights.
          The mark is decorative artwork, so the whole strip still drags the window. */}
      <div
        className={cn(
          "flex shrink-0 items-end gap-2 pb-2",
          rail ? "justify-center" : "px-3",
          isMac ? "h-20" : "h-12"
        )}
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      >
        {rail ? (
          <LoquiBrand variant="mark" size={28} />
        ) : (
          <LoquiBrand variant="wordmark" className="margin-rail-label" />
        )}
      </div>

      <nav
        aria-label={t("sidebar.navigation")}
        className="scrollbar-hidden flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pt-1"
      >
        <div className="flex flex-col gap-1">
          <Tooltip content={`${searchLabel} ${shortcutHint("openSearch", platform)}`}>
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label={rail ? searchLabel : undefined}
              aria-haspopup="dialog"
              aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
              data-rail-action="search"
              className={itemClass}
            >
              <Search size={18} />
              {!rail && <span className="margin-rail-label truncate">{searchLabel}</span>}
            </button>
          </Tooltip>
          {navItems.filter((i) => i.section === "primary").map(row)}
        </div>

        {!rail &&
          section(
            "sidebar.sections.spaces",
            <SpacesTree
              onOpenNote={navigation.openNote}
              onDeleteNote={treeActions.onDeleteNote}
              onMoveNote={treeActions.onMoveNote}
              onCreateFolderAndMove={treeActions.onCreateFolderAndMove}
              onNewNote={(spaceId, folderId) => {
                void createNoteIn(spaceId, folderId);
                onViewChange("personal-notes");
              }}
              onNavigate={() => onViewChange("personal-notes")}
            />
          )}

        {!rail &&
          recent.length > 0 &&
          section(
            "sidebar.sections.recent",
            recent.map((note) => (
              <button
                key={note.id}
                type="button"
                onClick={() => navigation.openNote(note.id)}
                className="margin-rail-item margin-rail-label h-8 truncate rounded-md px-2.5 text-start text-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span dir="auto">{note.title || t("notes.list.untitledNote")}</span>
              </button>
            ))
          )}

        {section(
          "sidebar.sections.voice",
          <div className="flex flex-col gap-1">
            {navItems.filter((i) => i.section === "voice").map(row)}
          </div>
        )}
      </nav>

      {/* Anchored footer: mic status, then Settings at the bottom edge. */}
      <div className="flex shrink-0 flex-col gap-1 px-2 pt-2 pb-3">
        <MicStatusCard
          status={capture}
          now={now}
          hotkeyLabel={formatHotkeyLabel(parseHotkeyList(hotkey)[0])}
          role={ids.role}
          route={route}
          textRoute={textRoute}
          compact={rail}
          onOpenSettings={() => onOpenSettings(route.settingsPath)}
        />
        <Tooltip content={`${t("sidebar.settings")} ${shortcutHint("openSettings", platform)}`}>
          <button
            type="button"
            onClick={() => onOpenSettings()}
            aria-label={rail ? t("sidebar.settings") : undefined}
            aria-haspopup="dialog"
            data-rail-action="settings"
            className={itemClass}
          >
            <Settings size={18} />
            {!rail && <span className="margin-rail-label truncate">{t("sidebar.settings")}</span>}
          </button>
        </Tooltip>
      </div>

      <CaptureRail status={capture} readLevel={capture.readLevel} />
    </div>
  );
}
