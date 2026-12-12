import { useWorkspaceActive } from "../hooks/useWorkspaceActive";
import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import "./commandSearch/marginSearch.css";
import { useTranslation } from "react-i18next";
import { useUiLocale } from "../hooks/useUiLocale";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search, FileText, Mic, Folder, MessageSquare, ChevronDown, Sparkles } from "./icons";
import { cn } from "./lib/utils";
import { useDismissGuard } from "./ui/useDismissGuard";
import { useDialogReturnFocus } from "./ui/dialogReturnFocus";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";
import type { NoteItem, FolderItem, SpaceItem, TranscriptionItem } from "../types/electron.js";
import { formatRelativeTime } from "../utils/dateFormatting";
import { defaultFolderDisplayName } from "./notes/shared";

import { useWorkspaceNavigation } from "./workspaceNavigation";
import { WORKSPACE_COMMANDS, type CommandDeps } from "./commandSearch/commands";
import {
  buildPaletteSections,
  resolvePaletteSelection,
  type PaletteRow,
} from "./commandSearch/paletteSections";
import { SearchPreview } from "./commandSearch/SearchPreview";
import { highlightSegments, type MatchRange } from "../lib/fuzzyMatch";
import { shortcutHint } from "../lib/workspaceShortcuts";
import { showHomeQuery } from "../stores/homeViewStore";
import { useSettingsStore } from "../stores/settingsStore";
import { resolveRoute, routeSnapshotFromSettings } from "../lib/routes";
import { useHotkey } from "../hooks/useHotkey";
import { formatHotkeyLabel, parseHotkeyList } from "../utils/hotkeys";

interface ConversationResult {
  id: number;
  title: string;
  last_message?: string;
  updated_at: string;
}

interface JumpTarget {
  key: string;
  spaceId: number;
  folderId: number | null;
  label: string;
  space: SpaceItem | undefined;
}

export interface CommandSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "all" | "conversations";
  transcriptions?: TranscriptionItem[];
  onNoteSelect?: (noteId: number, folderId: number | null, spaceId?: number) => void;
  onContainerSelect?: (spaceId: number, folderId: number | null) => void;
  onTranscriptSelect?: (transcriptId: number) => void;
  onConversationSelect?: (conversationId: number) => void;
}

