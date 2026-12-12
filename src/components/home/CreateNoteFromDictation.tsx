import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Plus } from "../icons";
import { notify } from "../ui/notices";
import { useWorkspaceNavigation } from "../workspaceNavigation";
import { useWorkspaceActive } from "../../hooks/useWorkspaceActive";
import { useSettingsStore } from "../../stores/settingsStore";
import type { TranscriptionItem } from "../../types/electron";
import { canCreateNoteFromDictation, createNoteFromDictation } from "./dictationNote";

/**
 * "Create note" beside Copy in the Home margin: the selected dictation's words
 * become a new private note, opened for editing. Hidden while the dictation is
 * failed, discarded, pending or removed, and while data retention is off.
 */
export function CreateNoteFromDictation({
  item,
  disabled = false,
  className,
}: {
  item: TranscriptionItem;
  /** e.g. while the dictation is being re-transcribed. */
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const navigation = useWorkspaceNavigation();
  const retentionEnabled = useSettingsStore((s) => s.dataRetentionEnabled);
  const active = useWorkspaceActive();
  const activeRef = useRef(active);
  activeRef.current = active;
  const mountedRef = useRef(false);
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!canCreateNoteFromDictation(item, retentionEnabled)) return null;

  const create = async () => {
    if (pendingRef.current || disabled) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const result = await createNoteFromDictation({
        // Snapshot at the click: a later re-transcription must not change what was asked for.
        text: item.text,
        untitled: t("notes.list.untitledNote"),
        saveNote: (...args) => window.electronAPI.saveNote(...args),
        openNote: navigation.openNote,
        // The margin remounts per selection, so unmounting means the user moved on.
        isEligible: () => mountedRef.current && activeRef.current,
      });
      if (result.status === "failed") {
        notify({ kind: "alert", title: t("notes.upload.batchSaveFailed") });
      }
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void create()}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-margin-create-note
      className={className}
    >
      {pending ? (
        <Loader2 size={15} aria-hidden className="animate-spin" />
      ) : (
        <Plus size={15} aria-hidden />
      )}
      {t("notes.empty.createNote")}
    </button>
  );
}
