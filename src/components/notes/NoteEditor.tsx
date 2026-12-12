import { useWorkspaceActive } from "../../hooks/useWorkspaceActive";
import { askAiTransition } from "../ui/editor/BubbleToolbar";
import type { ComposerSeed } from "../chat/chatRequest";
import { useChatRouteKey } from "../chat/chatRouteKey";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useTranslation } from "react-i18next";
import { useUiLocale } from "../../hooks/useUiLocale";
import {
  AlignLeft,
  Check,
  Download,
  FolderOpen,
  LinkIcon,
  Loader2,
  MessageSquareText,
  Mic,
  Plus,
  Search,
  Sparkles,
} from "../icons";

import { useSpaces } from "../../stores/noteStore";
import { useNoteTitleFocus } from "../../stores/noteFocusRequest";

import type { Editor } from "@tiptap/react";
import type { ActionProcessingState } from "../../hooks/useActionProcessing";
import { useEmbeddedChat } from "../../hooks/useEmbeddedChat";
import {
  useMeetingRecordingStore,
  type TranscriptSegment,
} from "../../stores/meetingRecordingStore";
import type { CalendarAttendee } from "../../types/calendar";
import type { FolderItem, NoteItem } from "../../types/electron";
import { formatNoteDate, formatShortDate } from "../../utils/dateFormatting";
import { collectKnownPeople } from "../../utils/llmTranscript";
import { parseTranscriptSegments } from "../../utils/parseTranscriptSegments";
import {
  applyTranscriptSpeakerPatch,
  lockTranscriptSpeaker,
  serializeTranscriptSegments,
} from "../../utils/transcriptSpeakerState";
import { cn } from "../lib/utils";
import EmptyStateCard from "../ui/EmptyStateCard";
import { RichTextEditor, type RichTextEditorProps } from "../ui/RichTextEditor";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { PAGE_CONTENT_WIDTH_CLASS } from "../ui/pageWidth";
import ActionProcessingOverlay from "./ActionProcessingOverlay";
import EmbeddedChat, { type EmbeddedChatMode } from "./EmbeddedChat";
import { MeetingTranscriptChat, SelectionBar } from "./MeetingTranscriptChat";
import NoteBottomBar from "./NoteBottomBar";
import NoteParticipants from "./NoteParticipants";
import NoteRecordControl, { RecordingWave } from "./NoteRecordControl";
import { observeFloatingChatLayout } from "./floatingChatLayout";
import {
  NOTE_META_CHIP_CLASS,
  defaultFolderDisplayName,
  folderMatchesQuery,
  shouldOfferMeetingSummary,
} from "./shared";
import { formatPassageQuote, insertPassageQuote, type PassageQuote } from "./passageQuote";
import "./marginNote.css";

const SEGMENT_BUTTON_CLASS =
  "focus-visible:ring-2 focus-visible:ring-ring relative z-1 flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-caption font-medium transition-colors duration-150";

const TRANSCRIPT_EXPORT_LABEL_KEYS = {
  txt: "notes.editor.asTranscriptText",
  srt: "notes.editor.asSubtitles",
  md: "notes.editor.asTranscriptMarkdown",
  json: "notes.editor.asJson",
} as const;
const NOTE_EXPORT_LABEL_KEYS = {
  md: "notes.editor.asMarkdown",
  txt: "notes.editor.asPlainText",
} as const;

interface Enhancement {
  content: string;
  isStale: boolean;
  onChange: (sourceNoteId: number, content: string) => void;
}

/** Which document the paper shows: the person's notes or the AI summary. */
type NoteDocMode = "raw" | "enhanced";
/** On narrow windows only one pane shows at a time; wide windows show both. */
type NotePane = "doc" | "source";

// Below this width (excluding a docked chat) the transcript moves behind a tab.
const MARGIN_SPLIT_MIN_WIDTH_PX = 760;
// EmbeddedChat's docked sidebar (w-85).
const DOCKED_CHAT_WIDTH_PX = 340;
// Keep room for the note's metadata and actions beside a docked conversation.
const MIN_PAGE_WIDTH_PX = 400;
const QUOTE_NOTICE_MS = 4000;

type SpeakerProfileOption = { id?: number; display_name: string; email: string | null };

function buildKnownSpeakers(
  profiles: SpeakerProfileOption[],
  segments: TranscriptSegment[],
  mappings: Record<string, string>
): SpeakerProfileOption[] {
  const seen = new Set<string>();
  const list: SpeakerProfileOption[] = [];
  for (const p of profiles) {
    const key = p.display_name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(p);
  }
  for (const segment of segments) {
    if (!segment.speaker) continue;
    const name = mappings[segment.speaker] || segment.speakerName;
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ display_name: name, email: null });
  }
  return list;
}

type LiveMeetingTranscriptChatProps = Omit<
  ComponentProps<typeof MeetingTranscriptChat>,
  | "segments"
  | "micPartial"
  | "systemPartial"
  | "systemPartialSpeakerId"
  | "systemPartialSpeakerName"
  | "isRecording"
>;

