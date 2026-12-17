import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CodexModelOption } from "../services/ai/personalInferenceTypes";
import { useSealedStore } from "../stores/sealedStore";
import { Loader2, RefreshCw } from "./icons";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

type Inventory = {
  models: CodexModelOption[];
  state: "idle" | "loading" | "empty" | "failed";
};
const initial: Inventory = { state: "idle", models: [] };

export default function CodexModelPicker({
  selectedModel,
  onSelect,
}: {
  selectedModel: string;
  onSelect: (model: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [{ models, state }, setInventory] = useState(initial);
  const generation = useRef(0);
  const sealed = useSealedStore((s) => s.sealed);
  const loading = state === "loading";

  useEffect(() => {
    const api = window.electronAPI.personalInference;
    const retireRequests = () => ++generation.current;
    const invalidate = () => {
      retireRequests();
      setInventory(initial);
      setOpen(false);
    };
    const unsubscribe = api.onTextEvent((event) => {
      if (event.type === "account") invalidate();
    });
    // Reuse only the main process's account-bound, in-memory snapshot. This
    // never launches Codex or contacts ChatGPT when Settings opens.
    const request = ++generation.current;
    void api
      .codexModelCatalog?.()
      .then((snapshot) => {
        if (request === generation.current && snapshot?.connected && snapshot.data.length)
          setInventory({ state: "idle", models: snapshot.data });
      })
      .catch(() => {
        // An unavailable snapshot leaves explicit discovery available.
      });
    return () => {
      retireRequests();
      unsubscribe();
    };
  }, []);

  // Only an explicit dropdown open or refresh asks Codex for the model list.
  // Listing never selects a model, even when Codex reports a default.
  const discover = async () => {
    if (sealed || loading) return;
    const request = ++generation.current;
    setInventory({ state: "loading", models: [] });
    try {
      const { data } = await window.electronAPI.personalInference.codexModels();
      if (request !== generation.current) return;
      setInventory({ state: data.length ? "idle" : "empty", models: data });
      if (!data.length) setOpen(false);
    } catch {
      if (request !== generation.current) return;
      setInventory({ state: "failed", models: [] });
      setOpen(false);
    }
  };
  const selected = models.find((entry) => entry.model === selectedModel);
  const placeholder = loading
    ? t("common.loading")
    : models.length
      ? t("routes.state.chooseModel")
      : t("reasoning.codex.listModels");
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-foreground">
          {t("staging.model")}
        </label>
        {(models.length > 0 || loading) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 gap-1.5 px-2"
            title={t("reasoning.codex.listModelsTitle")}
            disabled={loading || sealed}
            onClick={() => void discover()}
          >
            {loading ? (
              <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
            ) : (
              <RefreshCw aria-hidden className="size-3.5" />
            )}
            {t("personal.refreshModels")}
          </Button>
        )}
      </div>
      <Select
        open={open && !sealed}
        value={selectedModel}
        disabled={sealed}
        onOpenChange={(next) => {
          setOpen(next);
          if (next && !models.length) void discover();
        }}
        onValueChange={onSelect}
      >
        <SelectTrigger
          id={id}
          data-action="codex-models"
          aria-busy={loading}
          title={t("reasoning.codex.listModelsTitle")}
          className="h-9 min-w-0 gap-2 rounded-lg border-input-border bg-background px-3 text-start focus:ring-ring dark:border-input-border"
        >
          <SelectValue placeholder={placeholder}>
            {selected?.displayName || selectedModel}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-h-[min(18rem,var(--radix-select-content-available-height))] w-[var(--radix-select-trigger-width)]">
          {loading && (
            <p role="status" className="px-3 py-2 text-sm">
              {t("common.loading")}
            </p>
          )}
          {models.map(({ model, displayName, isDefault }) => (
            <SelectItem key={model} value={model} textValue={displayName || model}>
              <bdi className="break-all">{displayName || model}</bdi>
              {isDefault && (
                <span className="ms-2 text-xs text-muted-foreground">
                  {t("reasoning.codex.defaultModel")}
                </span>
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {sealed ? (
        <p role="status">{t("staging.blocked.sealed")}</p>
      ) : state === "failed" || state === "empty" ? (
        <p role="alert" className="text-xs text-destructive">
          {t(state === "failed" ? "setupFlow.cleanup.modelListFailed" : "reasoning.codex.noModels")}
        </p>
      ) : selectedModel && models.length > 0 && !selected ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("reasoning.codex.unavailable")}
        </p>
      ) : null}
    </div>
  );
}
