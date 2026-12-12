import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CornerDownLeft, FileText, Mic, Pencil, Plus, X } from "./icons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { useSettings } from "../hooks/useSettings";
import { getCachedPlatform } from "../utils/platform";
import type { Snippet } from "../utils/snippets";

const EXAMPLE_KEYS = ["linkedin", "rewrite", "intro", "signoff"] as const;

interface EditSnippetDialogProps {
  snippet: Snippet | null;
  onOpenChange: (open: boolean) => void;
  triggerExists: (trigger: string, except: string) => boolean;
  onSave: (snippet: Snippet) => void;
}

function EditSnippetDialog({
  snippet,
  onOpenChange,
  triggerExists,
  onSave,
}: EditSnippetDialogProps) {
  const { t } = useTranslation();
  const [trigger, setTrigger] = useState("");
  const [replacement, setReplacement] = useState("");

  useEffect(() => {
    if (snippet) {
      setTrigger(snippet.trigger);
      setReplacement(snippet.replacement);
    }
  }, [snippet]);

  const trimmedTrigger = trigger.trim();
  const duplicate = !!snippet && !!trimmedTrigger && triggerExists(trimmedTrigger, snippet.trigger);
  const canSave = !!trimmedTrigger && !!replacement.trim() && !duplicate;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    onSave({ trigger: trimmedTrigger, replacement: replacement.trim() });
  }

  return (
    <Dialog open={!!snippet} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("dictionary.snippets.editTitle")}</DialogTitle>
          <DialogDescription>{t("dictionary.snippets.dialogDescription")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="snippet-trigger" className="text-xs font-medium">
              {t("dictionary.snippets.triggerLabel")}
            </Label>
            <Input
              dir="auto"
              id="snippet-trigger"
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder={t("dictionary.snippets.triggerPlaceholder")}
              maxLength={80}
            />
            {duplicate && (
              <p className="text-xs text-destructive">{t("dictionary.snippets.duplicate")}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="snippet-replacement" className="text-xs font-medium">
              {t("dictionary.snippets.replacementLabel")}
            </Label>
            <Textarea
              dir="auto"
              id="snippet-replacement"
              autoFocus
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              placeholder={t("dictionary.snippets.replacementPlaceholder")}
              className="focus-visible:ring-2 focus-visible:ring-ring min-h-[96px] text-caption"
            />
          </div>
          <DialogFooter className="pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!canSave}>
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The detail pane beside the snippet list: what a trigger does, with examples. */
export function SnippetsGuide() {
  const { t } = useTranslation();
  return (
    <div className="margin-tool-arrive">
      <h2 className="margin-tool-heading">{t("settingsPage.dictionary.howItWorksTitle")}</h2>
      <p className="margin-tool-note">{t("dictionary.snippets.dialogDescription")}</p>
      <ul className="margin-tool-actions list-none p-0">
        {EXAMPLE_KEYS.map((key) => (
          <li key={key} className="margin-tool-example">
            <b dir="auto">
              <Mic size={12} aria-hidden="true" />
              {t(`dictionary.snippets.examples.${key}Trigger`)}
            </b>
            <span dir="auto">{t(`dictionary.snippets.examples.${key}Text`)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function SnippetsView() {
  const { t, i18n } = useTranslation();
  const { snippets, setSnippets } = useSettings();
  const [trigger, setTrigger] = useState("");
  const [expansion, setExpansion] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [editing, setEditing] = useState<Snippet | null>(null);
  const triggerInputRef = useRef<HTMLInputElement>(null);

  const triggerExists = (value: string, except?: string) => {
    const lower = value.toLowerCase();
    const exceptLower = except?.toLowerCase();
    return snippets.some((s) => {
      const existing = s.trigger.toLowerCase();
      return existing === lower && existing !== exceptLower;
    });
  };

  const trimmedTrigger = trigger.trim();
  const duplicate = !!trimmedTrigger && triggerExists(trimmedTrigger);

  const searchQuery = trimmedTrigger.toLowerCase();
  const visibleSnippets =
    searchQuery && !panelOpen
      ? snippets.filter(
          (s) =>
            s.trigger.toLowerCase().includes(searchQuery) ||
            s.replacement.toLowerCase().includes(searchQuery)
        )
      : snippets;

  const openPanel = () => {
    if (!trimmedTrigger || duplicate) return;
    setPanelOpen(true);
  };

  const closePanel = () => {
    setPanelOpen(false);
    setExpansion("");
    triggerInputRef.current?.focus();
  };

  const handleCreate = () => {
    setSnippets([...snippets, { trigger: trimmedTrigger, replacement: expansion.trim() }]);
    setTrigger("");
    closePanel();
  };

  const handleSaveEdit = (snippet: Snippet) => {
    setSnippets(snippets.map((s) => (s.trigger === editing?.trigger ? snippet : s)));
    setEditing(null);
  };

  const handleRemove = (removed: string) => {
    setSnippets(snippets.filter((s) => s.trigger !== removed));
  };

  const canCreate = !!trimmedTrigger && !!expansion.trim() && !duplicate;

  return (
    <div>
      <EditSnippetDialog
        snippet={editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        triggerExists={triggerExists}
        onSave={handleSaveEdit}
      />

      {/* ─── Add snippet (also filters the list) ─── */}
      <div className="margin-tool-field">
        <Input
          dir="auto"
          ref={triggerInputRef}
          placeholder={t("dictionary.snippets.addPlaceholder")}
          value={trigger}
          onChange={(e) => setTrigger(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") openPanel();
          }}
          maxLength={80}
          aria-invalid={duplicate || undefined}
          className="input-inline min-w-0 flex-1 h-9 border-0 bg-transparent px-0 shadow-none outline-none placeholder:text-muted-foreground disabled:opacity-100 focus-visible:ring-0"
        />
        <button
          type="button"
          onClick={openPanel}
          disabled={!trimmedTrigger || duplicate}
          aria-label={t("dictionary.snippets.create")}
          className="margin-tool-field-action"
        >
          {t("dictionary.add")}
          <CornerDownLeft size={11} aria-hidden="true" />
        </button>
      </div>
      {duplicate && (
        <p role="alert" className="mt-1.5 ps-3.5 text-xs text-destructive">
          {t("dictionary.snippets.duplicate")}
        </p>
      )}

      {/* ─── Expansion panel ─── */}
      {panelOpen && (
        <div className="margin-tool-composer">
          <p dir="auto" className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold">
            <Mic size={11} className="text-link" aria-hidden="true" />
            {trimmedTrigger}
          </p>
          <Textarea
            dir="auto"
            autoFocus
            value={expansion}
            onChange={(e) => setExpansion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                closePanel();
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canCreate) handleCreate();
            }}
            aria-label={t("dictionary.snippets.replacementLabel")}
            placeholder={t("dictionary.snippets.replacementPlaceholder")}
            rows={4}
            className="input-inline min-h-[72px] resize-none border-0 shadow-none rounded-none bg-transparent p-0 text-foreground placeholder:text-muted-foreground disabled:opacity-100 hover:border-0 focus:border-0 focus-visible:ring-0"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5">
            <div dir="ltr" className="flex items-center gap-0.5">
              <kbd className="text-micro px-1 py-px rounded border border-border/70 dark:border-white/10 bg-muted/40 text-muted-foreground font-mono leading-tight">
                {getCachedPlatform() === "darwin" ? "⌘" : "Ctrl"}
              </kbd>
              <kbd className="text-micro px-1 py-px rounded border border-border/70 dark:border-white/10 bg-muted/40 text-muted-foreground font-mono leading-tight">
                ⏎
              </kbd>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={closePanel}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" onClick={handleCreate} disabled={!canCreate}>
                {t("dictionary.snippets.create")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Snippet list ─── */}
      <h2 className="margin-tool-label">
        <span>{t("dictionary.snippets.title")}</span>
        {snippets.length > 0 && (
          <span>{new Intl.NumberFormat(i18n?.language).format(snippets.length)}</span>
        )}
      </h2>

      {snippets.length === 0 ? (
        <div className="margin-tool-empty">
          <h3>
            {t("dictionary.snippets.emptyTitle")}{" "}
            <span className="text-link">{t("dictionary.snippets.emptyTitleAccent")}</span>
          </h3>
          <p>{t("dictionary.snippets.emptyDescription")}</p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={() => triggerInputRef.current?.focus()}
          >
            <Plus size={12} />
            {t("dictionary.snippets.new")}
          </Button>
        </div>
      ) : visibleSnippets.length === 0 ? (
        <p className="margin-tool-note border-t border-[color:var(--mt-divider)] py-6 text-center">
          {t("dictionary.noMatches", { word: trimmedTrigger })}
        </p>
      ) : (
        <ul className="margin-tool-list">
          {visibleSnippets.map((snippet) => (
            <li
              key={snippet.trigger}
              data-selected={editing?.trigger === snippet.trigger ? "true" : undefined}
              className="margin-tool-row group"
            >
              <FileText size={15} className="margin-tool-row-icon" aria-hidden="true" />
              <div className="margin-tool-row-body">
                <span dir="auto" className="margin-tool-row-title">
                  {snippet.trigger}
                </span>
                <span dir="auto" className="margin-tool-row-meta">
                  {snippet.replacement}
                </span>
              </div>
              <div className="margin-tool-row-actions opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity duration-(--motion-fast) motion-reduce:transition-none">
                <button
                  type="button"
                  onClick={() => setEditing(snippet)}
                  aria-label={t("dictionary.snippets.edit", { trigger: snippet.trigger })}
                  className="margin-tool-row-action"
                >
                  <Pencil size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(snippet.trigger)}
                  aria-label={t("dictionary.snippets.remove", { trigger: snippet.trigger })}
                  data-destructive="true"
                  className="margin-tool-row-action"
                >
                  <X size={13} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