// Subscribes to live transcript state at this leaf so per-update re-renders
// don't reach the editor/chat (which would drop text selection).
function LiveMeetingTranscriptChat({
  speakerProfiles,
  speakerMappings,
  ...props
}: LiveMeetingTranscriptChatProps) {
  const segments = useMeetingRecordingStore((s) => s.segments);
  const micPartial = useMeetingRecordingStore((s) => s.micPartial);
  const systemPartial = useMeetingRecordingStore((s) => s.systemPartial);
  const systemPartialSpeakerId = useMeetingRecordingStore((s) => s.systemPartialSpeakerId);
  const systemPartialSpeakerName = useMeetingRecordingStore((s) => s.systemPartialSpeakerName);

  const knownSpeakers = useMemo(
    () => buildKnownSpeakers(speakerProfiles ?? [], segments, speakerMappings ?? {}),
    [segments, speakerMappings, speakerProfiles]
  );

  return (
    <MeetingTranscriptChat
      {...props}
      isRecording
      segments={segments}
      micPartial={micPartial}
      systemPartial={systemPartial}
      systemPartialSpeakerId={systemPartialSpeakerId}
      systemPartialSpeakerName={systemPartialSpeakerName}
      speakerMappings={speakerMappings}
      speakerProfiles={knownSpeakers}
    />
  );
}

interface NoteEditorProps {
  note: NoteItem;
  onTitleChange: (sourceNoteId: number, title: string) => void;
  onContentChange: (sourceNoteId: number, content: string) => void;
  isSaving: boolean;
  isRecording: boolean;
  isProcessing: boolean;
  recordingAllowed?: boolean;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onExportNote?: (format: "md" | "txt") => void;
  onExportTranscript?: (format: "txt" | "srt" | "json" | "md") => void;
  enhancement?: Enhancement;
  actionPicker?: React.ReactNode;
  slash?: RichTextEditorProps["slash"];
  /** Runs the built-in Generate Notes action; enables the post-recording summary pill. */
  onGenerateSummary?: () => void;
  actionProcessingState?: ActionProcessingState;
  actionName?: string | null;
  diarizationSessionId?: string | null;
  onLiveSpeakerLock?: (speakerId: string, displayName: string) => void;
  sessionDiarizationEnabled?: boolean;
  sessionExpectedCount?: number;
  userTouchedStepper?: boolean;
  onSetSessionDiarizationEnabled?: (enabled: boolean) => void;
  onSetSessionExpectedCount?: (count: number) => void;
  folderName?: string | null;
  calendarEventName?: string | null;
  folders?: FolderItem[];
  onMoveToFolder?: (noteId: number, folderId: number) => void;
  onCreateFolderAndMove?: (noteId: number, folderName: string) => void;
  /** Cancels the owner's debounced autosaves before an external copy is applied. */
  onCancelPendingSaves?: (noteId: number) => void;
}