export default function CommandSearch({
  open,
  onOpenChange,
  mode = "all",
  transcriptions = [],
  onNoteSelect,
  onContainerSelect,
  onTranscriptSelect,
  onConversationSelect,
}: CommandSearchProps) {
  const workspaceActive = useWorkspaceActive();
  open = open && workspaceActive;
  const { t } = useTranslation();
  const locale = useUiLocale();
  const navigation = useWorkspaceNavigation();
  const setTheme = useSettingsStore((state) => state.setTheme);
  const { hotkey } = useHotkey();
  const platform = window.electronAPI?.getPlatform?.() ?? "linux";
  const deps: CommandDeps = {
    toggleDictation: () => void window.electronAPI?.toggleDictationFromControlPanel?.(),
    toggleTheme: () =>
      setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark"),
    speechSettingsPath: () =>
      resolveRoute(routeSnapshotFromSettings(useSettingsStore.getState()), "dictationStt")
        .settingsPath,
  };
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [scopeSpaceId, setScopeSpaceId] = useState<number | null>(null);
  const [paletteChats, setPaletteChats] = useState<ConversationResult[]>([]);
  const [conversations, setConversations] = useState<ConversationResult[]>([]);
  // Only explicit selections stick as independently loaded sections arrive.
  // With no selection, the first result always leads.
  const [selectedKey, setSelectedKey] = useState<string | number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Streaming in a result can remove the focused row or preview action.
  // Return to the query before the dialog's focus trap takes over.
  const restoreQueryOnRemoval = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    return () => {
      if (node.contains(node.ownerDocument.activeElement))
        inputRef.current?.focus({ preventScroll: true });
    };
  }, []);
  const listRef = useRef<HTMLDivElement>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchVersionRef = useRef(0);
  const isConversationsMode = mode === "conversations";
  // A hidden preview would still parse the complete transcript on every
  // keystroke. Only mount it at the same breakpoint as the second pane.
  const narrowQuery = useMemo(
    () => (typeof window === "undefined" ? undefined : window.matchMedia?.("(width < 960px)")),
    []
  );
  const [narrow, setNarrow] = useState(() => Boolean(narrowQuery?.matches));
  useEffect(() => {
    if (!narrowQuery) return;
    const update = () => setNarrow(narrowQuery.matches);
    narrowQuery.addEventListener("change", update);
    return () => narrowQuery.removeEventListener("change", update);
  }, [narrowQuery]);
  const hasPreview = !isConversationsMode && !narrow;
  const [prevOpen, setPrevOpen] = useState(open);

  useEffect(() => {
    if (isConversationsMode) return;
    window.electronAPI
      .getFolders()
      .then(setFolders)
      .catch(() => {});
    window.electronAPI
      .getSpaces?.()
      .then((items) => setSpaces(items ?? []))
      .catch(() => {});
  }, [isConversationsMode]);

  if (open && !prevOpen) {
    setPrevOpen(open);
    // The picker stays mounted while closed; a reopened picker starts empty and
    // loads recent chats, never showing the last session's search hits.
    if (isConversationsMode) setConversations([]);
    setQuery("");
    setScopeSpaceId(null);
    setSelectedKey(null);
  } else if (open !== prevOpen) {
    setPrevOpen(open);
  }

  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    // Bumped on close too, so a response landing after close is dropped.
    const version = ++searchVersionRef.current;
    if (!open) return;

    if (isConversationsMode) {
      if (!query.trim()) {
        window.electronAPI?.getAgentConversationsWithPreview?.(20, 0, false).then((r) => {
          if (searchVersionRef.current === version && r) {
            setConversations(
              r.map((c) => ({
                id: c.id,
                title: c.title || "Untitled",
                last_message: c.last_message,
                updated_at: c.updated_at,
              }))
            );
          }
        });
        return;
      }
      searchTimerRef.current = setTimeout(async () => {
        try {
          const r = await window.electronAPI?.semanticSearchConversations?.(query, 20);
          if (searchVersionRef.current === version && r) {
            setConversations(
              r.map((c) => ({
                id: c.id,
                title: c.title || "Untitled",
                last_message: c.last_message,
                updated_at: c.updated_at,
              }))
            );
          }
        } catch {
          /* keep current */
        }
      }, 200);
    }

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [open, query, isConversationsMode, scopeSpaceId]);

  useEffect(() => {
    if (isConversationsMode || !open) return;
    let current = true;
    const load = () => {
      const notesRequest = query.trim()
        ? window.electronAPI.searchNotes(query, undefined, scopeSpaceId)
        : window.electronAPI.getNotes();
      const chatsRequest = query.trim()
        ? window.electronAPI.semanticSearchConversations?.(query, 4)
        : window.electronAPI.getAgentConversationsWithPreview?.(5, 0, false);
      void notesRequest
        .then((items) => {
          if (current) setNotes(items);
        })
        .catch(() => {
          /* DB failure preserves admitted visible data. */
        });
      void chatsRequest
        ?.then((items) => {
          if (current && items)
            setPaletteChats(
              items.map((c) => ({
                id: c.id,
                title: c.title || t("chat.untitled"),
                updated_at: c.updated_at,
                last_message: c.last_message,
              }))
            );
        })
        .catch(() => {
          /* DB failure preserves admitted visible data. */
        });
    };
    const timer = query.trim() ? setTimeout(load, 200) : undefined;
    if (!query.trim()) load();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [open, isConversationsMode, query, scopeSpaceId, t]);

  const changeQuery = (value: string) => {
    setQuery(value);
    setSelectedKey(null);
  };

  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const spaceMap = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const scopeSpace = scopeSpaceId != null ? spaceMap.get(scopeSpaceId) : undefined;

  // Scoping re-filters the visible list immediately, so the keyboard
  // highlight must restart from the top.
  const selectScope = useCallback((spaceId: number | null) => {
    setScopeSpaceId(spaceId);
    setSelectedKey(null);
  }, []);

  // The search leg scopes at the DB; this also covers browsed (empty-query)
  // results and stale in-flight results after a scope switch.
  const scopedNotes = useMemo(
    () => (scopeSpaceId == null ? notes : notes.filter((n) => n.space_id === scopeSpaceId)),
    [notes, scopeSpaceId]
  );

  const spaceLabel = useCallback(
    (space: SpaceItem) =>
      space.kind === "private"
        ? t("notes.spaces.personal")
        : `${space.emoji ? `${space.emoji} ` : ""}${space.name}`,
    [t]
  );

  const noteBreadcrumb = useCallback(
    (note: NoteItem) => {
      const space = spaceMap.get(note.space_id);
      const folder = note.folder_id != null ? folderMap.get(note.folder_id) : undefined;
      const folderLabel = folder ? defaultFolderDisplayName(folder, t) : "";
      if (!space) return folderLabel;
      return folder ? `${spaceLabel(space)} / ${folderLabel}` : spaceLabel(space);
    },
    [spaceMap, folderMap, spaceLabel, t]
  );

  // All containers reach the matcher. Literal prefiltering here would hide
  // subsequence hits before paletteSections can rank/cap them.
  const jumpTargets = useMemo<JumpTarget[]>(() => {
    if (isConversationsMode) return [];
    return [
      ...spaces
        .filter((space) => scopeSpaceId == null || space.id === scopeSpaceId)
        .map((space) => ({
          key: `s:${space.id}`,
          spaceId: space.id,
          folderId: null,
          label: spaceLabel(space),
          space,
        })),
      ...folders
        .filter((folder) => scopeSpaceId == null || folder.space_id === scopeSpaceId)
        .map((folder) => ({
          key: `f:${folder.id}`,
          spaceId: folder.space_id,
          folderId: folder.id,
          label: defaultFolderDisplayName(folder, t),
          space: spaceMap.get(folder.space_id),
        })),
    ];
  }, [spaces, folders, spaceMap, spaceLabel, scopeSpaceId, isConversationsMode, t]);

  const sections = useMemo(
    () =>
      isConversationsMode
        ? []
        : buildPaletteSections({
            query,
            commands: WORKSPACE_COMMANDS.map((command) => ({
              command,
              label: t(command.labelKey),
            })),
            notes: scopedNotes,
            transcripts: transcriptions,
            conversations: paletteChats,
            containers: jumpTargets,
          }),
    [isConversationsMode, query, scopedNotes, transcriptions, paletteChats, jumpTargets, t]
  );
  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  const rowCount = isConversationsMode ? conversations.length : rows.length;
  // A late result can move under a stationary pointer. Only real mouse movement
  // changes the selection on hover.
  const selectedIndex = isConversationsMode
    ? conversations.findIndex((chat) => chat.id === selectedKey)
    : rows.findIndex((row) => row.key === selectedKey);
  const activeIndex = Math.max(0, selectedIndex);
  if (selectedKey !== null && selectedIndex < 0) setSelectedKey(null);

  // One description per row, shared by the list and the margin preview so the
  // preview always names exactly what Enter or a click would open.
  const describeRow = (row: PaletteRow) => {
    const title =
      row.kind === "command"
        ? row.label
        : row.kind === "note" || row.kind === "meeting"
          ? row.note.title || t("notes.list.untitled")
          : row.kind === "transcript"
            ? row.transcript.text
            : row.kind === "conversation"
              ? row.conversation.title
              : row.kind === "container"
                ? row.target.label
                : row.kind === "seeAllTranscripts"
                  ? t("commandSearch.seeAllTranscripts", { count: row.total })
                  : row.kind === "ask"
                    ? t("commandSearch.askAssistant", { query: row.query })
                    : "";
    const Icon =
      row.kind === "command"
        ? row.command.icon
        : row.kind === "transcript" || row.kind === "seeAllTranscripts"
          ? Mic
          : row.kind === "conversation"
            ? MessageSquare
            : row.kind === "container"
              ? Folder
              : row.kind === "ask"
                ? Sparkles
                : FileText;
    const containingSpace = row.kind === "container" ? spaceMap.get(row.target.spaceId) : undefined;
    const meta =
      row.kind === "meeting"
        ? t("commandSearch.meta.meeting")
        : row.kind === "note"
          ? noteBreadcrumb(row.note)
          : row.kind === "conversation"
            ? t("commandSearch.meta.chat")
            : row.kind === "container" && row.target.folderId != null && containingSpace
              ? spaceLabel(containingSpace)
              : "";
    const when =
      row.kind === "note" || row.kind === "meeting"
        ? formatRelativeTime(row.note.updated_at, t, locale)
        : row.kind === "transcript"
          ? formatRelativeTime(row.transcript.created_at, t, locale)
          : row.kind === "conversation"
            ? formatRelativeTime(row.conversation.updated_at, t, locale)
            : "";
    const hint =
      row.kind === "command"
        ? row.command.shortcut
          ? shortcutHint(row.command.shortcut, platform)
          : row.command.usesHotkey
            ? formatHotkeyLabel(parseHotkeyList(hotkey)[0])
            : ""
        : row.kind === "ask"
          ? "↵"
          : "";
    return { title, Icon, meta, when, hint };
  };

  const selectRow = (row: PaletteRow) => {
    const selection = resolvePaletteSelection(row, query);
    onOpenChange(false);
    switch (selection.type) {
      case "command":
        return selection.command.run(navigation, deps);
      case "note":
        return onNoteSelect?.(selection.noteId, selection.folderId, selection.spaceId);
      case "transcript":
        return onTranscriptSelect?.(selection.transcriptId);
      case "conversation":
        return onConversationSelect?.(selection.conversationId);
      case "container":
        return onContainerSelect?.(selection.spaceId, selection.folderId);
      case "showAllTranscripts":
        showHomeQuery(selection.query);
        return navigation.openView("home");
      case "askDraft":
        return navigation.startChat({ draft: selection.draft });
    }
  };
  const selectConversation = (conversation: ConversationResult) => {
    onConversationSelect?.(conversation.id);
    onOpenChange(false);
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(
        0,
        Math.min(activeIndex + (e.key === "ArrowDown" ? 1 : -1), rowCount - 1)
      );
      setSelectedKey((isConversationsMode ? conversations[next]?.id : rows[next]?.key) ?? null);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isConversationsMode) {
        const item = conversations[activeIndex];
        if (item) selectConversation(item);
      } else if (rows[activeIndex]) selectRow(rows[activeIndex]);
    } else if (!isConversationsMode && e.key === "Tab" && spaces.length > 1) {
      e.preventDefault();
      const order = [null, ...spaces.map((space) => space.id)];
      const current = order.indexOf(scopeSpaceId);
      selectScope(order[(current + (e.shiftKey ? order.length - 1 : 1)) % order.length]);
    }
  };

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, rows]);

  const hasResults = rowCount > 0;
  const { registerContent, shouldBlockDismiss } = useDismissGuard<HTMLDivElement>();
  const returnFocus = useDialogReturnFocus();

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm duration-(--motion-base) motion-reduce:animate-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          ref={registerContent}
          // Remember the invoker before focus moves into the palette, then focus the query.
          onOpenAutoFocus={(e) => {
            returnFocus.remember();
            e.preventDefault();
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={returnFocus.restore}
          onKeyDown={(event) => {
            // Tab cycles search scopes. F6 moves between panes without changing scope.
            if (!hasPreview || event.key !== "F6" || event.defaultPrevented) return;
            const preview = event.currentTarget.querySelector(".margin-search__margin");
            const next = preview?.contains(event.target as Node)
              ? inputRef.current
              : preview?.querySelector("button");
            if (!next) return;
            event.preventDefault();
            next.focus();
          }}
          onInteractOutside={(e) => {
            // The filter dropdown makes this panel inert while it is open, so
            // the click that closes it lands on the overlay — see useDismissGuard.
            if (shouldBlockDismiss(e)) e.preventDefault();
          }}
          data-preview={!isConversationsMode}
          className={cn(
            "margin-search fixed left-[50%] top-[18%] z-50 w-full max-w-xl translate-x-[-50%]",
            "rounded-xl border shadow-2xl overflow-hidden dark:shadow-modal",
            isConversationsMode
              ? "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
              : "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 duration-(--motion-base) motion-reduce:animate-none"
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            {t("commandSearch.title")}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {t("commandSearch.description")}
          </DialogPrimitive.Description>

          <div className="margin-search__paper">
            {/* Search input */}
            <div className="margin-search__query flex items-center gap-2.5 px-3.5 py-3 transition-shadow duration-(--motion-fast)">
              <Search size={14} className="shrink-0 text-muted-foreground" />
              {!isConversationsMode && spaces.length > 1 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className={cn(
                        "flex items-center gap-1 shrink-0 rounded-md border border-border/70 bg-muted/40",
                        "px-1.5 py-0.5 text-ui transition-colors duration-(--motion-fast) outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        scopeSpace
                          ? "text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <span className="truncate max-w-32">
                        {scopeSpace ? (
                          <span dir="auto">{spaceLabel(scopeSpace)}</span>
                        ) : (
                          t("commandSearch.allSpaces")
                        )}
                      </span>
                      <ChevronDown size={11} className="shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    className="duration-(--motion-base) motion-reduce:animate-none"
                    align="start"
                    onCloseAutoFocus={(e) => {
                      e.preventDefault();
                      inputRef.current?.focus();
                    }}
                  >
                    <DropdownMenuItem
                      className="text-ui duration-(--motion-fast) focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                      onSelect={() => selectScope(null)}
                    >
                      {t("commandSearch.allSpaces")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {spaces.map((space) => (
                      <DropdownMenuItem
                        className="text-ui duration-(--motion-fast) focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
                        key={space.id}
                        onSelect={() => selectScope(space.id)}
                      >
                        <span dir="auto">{spaceLabel(space)}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <input
                dir="auto"
                ref={inputRef}
                value={query}
                onChange={(e) => changeQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  isConversationsMode ? t("chat.search") : t("commandSearch.placeholderAll")
                }
                aria-label={isConversationsMode ? t("chat.search") : t("commandSearch.title")}
                className="input-inline min-w-0 flex-1 text-sm text-foreground placeholder:text-muted-foreground"
                style={{
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  padding: 0,
                }}
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("commandSearch.clear")}
                  onClick={() => changeQuery("")}
                  className="rounded text-ui text-muted-foreground hover:text-foreground transition-colors duration-(--motion-fast) outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Results list */}
            <div ref={listRef} className="margin-search__list overflow-y-auto max-h-[340px] p-1.5">
              {!hasResults ? (
                <div className="flex items-center justify-center py-10">
                  <p className="text-caption text-muted-foreground">
                    {query.trim()
                      ? t("commandSearch.noResults")
                      : isConversationsMode
                        ? t("chat.noConversations")
                        : t("commandSearch.emptyState")}
                  </p>
                </div>
              ) : isConversationsMode ? (
                conversations.map((conv, idx) => (
                  <button
                    key={conv.id}
                    ref={restoreQueryOnRemoval}
                    type="button"
                    data-idx={idx}
                    onClick={() => selectConversation(conv)}
                    onFocus={() => setSelectedKey(conv.id)}
                    onMouseMove={(event) => {
                      if (event.movementX || event.movementY) setSelectedKey(conv.id);
                    }}
                    data-active={activeIndex === idx}
                    className="margin-search__row flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <MessageSquare
                      size={13}
                      className="margin-search__icon mt-px shrink-0 text-muted-foreground transition-colors duration-(--motion-fast)"
                    />
                    <div className="flex-1 min-w-0">
                      <p dir="auto" className="text-xs font-medium text-foreground truncate">
                        {conv.title}
                      </p>
                      {conv.last_message && (
                        <p dir="auto" className="text-caption text-muted-foreground truncate mt-px">
                          {conv.last_message.slice(0, 90)}
                        </p>
                      )}
                    </div>
                    <span className="text-caption text-muted-foreground tabular-nums shrink-0">
                      {formatRelativeTime(conv.updated_at, t, locale)}
                    </span>
                  </button>
                ))
              ) : (
                sections.map((section) => (
                  <div key={section.id}>
                    {section.id === "nothing" ? (
                      <p className="px-3 pt-3 text-ui text-muted-foreground">
                        {t("commandSearch.nothingMatches", { query: query.trim() })}
                      </p>
                    ) : (
                      <SectionHeader label={t(`commandSearch.sections.${section.id}`)} />
                    )}
                    {section.rows.map((row) => {
                      const idx = rows.indexOf(row);
                      const { title, Icon, meta, when, hint } = describeRow(row);
                      return (
                        <button
                          type="button"
                          key={row.key}
                          ref={restoreQueryOnRemoval}
                          data-idx={idx}
                          data-active={activeIndex === idx}
                          onClick={() => selectRow(row)}
                          onFocus={() => setSelectedKey(row.key)}
                          onMouseMove={(event) => {
                            if (event.movementX || event.movementY) setSelectedKey(row.key);
                          }}
                          className="margin-search__row flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span
                            className={cn(
                              "margin-search__icon flex size-[18px] shrink-0 items-center justify-center text-muted-foreground transition-colors duration-(--motion-fast)",
                              row.kind === "ask" && "text-ai-text"
                            )}
                          >
                            <Icon size={16} />
                          </span>
                          <span className="min-w-0 flex-1 text-ui font-medium text-foreground">
                            <Highlighted text={title} ranges={"ranges" in row ? row.ranges : []} />
                            {meta && (
                              <span
                                dir="auto"
                                className="block truncate text-caption font-normal text-muted-foreground"
                              >
                                {meta}
                              </span>
                            )}
                          </span>
                          {when && !hint && (
                            <span className="margin-search__time text-caption text-muted-foreground">
                              {when}
                            </span>
                          )}
                          {hint && (
                            <kbd
                              dir="ltr"
                              className="shrink-0 rounded border border-border bg-muted px-1 py-px font-mono text-micro leading-tight text-muted-foreground"
                            >
                              {hint}
                            </kbd>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* Footer */}
            <div className="margin-search__footer flex flex-wrap items-center gap-x-4 gap-y-1 px-3.5 py-2 border-t border-(--ms-divider)">
              <FooterHint keys={["↑", "↓"]} label={t("commandSearch.footer.navigate")} />
              <FooterHint keys={["↵"]} label={t("commandSearch.footer.open")} />
              {hasPreview && rows.length > 0 && (
                <FooterHint keys={["F6"]} label={t("transcriptionPreview.label")} />
              )}
              {!isConversationsMode && spaces.length > 1 && (
                <FooterHint keys={["Tab"]} label={t("commandSearch.footer.scope")} />
              )}
              <FooterHint
                keys={["Esc"]}
                label={t(
                  isConversationsMode
                    ? "commandSearch.footer.dismiss"
                    : "commandSearch.footer.close"
                )}
              />
            </div>
          </div>
          {hasPreview &&
            (() => {
              const row = rows[activeIndex];
              const described = row ? describeRow(row) : null;
              return (
                <SearchPreview
                  row={row}
                  query={query}
                  title={described?.title ?? ""}
                  meta={described?.meta ?? ""}
                  hint={described?.hint ?? ""}
                  // Focusing an action also selects its result if it was the implicit first row.
                  onFocus={() => setSelectedKey(row?.key ?? null)}
                  actionsRef={restoreQueryOnRemoval}
                  onOpen={() => {
                    if (row) selectRow(row);
                  }}
                />
              );
            })()}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function SectionHeader({ label }: { label: string }) {
  return <div className="margin-search__group text-caption text-muted-foreground">{label}</div>;
}

function Highlighted({ text, ranges }: { text: string; ranges: MatchRange[] }) {
  return (
    <span dir="auto" className="block truncate">
      {highlightSegments(text, ranges).map((segment, index) =>
        segment.match ? (
          <mark key={index} className="font-semibold text-foreground">
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        )
      )}
    </span>
  );
}

function FooterHint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <div className="flex items-center gap-1">
      <span dir="ltr" className="inline-flex items-center gap-1">
        {keys.map((k) => (
          <kbd
            key={k}
            className="text-micro px-1 py-px rounded border border-border bg-muted text-muted-foreground font-mono leading-tight"
          >
            {k}
          </kbd>
        ))}
      </span>
      <span className="text-ui text-muted-foreground ms-0.5">{label}</span>
    </div>
  );
}
