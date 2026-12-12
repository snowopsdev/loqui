import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, CornerDownLeft, Pencil, Plus, Sparkles, Upload, X } from "./icons";
import { DictionaryHeaderActions } from "./DictionaryHeaderActions";
import "./margin-tools.css";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { notify } from "./ui/notices";
import SnippetsView, { SnippetsGuide } from "./SnippetsView";
import { useSettings } from "../hooks/useSettings";
import { getAgentName } from "../utils/agentName";
import { parseDictionaryImportText } from "../helpers/dictionaryImport";
import { getDictionaryHintWords } from "../utils/snippets";
import { WHISPER_DECODER_PROMPT_CHARS } from "../utils/dictionaryPromptCap";

type DictionaryTab = "dictionary" | "snippets";

export default function DictionaryView() {
  const { t, i18n } = useTranslation();
  const {
    customDictionary,
    updateCustomDictionary,
    snippets,
    autoLearnCorrections,
    setAutoLearnCorrections,
  } = useSettings();
  const agentName = getAgentName();

  const [newWord, setNewWord] = useState("");
  const [bulkText, setBulkText] = useState("");
  const [showBulkImport, setShowBulkImport] = useState(false);
  const [editingWord, setEditingWord] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  // Controlled so the detail pane beside the list follows the chosen tab.
  const [tab, setTab] = useState<DictionaryTab>("dictionary");
  const addInputRef = useRef<HTMLInputElement>(null);

  const pendingImportCount = useMemo(() => parseDictionaryImportText(bulkText).length, [bulkText]);

  // Length of the prompt string the STT request builds (words + snippet
  // triggers, comma-joined), so the warning fires on real request size. A
  // Chinese script bias adds ~21 chars on top for zh-CN / zh-TW users.
  const promptChars = useMemo(
    () => getDictionaryHintWords({ customDictionary, snippets }).join(", ").length,
    [customDictionary, snippets]
  );

  // Same membership rule as agentNameDictionaryChanges: a stored spelling that
  // differs only by case is still the agent name's entry, so keep it hidden.
  const userWords = useMemo(() => {
    const agentWord = agentName.trim().toLowerCase();
    return customDictionary.filter((w) => w.trim().toLowerCase() !== agentWord);
  }, [customDictionary, agentName]);

  const searchQuery = newWord.trim().toLowerCase();
  const visibleWords = useMemo(
    () =>
      searchQuery ? userWords.filter((w) => w.toLowerCase().includes(searchQuery)) : userWords,
    [userWords, searchQuery]
  );

  const addWords = useCallback(
    (text: string): number => {
      const existing = new Set(customDictionary.map((w) => w.toLowerCase()));
      const words = parseDictionaryImportText(text).filter((w) => {
        if (existing.has(w.toLowerCase())) return false;
        existing.add(w.toLowerCase());
        return true;
      });
      if (words.length > 0) {
        updateCustomDictionary({ add: words });
      }
      return words.length;
    },
    [customDictionary, updateCustomDictionary]
  );

  const handleAdd = useCallback(() => {
    if (addWords(newWord) > 0) setNewWord("");
  }, [addWords, newWord]);

  const handleImport = useCallback(() => {
    addWords(bulkText);
    setBulkText("");
    setShowBulkImport(false);
  }, [addWords, bulkText]);

  const handleRemove = useCallback(
    (word: string) => {
      updateCustomDictionary({ remove: [word] });
    },
    [updateCustomDictionary]
  );

  const startEdit = useCallback((word: string) => {
    setEditingWord(word);
    setEditValue(word);
  }, []);

  const commitEdit = useCallback(() => {
    if (!editingWord) return;
    const trimmed = editValue.trim();
    const isDuplicate = customDictionary.some(
      (w) => w !== editingWord && w.toLowerCase() === trimmed.toLowerCase()
    );
    if (trimmed && trimmed !== editingWord && !isDuplicate) {
      updateCustomDictionary({ add: [trimmed], remove: [editingWord] });
    }
    setEditingWord(null);
  }, [editingWord, editValue, customDictionary, updateCustomDictionary]);

  const handleExport = useCallback(async () => {
    const result = await window.electronAPI?.exportDictionary?.(customDictionary);
    if (result?.error) {
      notify({ kind: "alert", title: t("dictionary.exportFailed"), body: result.error });
    }
  }, [customDictionary, t]);

  const count = useMemo(
    () => new Intl.NumberFormat(i18n?.language).format(userWords.length),
    [i18n?.language, userWords.length]
  );

  const emptyState = (
    <div className="margin-tool-empty">
      <BookOpen size={18} strokeWidth={1.6} className="mb-3 text-link" aria-hidden="true" />
      <h3>{t("dictionary.emptyTitle")}</h3>
      <p>{t("dictionary.emptyDescription", { agentName })}</p>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="secondary" size="sm" onClick={() => addInputRef.current?.focus()}>
          <Plus size={12} />
          {t("dictionary.addFirstWord")}
        </Button>
        <button type="button" onClick={() => setShowBulkImport(true)} className="margin-tool-link">
          <Upload size={13} aria-hidden="true" />
          {t("dictionary.importList")}
        </button>
      </div>
    </div>
  );

  // The dictionary's context and whole-list actions, in the lavender pane.
  const dictionaryDetail = (
    <div key="dictionary" className="margin-tool-arrive">
      <h2 className="margin-tool-heading">{t("settingsPage.dictionary.howItWorksTitle")}</h2>
      <p className="margin-tool-note">{t("settingsPage.dictionary.howItWorksDescription")}</p>

      {/* ─── Agent name (always recognized) ─── */}
      <div className="margin-tool-fixed">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles size={13} className="text-ai shrink-0" aria-hidden="true" />
          <span dir="auto" className="truncate font-medium text-ai-text">
            {agentName}
          </span>
        </div>
        <span className="shrink-0 text-caption text-muted-foreground">
          {t("dictionary.agentDefault")}
        </span>
      </div>

      <DictionaryHeaderActions
        onClearAll={() => setConfirmClear(true)}
        onExport={handleExport}
        onImport={() => setShowBulkImport(true)}
        autoLearn={autoLearnCorrections}
        onAutoLearnChange={setAutoLearnCorrections}
      />

      {/* ─── Provider prompt-limit notice ─── */}
      {promptChars > WHISPER_DECODER_PROMPT_CHARS && (
        <p className="margin-tool-note border-t border-[color:var(--mt-divider)] pt-4">
          {t("dictionary.promptLimitNotice", { chars: promptChars })}
        </p>
      )}
    </div>
  );

  return (
    <div className="margin-tool margin-tool-frame">
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as DictionaryTab)}
        className="margin-tool-split"
      >
        <ConfirmDialog
          open={confirmClear}
          onOpenChange={setConfirmClear}
          title={t("dictionary.clearTitle")}
          description={t("dictionary.clearDescription")}
          onConfirm={() => updateCustomDictionary({ remove: userWords })}
          variant="destructive"
        />

        <section className="margin-tool-index" aria-labelledby="dictionary-title">
          <h1 id="dictionary-title" className="margin-tool-title">
            {t("sidebar.dictionary")}
          </h1>
          <p className="margin-tool-subtitle">{t("settingsPage.dictionary.description")}</p>
          <TabsList className="margin-tool-filters">
            <TabsTrigger value="dictionary">{t("dictionary.tabDictionary")}</TabsTrigger>
            <TabsTrigger value="snippets">{t("dictionary.tabSnippets")}</TabsTrigger>
          </TabsList>

          <TabsContent value="dictionary" className="mt-0">
            {/* ─── Add word (also filters the list) ─── */}
            <div className="margin-tool-field">
              <Input
                dir="auto"
                ref={addInputRef}
                placeholder={t("dictionary.addPlaceholder")}
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAdd();
                }}
                className="input-inline min-w-0 flex-1 h-9 border-0 bg-transparent px-0 shadow-none outline-none placeholder:text-muted-foreground disabled:opacity-100 focus-visible:ring-0"
              />
              <button
                type="button"
                onClick={handleAdd}
                disabled={!newWord.trim()}
                aria-label={t("dictionary.addWord")}
                className="margin-tool-field-action"
              >
                {t("dictionary.add")}
                <CornerDownLeft size={11} aria-hidden="true" />
              </button>
              <button
                onClick={() => setShowBulkImport(true)}
                type="button"
                title={t("dictionary.importWords")}
                aria-label={t("dictionary.importWords")}
                className="margin-tool-row-action"
              >
                <Upload size={13} aria-hidden="true" />
              </button>
            </div>

            {/* ─── Bulk import ─── */}
            {showBulkImport && (
              <div className="margin-tool-composer">
                <Textarea
                  dir="auto"
                  autoFocus
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setBulkText("");
                      setShowBulkImport(false);
                      addInputRef.current?.focus();
                    }
                  }}
                  aria-label={t("dictionary.importWords")}
                  placeholder={t("dictionary.importPlaceholder")}
                  rows={4}
                  className="input-inline min-h-[72px] resize-none border-0 shadow-none rounded-none bg-transparent p-0 text-foreground placeholder:text-muted-foreground disabled:opacity-100 hover:border-0 focus:border-0 focus-visible:ring-0"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5">
                  <p className="text-caption text-muted-foreground">
                    {t("dictionary.separateWithCommas")}
                    {pendingImportCount > 0 && (
                      <span className="text-foreground">
                        {" • "}
                        {t("dictionary.wordsReady", { count: pendingImportCount })}
                      </span>
                    )}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setBulkText("");
                        setShowBulkImport(false);
                      }}
                    >
                      {t("common.cancel")}
                    </Button>
                    <Button size="sm" onClick={handleImport} disabled={pendingImportCount === 0}>
                      {t("dictionary.import")}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* ─── Dictionary list ─── */}
            <h2 className="margin-tool-label">
              <span>{t("dictionary.yourDictionary")}</span>
              {userWords.length > 0 && <span>{count}</span>}
            </h2>

            {userWords.length === 0 ? (
              emptyState
            ) : visibleWords.length === 0 ? (
              <p className="margin-tool-note border-t border-[color:var(--mt-divider)] py-6 text-center">
                {t("dictionary.noMatches", { word: newWord.trim() })}
              </p>
            ) : (
              <ul className="margin-tool-list">
                {visibleWords.map((word) => {
                  const isEditing = editingWord === word;
                  return (
                    <li
                      key={word}
                      data-selected={isEditing ? "true" : undefined}
                      className="margin-tool-row group"
                    >
                      {isEditing ? (
                        <Input
                          dir="auto"
                          autoFocus
                          value={editValue}
                          aria-label={t("dictionary.editWord", { word })}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitEdit();
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setEditingWord(null);
                            }
                          }}
                          onBlur={commitEdit}
                          className="focus-visible:ring-2 focus-visible:ring-ring h-8 flex-1 text-sm"
                        />
                      ) : (
                        <span dir="auto" className="margin-tool-row-title flex-1">
                          {word}
                        </span>
                      )}
                      {!isEditing && (
                        <div className="margin-tool-row-actions opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity duration-(--motion-fast) motion-reduce:transition-none">
                          <button
                            type="button"
                            onClick={() => startEdit(word)}
                            aria-label={t("dictionary.editWord", { word })}
                            className="margin-tool-row-action"
                          >
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemove(word)}
                            aria-label={t("dictionary.removeWord", { word })}
                            data-destructive="true"
                            className="margin-tool-row-action"
                          >
                            <X size={13} strokeWidth={2} aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </TabsContent>

          <TabsContent value="snippets" className="mt-0">
            <SnippetsView />
          </TabsContent>
        </section>

        <aside
          className="margin-tool-detail"
          aria-label={
            tab === "dictionary" ? t("dictionary.tabDictionary") : t("dictionary.tabSnippets")
          }
        >
          {tab === "dictionary" ? dictionaryDetail : <SnippetsGuide key="snippets" />}
        </aside>
      </Tabs>
    </div>
  );
}