export default function NoteEditor({
  note,
  onTitleChange,
  onContentChange,
  isSaving,
  isRecording,
  isProcessing,
  recordingAllowed = true,
  onStartRecording,
  onStopRecording,
  onExportNote,
  onExportTranscript,
  enhancement,
  actionPicker,
  slash,
  onGenerateSummary,
  actionProcessingState,
  actionName,
  diarizationSessionId,
  onLiveSpeakerLock,
  sessionDiarizationEnabled,
  sessionExpectedCount,
  userTouchedStepper,
  onSetSessionDiarizationEnabled,
  onSetSessionExpectedCount,
  folderName,
  calendarEventName,
  folders,
  onMoveToFolder,
  onCreateFolderAndMove,
  onCancelPendingSaves,
}: NoteEditorProps) {
  const workspaceActive = useWorkspaceActive();
  const { t } = useTranslation();
  const locale = useUiLocale();
  const defaultDocMode: NoteDocMode = enhancement ? "enhanced" : "raw";
  const [docMode, setDocMode] = useState<NoteDocMode>(defaultDocMode);
  const [pane, setPane] = useState<NotePane>("doc");
  const [chatMode, setChatMode] = useState<EmbeddedChatMode>("hidden");
  const [chatSeed, setChatSeed] = useState<ComposerSeed | null>(null);
  const [chatHasOpened, setChatHasOpened] = useState(false);
  if (chatMode !== "hidden" && !chatHasOpened) setChatHasOpened(true);
  const [folderSearch, setFolderSearch] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [isDiarizing, setIsDiarizing] = useState(false);
  const canEditNote = true;
  const canMoveToFolders = true;
  const spaces = useSpaces();
  const space = spaces.find((item) => item.id === note.space_id);
  const [diarizedSegments, setDiarizedSegments] = useState<TranscriptSegment[] | null>(null);
  const [speakerMappings, setSpeakerMappings] = useState<Record<string, string>>({});
  const [speakerProfiles, setSpeakerProfiles] = useState<
    Array<{ id: number; display_name: string; email: string | null }>
  >([]);
  const editorRef = useRef<Editor | null>(null);
  const enhancedEditorRef = useRef<Editor | null>(null);

  const embeddedChat = useEmbeddedChat({
    noteId: note.id,
    folderId: note.folder_id,
    noteTitle: note.title,
    noteContent: note.content,
    noteTranscript: note.transcript ?? undefined,
  });
  const chatRouteKeyValue = useChatRouteKey("chatIntelligence");
  const embeddedQueueKey = `note|${note.id}|${embeddedChat.activeConversationId ?? "new"}|${chatRouteKeyValue}`;
  const titleRef = useRef<HTMLDivElement>(null);
  const prevNoteIdRef = useRef<number>(note.id);

  const segmentContainerRef = useRef<HTMLDivElement>(null);
  const [indicatorStyle, setIndicatorStyle] = useState<React.CSSProperties>({ opacity: 0 });
  const scheduleUiUpdate = useCallback((callback: () => void) => {
    const frameId = window.requestAnimationFrame(callback);
    return () => window.cancelAnimationFrame(frameId);
  }, []);

  const hasMeetingTranscript = !!note.transcript;

  const filteredFolders = useMemo(
    () =>
      folderSearch && folders
        ? folders.filter((f) => folderMatchesQuery(f, t, folderSearch))
        : (folders ?? []),
    [folders, folderSearch, t]
  );

  const displaySegments = useMemo<TranscriptSegment[]>(() => {
    if (diarizedSegments && diarizedSegments.length > 0) return diarizedSegments;
    return parseTranscriptSegments(note.transcript || "");
  }, [diarizedSegments, note.transcript]);

  const hasChatSegments = displaySegments.length > 0;
  const hasSource = hasChatSegments || isRecording || hasMeetingTranscript;

  // Wide windows set the transcript beside the page. The measurement leaves out
  // a docked chat, which takes its own column.
  const rootRef = useRef<HTMLDivElement>(null);
  const chatModeRef = useRef(chatMode);
  chatModeRef.current = chatMode;
  const [wide, setWide] = useState(true);
  const [canDock, setCanDock] = useState(true);
  const measureLayout = useCallback(() => {
    const node = rootRef.current;
    if (!node) return;
    const width = node.getBoundingClientRect().width;
    const fitsSidebar = width >= DOCKED_CHAT_WIDTH_PX + MIN_PAGE_WIDTH_PX;
    const docked = fitsSidebar && chatModeRef.current === "sidebar" ? DOCKED_CHAT_WIDTH_PX : 0;
    setCanDock(fitsSidebar);
    setWide(width - docked >= MARGIN_SPLIT_MIN_WIDTH_PX);
  }, []);
  useLayoutEffect(() => {
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    measureLayout();
    const observer = new ResizeObserver(measureLayout);
    observer.observe(node);
    return () => observer.disconnect();
  }, [measureLayout]);
  useLayoutEffect(() => {
    measureLayout();
  }, [chatMode, measureLayout]);

  const visibleChatMode = chatMode === "sidebar" && !canDock ? "floating" : chatMode;
  const split = wide && hasSource;
  const showDoc = split || pane === "doc";
  const showSource = split || pane === "source";
  const effectiveDocMode: NoteDocMode = docMode === "enhanced" && enhancement ? "enhanced" : "raw";
  const activeSegment = showDoc ? effectiveDocMode : "transcript";
  const showSummaryCallout =
    !!onGenerateSummary &&
    shouldOfferMeetingSummary({
      isRecording,
      hasTranscriptSegments: hasChatSegments,
      hasSummary: !!enhancement,
      canEdit: canEditNote,
      isProcessingAction: actionProcessingState === "processing",
    });

  const knownSpeakers = useMemo(
    () => buildKnownSpeakers(speakerProfiles, displaySegments, speakerMappings),
    [displaySegments, speakerMappings, speakerProfiles]
  );

  const parsedParticipants = useMemo<CalendarAttendee[]>(() => {
    try {
      return note.participants ? JSON.parse(note.participants) : [];
    } catch {
      return [];
    }
  }, [note.participants]);

  const mentionPeople = useMemo(
    () =>
      collectKnownPeople(
        {
          selfName: null,
          selfEmail: null,
          participants: parsedParticipants,
        },
        speakerMappings,
        displaySegments
      ),
    [parsedParticipants, speakerMappings, displaySegments]
  );

  const refreshSpeakerProfiles = useCallback(() => {
    window.electronAPI?.getSpeakerProfiles?.().then((profiles) => {
      setSpeakerProfiles(
        (profiles || []).map((profile) => ({
          id: profile.id,
          display_name: profile.display_name,
          email: profile.email,
        }))
      );
    });
  }, []);

  const updateSegmentIndicator = useCallback(() => {
    const container = segmentContainerRef.current;
    if (!container) return;

    const buttons = container.querySelectorAll<HTMLButtonElement>("[data-segment-button]");
    const activeBtn = Array.from(buttons).find((btn) => btn.dataset.segmentValue === activeSegment);
    if (!activeBtn) return;

    const cr = container.getBoundingClientRect();
    const br = activeBtn.getBoundingClientRect();
    setIndicatorStyle({
      width: br.width,
      height: br.height,
      transform: `translateX(${br.left - cr.left}px)`,
      opacity: 1,
    });
  }, [activeSegment]);

  useEffect(() => {
    updateSegmentIndicator();
  }, [updateSegmentIndicator]);

  useEffect(() => {
    const observer = new ResizeObserver(() => updateSegmentIndicator());
    if (segmentContainerRef.current) observer.observe(segmentContainerRef.current);
    return () => observer.disconnect();
  }, [updateSegmentIndicator]);

  const prevProcessingStateRef = useRef(actionProcessingState);
  useEffect(() => {
    let cancelScheduledUpdate: (() => void) | undefined;

    if (prevProcessingStateRef.current === "processing" && actionProcessingState === "success") {
      cancelScheduledUpdate = scheduleUiUpdate(() => {
        setDocMode("enhanced");
        setPane("doc");
      });
    }
    prevProcessingStateRef.current = actionProcessingState;

    return cancelScheduledUpdate;
  }, [actionProcessingState, scheduleUiUpdate]);

  // The after-setup hand-off opens a new note; its title takes keyboard focus
  // unless the person already moved on (the request is then retired).
  useNoteTitleFocus(note.id, titleRef);

  useEffect(() => {
    if (note.id !== prevNoteIdRef.current) {
      prevNoteIdRef.current = note.id;
      return scheduleUiUpdate(() => {
        setChatMode("hidden");
        setDiarizedSegments(null);
        setIsDiarizing(false);
        setSpeakerMappings({});
        setDocMode(defaultDocMode);
        setPane("doc");
        if (titleRef.current && titleRef.current.textContent !== note.title) {
          titleRef.current.textContent = note.title || "";
        }
        editorRef.current?.commands.focus();
      });
    }
  }, [note.id, note.title, defaultDocMode, scheduleUiUpdate]);

  useEffect(() => {
    window.electronAPI?.getSpeakerMappings?.(note.id).then((mappings) => {
      const map: Record<string, string> = {};
      for (const m of mappings || []) map[m.speaker_id] = m.display_name;
      setSpeakerMappings(map);
    });
    refreshSpeakerProfiles();
  }, [note.id, refreshSpeakerProfiles]);

  useEffect(() => {
    if (titleRef.current && titleRef.current.textContent !== note.title) {
      titleRef.current.textContent = note.title || "";
    }
  }, [note.title]);

  const prevRecordingForDiarizationRef = useRef(false);
  useEffect(() => {
    if (prevRecordingForDiarizationRef.current && !isRecording && diarizationSessionId) {
      const cancelScheduledUpdate = scheduleUiUpdate(() => setIsDiarizing(true));
      prevRecordingForDiarizationRef.current = isRecording;
      return cancelScheduledUpdate;
    }
    prevRecordingForDiarizationRef.current = isRecording;
  }, [diarizationSessionId, isRecording, scheduleUiUpdate]);

  // Persistence happens in meetingRecordingStore's module-level listener
  // (#1495); this only mirrors a published result into the rendered note's UI.
  const completedDiarization = useMeetingRecordingStore((s) => s.completedDiarization);
  useEffect(() => {
    if (!completedDiarization || completedDiarization.noteId !== note.id) return;
    // Consume so a remount can't repaint this overlay over newer edits; the
    // transcript itself is already persisted.
    useMeetingRecordingStore.setState({ completedDiarization: null });
    setIsDiarizing(false);

    const enriched = completedDiarization.segments;
    if (enriched.length === 0) return;
    setDiarizedSegments(enriched);

    const autoMappings: Record<string, string> = {};
    for (const s of enriched) {
      if (s.speakerName && s.speaker) autoMappings[s.speaker] = s.speakerName;
    }
    if (Object.keys(autoMappings).length > 0) {
      setSpeakerMappings((prev) => ({ ...autoMappings, ...prev }));
    }
  }, [completedDiarization, note.id]);

  const persistDisplaySegments = useCallback(
    async (nextSegments: TranscriptSegment[], updateOverlay = true) => {
      if (updateOverlay) {
        setDiarizedSegments(nextSegments);
      }
      await window.electronAPI?.updateNote(note.id, {
        transcript: serializeTranscriptSegments(nextSegments),
      });
    },
    [note.id]
  );

  const handleMapSpeaker = useCallback(
    async (
      speakerId: string,
      displayName: string,
      email?: string | null,
      profileId?: number | null
    ) => {
      setSpeakerMappings((prev) => ({ ...prev, [speakerId]: displayName }));
      await window.electronAPI?.setSpeakerMapping?.(
        note.id,
        speakerId,
        displayName,
        email,
        profileId
      );

      if (isRecording) {
        onLiveSpeakerLock?.(speakerId, displayName);
        refreshSpeakerProfiles();
        return;
      }

      const currentSegments = displaySegments.map((s) =>
        s.speaker === speakerId
          ? lockTranscriptSpeaker(s, {
              speakerName: displayName,
              speaker: speakerId,
              speakerIsPlaceholder: false,
              suggestedName: undefined,
              suggestedProfileId: undefined,
            })
          : s
      );
      await persistDisplaySegments(currentSegments, !!diarizedSegments || !isRecording);

      refreshSpeakerProfiles();
    },
    [
      diarizedSegments,
      displaySegments,
      isRecording,
      note.id,
      onLiveSpeakerLock,
      persistDisplaySegments,
      refreshSpeakerProfiles,
    ]
  );

  const handleConfirmSuggestion = useCallback(
    async (speakerId: string, suggestedName: string, profileId: number) => {
      await handleMapSpeaker(speakerId, suggestedName, null, profileId);
    },
    [handleMapSpeaker]
  );

  const handleAttachSpeakerEmail = useCallback(
    async (profileId: number, email: string | null) => {
      const result = await window.electronAPI?.attachSpeakerEmail?.(profileId, email);
      if (result?.success) {
        refreshSpeakerProfiles();
      }
    },
    [refreshSpeakerProfiles]
  );

  const handleDismissSuggestion = useCallback(
    async (speakerId: string) => {
      const currentSegments = displaySegments.map((s) =>
        s.speaker === speakerId
          ? applyTranscriptSpeakerPatch(s, {
              suggestedName: undefined,
              suggestedProfileId: undefined,
            })
          : s
      );
      await persistDisplaySegments(currentSegments, !!diarizedSegments || !isRecording);
    },
    [displaySegments, diarizedSegments, isRecording, persistDisplaySegments]
  );

  const [selectedSegmentIds, setSelectedSegmentIds] = useState<Set<string>>(new Set());
  const [selectionNoteId, setSelectionNoteId] = useState(note.id);
  if (selectionNoteId !== note.id) {
    setSelectionNoteId(note.id);
    setSelectedSegmentIds(new Set());
  }

  const handleToggleSelect = useCallback((segmentId: string) => {
    setSelectedSegmentIds((prev) => {
      const next = new Set(prev);
      if (next.has(segmentId)) next.delete(segmentId);
      else next.add(segmentId);
      return next;
    });
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedSegmentIds(new Set());
  }, []);

  useEffect(() => {
    if (!workspaceActive || selectedSegmentIds.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClearSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedSegmentIds.size, handleClearSelection, workspaceActive]);

  const handleBulkAssignName = useCallback(
    async (displayName: string, _email?: string | null, profileId?: number) => {
      if (!selectedSegmentIds.size) return;
      const nextSegments = displaySegments.map((segment) =>
        selectedSegmentIds.has(segment.id)
          ? lockTranscriptSpeaker(segment, {
              speakerName: displayName,
              speakerIsPlaceholder: false,
              suggestedName: undefined,
              suggestedProfileId: profileId ?? undefined,
            })
          : segment
      );
      await persistDisplaySegments(nextSegments);
      handleClearSelection();
    },
    [displaySegments, selectedSegmentIds, persistDisplaySegments, handleClearSelection]
  );

  const handleTitleInput = useCallback(() => {
    if (titleRef.current) {
      const text = titleRef.current.textContent || "";
      onTitleChange(note.id, text);
    }
  }, [note.id, onTitleChange]);

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      editorRef.current?.commands.focus();
    }
  }, []);

  const handleTitlePaste = useCallback((e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\n/g, " ");
    document.execCommand("insertText", false, text);
  }, []);

  const contentScrollRef = useRef<HTMLDivElement>(null);

  const floatingChatPanelRef = useCallback(
    (panel: HTMLDivElement | null): (() => void) | undefined => {
      const container = rootRef.current;
      const contentRoot = contentScrollRef.current;
      if (!panel || !container || !contentRoot) return undefined;

      return observeFloatingChatLayout({
        panel,
        container,
        contentRoot,
        // The current editor owns scrolling. Avoid walking and measuring every
        // paragraph and task in the document on each scroll event.
        getActiveScroller: () =>
          contentRoot.querySelector<HTMLElement>("[data-editor-scroller]") ?? contentRoot,
      });
    },
    []
  );

  const handleContentChange = useCallback(
    (newValue: string) => {
      onContentChange(note.id, newValue);
    },
    [note.id, onContentChange]
  );

  const handleEnhancedChange = useCallback(
    (value: string) => {
      enhancement?.onChange(note.id, value);
    },
    [enhancement, note.id]
  );

  // Seed the visible embedded composer; the bottom bar hides when chat opens.
  const handleAskAi = useCallback(
    (selection: string) => {
      const next = askAiTransition(chatMode, selection);
      if (!next) return;
      setChatMode(next.mode);
      setChatSeed(next.seed);
    },
    [chatMode]
  );

  const handleAskSubmit = useCallback(
    (text: string) => {
      if (chatMode === "hidden") {
        setChatMode("floating");
      }
      embeddedChat.sendMessage(text);
    },
    [chatMode, embeddedChat]
  );

  const handleChatInputFocus = useCallback(() => {
    if (chatMode === "hidden") {
      setChatMode("floating");
    }
  }, [chatMode]);

  // Apply the newer cloud copy over the local edits, keeping the note's
  // current local placement.
  const noteDate = formatNoteDate(note.created_at, locale);
  const shortDate = formatShortDate(note.created_at, locale);

  const transcriptExportOptions = useMemo<
    Array<{ id: string; label: string; onSelect: () => void }>
  >(() => {
    if (!onExportTranscript) return [];
    return (["txt", "srt", "md", "json"] as const).map((format) => ({
      id: format,
      label: t(TRANSCRIPT_EXPORT_LABEL_KEYS[format]),
      onSelect: () => onExportTranscript(format),
    }));
  }, [onExportTranscript, t]);
  const noteExportOptions = useMemo<
    Array<{ id: string; label: string; onSelect: () => void }>
  >(() => {
    if (!onExportNote) return [];
    return (["md", "txt"] as const).map((format) => ({
      id: format,
      label: t(NOTE_EXPORT_LABEL_KEYS[format]),
      onSelect: () => onExportNote(format),
    }));
  }, [onExportNote, t]);
  // The header exports what the page shows; beside the page, the transcript
  // pane carries its own.
  const exportOptions = showDoc ? noteExportOptions : transcriptExportOptions;

  // Quoting a passage lands at the caret of the document on the page. Until the
  // person has placed a caret there, the quote goes to the end instead of
  // before the first heading.
  const caretPlacedRef = useRef(false);
  useEffect(() => {
    caretPlacedRef.current = false;
  }, [effectiveDocMode]);
  const handleDocFocus = useCallback((event: React.FocusEvent) => {
    if (event.target instanceof Element && event.target.closest(".ProseMirror")) {
      caretPlacedRef.current = true;
    }
  }, []);
  const [quoteNotice, setQuoteNotice] = useState("");
  useEffect(() => {
    if (!quoteNotice) return;
    const timer = window.setTimeout(() => setQuoteNotice(""), QUOTE_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [quoteNotice]);
  const quoteAvailable =
    canEditNote && (effectiveDocMode === "enhanced" || actionProcessingState !== "processing");
  const handleQuotePassage = useCallback(
    (passage: PassageQuote) => {
      const target =
        effectiveDocMode === "enhanced" ? enhancedEditorRef.current : editorRef.current;
      if (!target || target.isDestroyed || !target.isEditable) return;
      const text = formatPassageQuote(passage, t);
      const append = !caretPlacedRef.current && !target.isFocused;
      if (!insertPassageQuote(target, text, { append })) return;
      caretPlacedRef.current = true;
      setPane("doc");
      setQuoteNotice(t("notes.margin.quoteAdded"));
      // After a narrow layout has brought the page back into view.
      window.requestAnimationFrame(() => {
        if (target.isDestroyed) return;
        target.view.focus();
        target.commands.scrollIntoView();
      });
    },
    [effectiveDocMode, t]
  );
  const sourceTitleId = useId();

  const exportMenu = (options: typeof exportOptions, target: string) =>
    options.length > 0 && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`${t("notes.editor.export")} · ${target}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-caption font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/5"
          >
            <Download size={14} aria-hidden />
            {t("notes.editor.export")}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {options.map((option) => (
            <DropdownMenuItem key={option.id} onSelect={option.onSelect}>
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  const transcriptList =
    hasChatSegments || isRecording ? (
      isRecording ? (
        <LiveMeetingTranscriptChat
          contentClassName={split ? undefined : PAGE_CONTENT_WIDTH_CLASS}
          speakerMappings={speakerMappings}
          speakerProfiles={speakerProfiles}
          participants={parsedParticipants}
          isDiarizing={isDiarizing}
          sessionDiarizationEnabled={sessionDiarizationEnabled}
          sessionExpectedCount={sessionExpectedCount}
          userTouchedStepper={userTouchedStepper}
          onSetSessionDiarizationEnabled={onSetSessionDiarizationEnabled}
          onSetSessionExpectedCount={onSetSessionExpectedCount}
          onMapSpeaker={handleMapSpeaker}
          onConfirmSuggestion={handleConfirmSuggestion}
          onDismissSuggestion={handleDismissSuggestion}
          onAttachSpeakerEmail={handleAttachSpeakerEmail}
          onQuotePassage={quoteAvailable ? handleQuotePassage : undefined}
        />
      ) : (
        <MeetingTranscriptChat
          contentClassName={split ? undefined : PAGE_CONTENT_WIDTH_CLASS}
          segments={displaySegments}
          speakerMappings={speakerMappings}
          speakerProfiles={knownSpeakers}
          participants={parsedParticipants}
          isDiarizing={isDiarizing}
          sessionDiarizationEnabled={sessionDiarizationEnabled}
          sessionExpectedCount={sessionExpectedCount}
          userTouchedStepper={userTouchedStepper}
          onSetSessionDiarizationEnabled={onSetSessionDiarizationEnabled}
          onSetSessionExpectedCount={onSetSessionExpectedCount}
          onMapSpeaker={handleMapSpeaker}
          onConfirmSuggestion={handleConfirmSuggestion}
          onDismissSuggestion={handleDismissSuggestion}
          onAttachSpeakerEmail={handleAttachSpeakerEmail}
          selectedSegmentIds={selectedSegmentIds}
          onToggleSelect={handleToggleSelect}
          onQuotePassage={quoteAvailable ? handleQuotePassage : undefined}
        />
      )
    ) : hasMeetingTranscript ? (
      <RichTextEditor value={note.transcript || ""} disabled />
    ) : (
      <EmptyStateCard
        icon={Mic}
        title={t("notes.editor.transcriptEmptyTitle")}
        description={t("notes.editor.transcriptEmptyDescription")}
        className={cn(PAGE_CONTENT_WIDTH_CLASS, "mt-2")}
      >
        {canEditNote && recordingAllowed && (
          <Button variant="live" size="sm" onClick={onStartRecording} disabled={isProcessing}>
            <Mic size={13} />
            {t("notes.editor.startRecording")}
          </Button>
        )}
      </EmptyStateCard>
    );

  return (
    <div
      ref={rootRef}
      className="margin-note"
      data-layout={split ? "split" : "single"}
      style={
        visibleChatMode === "sidebar"
          ? ({ "--margin-note-dock": `${DOCKED_CHAT_WIDTH_PX}px` } as React.CSSProperties)
          : undefined
      }
    >
      {/* Outside both panes, so a narrow window that swaps panes still announces it. */}
      <span className="sr-only" role="status">
        {quoteNotice}
      </span>
      <div className={cn(PAGE_CONTENT_WIDTH_CLASS, "margin-note-head px-5 pt-5 pb-0")}>
        <div
          dir="auto"
          ref={titleRef}
          contentEditable={canEditNote}
          suppressContentEditableWarning
          onInput={handleTitleInput}
          onKeyDown={handleTitleKeyDown}
          onPaste={handleTitlePaste}
          data-placeholder={t("notes.editor.untitled")}
          className="text-display font-semibold text-foreground bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring empty:before:content-[attr(data-placeholder)] empty:before:text-muted-foreground empty:before:pointer-events-none"
          role="textbox"
          aria-label={t("notes.editor.noteTitle")}
        />
        <div className="mt-3 flex flex-wrap items-center gap-2 [&_button]:focus-visible:ring-2! [&_button]:focus-visible:ring-ring!">
          <NoteParticipants
            noteId={note.id}
            participants={parsedParticipants}
            dateLabel={shortDate || undefined}
            dateTitle={noteDate}
          />
          {calendarEventName && (
            <span className={cn(NOTE_META_CHIP_CLASS, "cursor-default")}>
              <LinkIcon size={14} className="shrink-0 text-muted-foreground" />
              <span className="max-w-40 truncate">{calendarEventName}</span>
            </span>
          )}

          {folders && onMoveToFolder && !canMoveToFolders && folderName && (
            <span className={cn(NOTE_META_CHIP_CLASS, "cursor-default")}>
              <FolderOpen size={14} className="shrink-0 text-muted-foreground" />
              <span dir="auto">{folderName}</span>
            </span>
          )}
          {folders && onMoveToFolder && canMoveToFolders && (
            <DropdownMenu
              onOpenChange={(open) => {
                if (!open) {
                  setFolderSearch("");
                  setIsCreatingFolder(false);
                  setNewFolderName("");
                }
              }}
            >
              <DropdownMenuTrigger asChild>
                <button
                  className={cn(
                    NOTE_META_CHIP_CLASS,
                    "focus-visible:ring-2 focus-visible:ring-ring"
                  )}
                >
                  <FolderOpen size={14} className="shrink-0 text-muted-foreground" />
                  {folderName ? <span dir="auto">{folderName}</span> : t("notes.editor.noFolder")}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={6} className="min-w-44 p-1">
                {folders.length > 5 && (
                  <>
                    <div className="relative px-1.5 py-0.5">
                      <Search
                        size={9}
                        className="absolute start-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                      />
                      <input
                        dir="auto"
                        value={folderSearch}
                        onChange={(e) => setFolderSearch(e.target.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                        placeholder={t("notes.context.searchFolders")}
                        className="focus-visible:ring-2 focus-visible:ring-ring input-inline w-full ps-4.5 pe-1 py-0.5 text-caption text-foreground placeholder:text-muted-foreground outline-none border-none appearance-none"
                      />
                    </div>
                    <DropdownMenuSeparator />
                  </>
                )}
                <div className="overflow-y-auto max-h-48">
                  {filteredFolders.map((folder) => {
                    const isCurrent = folder.id === note.folder_id;
                    return (
                      <DropdownMenuItem
                        key={folder.id}
                        disabled={isCurrent}
                        onClick={() => onMoveToFolder(note.id, folder.id)}
                        className="focus-visible:ring-2 focus-visible:ring-ring text-caption gap-2 rounded-md px-2 py-1.5"
                      >
                        <FolderOpen size={11} className="text-muted-foreground shrink-0" />
                        <span dir="auto" className="truncate flex-1">
                          {defaultFolderDisplayName(folder, t)}
                        </span>
                        {isCurrent && <Check size={9} className="text-link shrink-0" />}
                      </DropdownMenuItem>
                    );
                  })}
                  {folderSearch && filteredFolders.length === 0 && (
                    <p className="text-caption text-muted-foreground text-center py-1.5">
                      {t("notes.context.noResults")}
                    </p>
                  )}
                </div>
                {onCreateFolderAndMove && (
                  <>
                    <DropdownMenuSeparator />
                    {isCreatingFolder ? (
                      <div className="px-1">
                        <input
                          dir="auto"
                          autoFocus
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter" && newFolderName.trim()) {
                              onCreateFolderAndMove(note.id, newFolderName.trim());
                              setNewFolderName("");
                              setIsCreatingFolder(false);
                            }
                            if (e.key === "Escape") {
                              setIsCreatingFolder(false);
                              setNewFolderName("");
                            }
                          }}
                          placeholder={t("notes.folders.folderName")}
                          className="focus-visible:ring-2 focus-visible:ring-ring input-inline w-full px-2 py-1.5 rounded-md bg-transparent text-caption text-foreground placeholder:text-muted-foreground outline-none border-none appearance-none"
                        />
                      </div>
                    ) : (
                      <DropdownMenuItem
                        onSelect={(e) => {
                          e.preventDefault();
                          setIsCreatingFolder(true);
                        }}
                        className="focus-visible:ring-2 focus-visible:ring-ring text-caption gap-2 rounded-md px-2 py-1.5 text-muted-foreground"
                      >
                        <Plus size={10} />
                        {t("notes.context.newFolder")}
                      </DropdownMenuItem>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {isSaving && (
            <span className="inline-flex items-center gap-1 text-caption text-muted-foreground tabular-nums">
              <Loader2 size={10} className="animate-spin" />
              {t("notes.editor.saving")}
            </span>
          )}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center">
            <div
              ref={segmentContainerRef}
              className="relative flex min-w-0 flex-wrap items-center rounded-2xl bg-surface-3 p-0.5 dark:bg-surface-2"
            >
              <div
                className="pointer-events-none absolute top-0.5 left-0 rounded-full bg-background shadow-sm transition-[width,height,transform,opacity] duration-200 ease-out dark:bg-surface-3"
                style={indicatorStyle}
              />
              {/* Beside the page on wide windows, the transcript needs no tab. */}
              {!split && (
                <button
                  data-segment-button
                  data-segment-value="transcript"
                  aria-pressed={activeSegment === "transcript"}
                  onClick={() => setPane("source")}
                  className={cn(
                    SEGMENT_BUTTON_CLASS,
                    activeSegment === "transcript"
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground/80"
                  )}
                >
                  {isRecording ? <RecordingWave /> : <MessageSquareText size={12} />}
                  {t("notes.editor.transcript")}
                </button>
              )}
              <button
                data-segment-button
                data-segment-value="raw"
                aria-pressed={activeSegment === "raw"}
                onClick={() => {
                  setDocMode("raw");
                  setPane("doc");
                }}
                className={cn(
                  SEGMENT_BUTTON_CLASS,
                  activeSegment === "raw"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground/80"
                )}
              >
                <AlignLeft size={12} />
                {t("notes.editor.notes")}
              </button>
              {enhancement && (
                <button
                  data-segment-button
                  data-segment-value="enhanced"
                  aria-pressed={activeSegment === "enhanced"}
                  onClick={() => {
                    setDocMode("enhanced");
                    setPane("doc");
                  }}
                  className={cn(
                    SEGMENT_BUTTON_CLASS,
                    activeSegment === "enhanced"
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground/80"
                  )}
                >
                  <Sparkles size={12} />
                  {t("notes.editor.aiSummary")}
                  {enhancement.isStale && (
                    <span
                      className="h-1 w-1 rounded-full bg-warning"
                      title={t("notes.editor.staleIndicator")}
                    />
                  )}
                </button>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {canEditNote && (
              <NoteRecordControl
                isRecording={isRecording}
                isProcessing={isProcessing}
                disabled={!recordingAllowed}
                onStart={onStartRecording}
                onStop={onStopRecording}
              />
            )}
            {exportMenu(
              exportOptions,
              !showDoc
                ? t("notes.editor.transcript")
                : effectiveDocMode === "enhanced"
                  ? t("notes.editor.aiSummary")
                  : t("notes.editor.notes")
            )}
          </div>
        </div>
      </div>

      <div className="margin-note-body" hidden={!showDoc} onFocusCapture={handleDocFocus}>
        <div
          ref={contentScrollRef}
          className="overflow-y-auto"
          style={{
            height: "max(80px, calc(100% - max(var(--floating-inset, 0px), 9rem)))",
          }}
        >
          {/* The viewport already excludes the controls. Nested editors must
              not reserve the same floating inset again as content padding. */}
          <div className="h-full" style={{ "--floating-inset": "0px" } as React.CSSProperties}>
            {effectiveDocMode === "enhanced" && enhancement ? (
              <RichTextEditor
                key="enhanced"
                onAskAi={handleAskAi}
                value={enhancement.content}
                onChange={handleEnhancedChange}
                editorRef={enhancedEditorRef}
                disabled={!canEditNote}
                mentionPeople={mentionPeople}
              />
            ) : (
              <RichTextEditor
                key="raw"
                onAskAi={handleAskAi}
                value={note.content}
                onChange={handleContentChange}
                editorRef={editorRef}
                slash={slash}
                placeholder={t("notes.editor.startWriting")}
                disabled={!canEditNote || actionProcessingState === "processing"}
                mentionPeople={mentionPeople}
              />
            )}
          </div>
        </div>
        <ActionProcessingOverlay
          state={actionProcessingState ?? "idle"}
          actionName={actionName ?? null}
        />
      </div>

      {(hasSource || pane === "source") && (
        <section
          className="margin-note-source"
          inert={!showSource}
          aria-hidden={!showSource}
          aria-labelledby={sourceTitleId}
        >
          <div className={cn("margin-note-source-head", !split && PAGE_CONTENT_WIDTH_CLASS)}>
            <h2 id={sourceTitleId} className="margin-note-source-title">
              {isRecording ? t("notes.margin.liveTranscript") : t("notes.editor.transcript")}
            </h2>
            {split &&
              hasSource &&
              exportMenu(transcriptExportOptions, t("notes.editor.transcript"))}
          </div>
          <div className="margin-note-source-body">{transcriptList}</div>
          {!isRecording && selectedSegmentIds.size > 0 && (
            <div
              className={cn(
                "absolute left-1/2 -translate-x-1/2 z-20 pointer-events-auto",
                split ? "bottom-4" : "bottom-24"
              )}
            >
              <SelectionBar
                count={selectedSegmentIds.size}
                onClear={handleClearSelection}
                speakerProfiles={knownSpeakers}
                participants={parsedParticipants}
                onAssignName={handleBulkAssignName}
                t={t}
              />
            </div>
          )}
        </section>
      )}

      {/* Over whichever pane holds the first column: the page, or on narrow
          windows the transcript, so Ask stays one step away from either. */}
      <div className="margin-note-ask">
        <NoteBottomBar
          isRecording={isRecording}
          onAskSubmit={handleAskSubmit}
          onInputFocus={handleChatInputFocus}
          actionPicker={isRecording || !canEditNote ? undefined : actionPicker}
          callout={
            showDoc &&
            showSummaryCallout && (
              <Button
                variant="secondary"
                className="h-9 gap-2 px-4 text-ui"
                onClick={onGenerateSummary}
              >
                <AlignLeft size={16} className="text-ai" />
                {t("notes.editor.generateSummary")}
              </Button>
            )
          }
          hideInput={chatMode !== "hidden"}
        />
      </div>
      {chatHasOpened && (
        <EmbeddedChat
          key={note.id}
          mode={visibleChatMode}
          canDock={canDock}
          floatingPanelRef={floatingChatPanelRef}
          onModeChange={setChatMode}
          messages={embeddedChat.messages}
          agentState={embeddedChat.agentState}
          onTextSubmit={embeddedChat.sendMessage}
          queueKey={embeddedQueueKey}
          composerSeed={chatSeed}
          onCancel={embeddedChat.cancelStream}
          noteConversations={embeddedChat.noteConversations}
          activeConversationId={embeddedChat.activeConversationId}
          onSwitchConversation={embeddedChat.switchConversation}
          onNewChat={embeddedChat.startNewChat}
          sidebarColumn={split ? 3 : 2}
        />
      )}
    </div>
  );
}
