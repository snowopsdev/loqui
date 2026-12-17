import { isEnterpriseProvider } from "../../../models/ModelRegistry";
import { stageDraftSetup } from "../../../stores/routeDraftStore";
import OpenAICompatiblePanel from "../../OpenAICompatiblePanel";
import CodexModelPicker from "../../CodexModelPicker";
import { ProviderSelect, type ProviderOption } from "../../ui/ProviderSelect";
import CodexConnection from "../../CodexConnection";
import EnterpriseProviderConfig from "../../EnterpriseProviderConfig";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { providerDisplayLabel } from "../../../lib/locality";
import { useResolvedRoutes, type CredentialId, type RouteId } from "../../../lib/routes";
import type { RouteTarget } from "../../../lib/routePlanner";
import { useRouteDraftStore } from "../../../stores/routeDraftStore";
import { saveSecret, useSettingsStore, type SettingsState } from "../../../stores/settingsStore";
import ApiKeyInput, { type AcknowledgedSecretSave } from "../../ui/ApiKeyInput";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { stepLinear } from "../../ui/rovingNav";
import { EndpointDraft } from "./EndpointDraft";
import {
  OPENROUTER_OPTIONS,
  capabilityOf,
  credentialFor,
  hasSavedCredential,
  modelsForRoute,
  providersForRoute,
  setsUpInEditor,
  type StagedModelOption,
} from "./providerCatalog";
import { useRouteChange } from "./useRouteChange";
import { routeDraftTarget } from "./stagedTarget";

export interface StagedCredentialInput {
  storeKey: string;
  label: string;
  value: string;
  // R2-3: the exact ApiKeyInput callback type. Never cast, never dropped.
  save: AcknowledgedSecretSave;
}
export interface StagedRoutePanelViewProps {
  routeId: RouteId;
  target: RouteTarget;
  providers: ProviderOption[];
  credential: { credentialId: CredentialId; inputs: StagedCredentialInput[] } | null;
  models: StagedModelOption[];
  sharedServerUrl: string | null;
  onTarget: (target: RouteTarget) => void;
  // R2-9: provider setup that readiness needs (Task 9: Codex sign-in, enterprise fields).
  setup?: ReactNode;
}

// A typed model id for providers without a registry list (OpenRouter). A local draft until "Use this model".
function ModelIdDraft({ value, onUse }: { value: string; onUse: (model: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {t("staging.modelId")}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          dir="ltr"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="h-8 max-w-xs text-sm"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-action="use-model"
          disabled={!draft.trim() || draft.trim() === value}
          onClick={() => onUse(draft.trim())}
        >
          {t("staging.useModel")}
        </Button>
      </div>
    </div>
  );
}

export function StagedRoutePanelView({
  routeId,
  target,
  providers,
  credential,
  models,
  sharedServerUrl,
  onTarget,
  setup,
}: StagedRoutePanelViewProps) {
  const { t, i18n } = useTranslation();
  const modelRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [focusedModel, setFocusedModel] = useState<string | null>(null);
  const selectedModel = models.findIndex((option) => option.id === target.model);
  const focusedIndex = models.findIndex((option) => option.id === focusedModel);
  const tabStop = focusedIndex >= 0 ? focusedIndex : Math.max(0, selectedModel);
  const chosen = target.mode === "providers" ? target.provider : "";
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    // The review footer can push the next field below the fold, particularly
    // in Routing. Leave keyboard focus where it is and skip retained tabs.
    if (panel.current?.getClientRects?.().length) {
      panel.current.scrollIntoView({ block: "nearest" });
    }
  }, [routeId, target.mode, chosen]);
  if (target.mode === "local") return null;
  const task = t(`routes.names.${routeId}`);
  const text = capabilityOf(routeId) !== "speech";
  const model = target.model ?? "";
  const openRouterKey = chosen === "openrouter" ? credential?.inputs[0] : undefined;
  const chooseModel = (model: string) => onTarget({ mode: "providers", provider: chosen, model });
  return (
    <section
      ref={panel}
      aria-label={
        target.mode === "providers"
          ? t("staging.cloud.title", { task })
          : t("staging.server.title", { task })
      }
      className="scroll-mb-3 space-y-3 rounded-lg border border-dashed border-locality-remote/70 bg-locality-remote/5 px-4 py-3 text-xs text-foreground"
    >
      {target.mode === "self-hosted" ? (
        <div>
          <p className="text-sm font-semibold">{t("staging.server.title", { task })}</p>
          <p className="mt-1 text-muted-foreground">{t("staging.server.body")}</p>
        </div>
      ) : (
        <ProviderSelect
          providers={providers}
          selectedId={chosen}
          onSelect={(provider) => onTarget({ mode: "providers", provider })}
        />
      )}
      {isEnterpriseProvider(chosen) && (
        <p className="text-muted-foreground">
          {t("staging.setupHere", { provider: providerDisplayLabel(chosen, t) })}
        </p>
      )}
      {setup}
      {openRouterKey ? (
        <OpenAICompatiblePanel
          {...OPENROUTER_OPTIONS}
          apiKey={openRouterKey.value}
          saveApiKey={openRouterKey.save}
          model={model}
          onSelectModel={chooseModel}
        />
      ) : (
        credential?.inputs.map((input) => (
          <ApiKeyInput
            key={input.storeKey}
            apiKey={input.value}
            credentialId={credential.credentialId}
            setApiKey={input.save}
            label={input.label}
          />
        ))
      )}
      {/* R2-9: the model is chosen here, before Apply; picking one re-plans the draft and commits nothing. */}
      {target.mode === "providers" && chosen && chosen !== "custom" && models.length > 0 && (
        <div
          role="radiogroup"
          aria-label={t("staging.model")}
          className="flex flex-wrap gap-1.5"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setFocusedModel(null);
          }}
        >
          <span aria-hidden className="basis-full font-medium">
            {t("staging.model")}
          </span>
          {models.map((option, index) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={model === option.id}
              tabIndex={index === tabStop ? 0 : -1}
              ref={(element) => {
                modelRefs.current[index] = element;
              }}
              onFocus={() => setFocusedModel(option.id)}
              onKeyDown={(event) => {
                const direction =
                  event.currentTarget.closest("[dir]")?.getAttribute("dir") ?? i18n?.dir?.();
                const next = stepLinear(
                  index,
                  event.key,
                  models.map(() => false),
                  direction === "rtl"
                );
                if (next === index) return;
                event.preventDefault();
                setFocusedModel(models[next].id);
                modelRefs.current[next]?.focus();
              }}
              onClick={() => chooseModel(option.id)}
              className={`inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                model === option.id
                  ? "border-ring bg-background ring-1 ring-ring"
                  : "border-muted-foreground bg-background"
              }`}
            >
              {option.name}
            </button>
          ))}
        </div>
      )}
      {/* The enterprise clouds take their deployment or model id in Task 9's setup slot. */}
      {target.mode === "providers" &&
        chosen &&
        chosen !== "custom" &&
        models.length === 0 &&
        !setsUpInEditor(chosen) &&
        (openRouterKey ? (
          <details className="space-y-2">
            <summary className="cursor-pointer text-muted-foreground">
              {t("reasoning.enterprise.customModelId")}
            </summary>
            <ModelIdDraft value={model} onUse={chooseModel} />
          </details>
        ) : (
          <ModelIdDraft key={chosen} value={model} onUse={chooseModel} />
        ))}
      {target.mode === "providers" && chosen === "custom" && (
        <EndpointDraft
          label={t("staging.endpointUrl")}
          url={target.baseUrl ?? ""}
          urlPlaceholder="https://your-endpoint.example/v1"
          model={model}
          modelLabel={t("staging.modelId")}
          modelPlaceholder={text ? "gpt-4o-mini" : "whisper-1"}
          useLabel={t("staging.useEndpoint")}
          onUse={({ url, model: next }) =>
            onTarget({
              mode: "providers",
              provider: "custom",
              baseUrl: url,
              ...(next ? { model: next } : {}),
            })
          }
        />
      )}
      {target.mode === "self-hosted" && sharedServerUrl !== null && (
        <p className="text-muted-foreground">
          {t("staging.sharedWithDictation", { url: sharedServerUrl || "—" })}
        </p>
      )}
      {target.mode === "self-hosted" && sharedServerUrl === null && (
        <EndpointDraft
          label={t("staging.serverUrl")}
          url={target.remoteUrl}
          urlPlaceholder={
            capabilityOf(routeId) === "speech"
              ? "http://localhost:8178"
              : "http://localhost:11434/v1"
          }
          model={model}
          modelLabel={t("staging.modelId")}
          modelPlaceholder={text ? "llama3" : "whisper-large-v3-turbo"}
          useLabel={t("staging.useServer")}
          onUse={({ url, model: next }) =>
            onTarget({ mode: "self-hosted", remoteUrl: url, ...(next ? { model: next } : {}) })
          }
        />
      )}
    </section>
  );
}

// A draft replaces the current picker in place. Showing both would let a
// second editor change the live route underneath the pending review.
export function StagedRoutePanel({
  routeId,
  children,
}: {
  routeId: RouteId;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const draft = useRouteDraftStore((s) => s.draft);
  const draftIdentity = useRouteDraftStore((s) => s.draftIdentity);
  const settings = useSettingsStore();
  useResolvedRoutes(); // local facts and canonical settings keep the prospective setup live
  const { requestDraftTarget, copy } = useRouteChange();
  const target = draft ? routeDraftTarget(draft, copy, routeId) : null;
  if (!draft || !target || target.mode === "local") return children ?? null;
  const providers = providersForRoute(routeId).map((id): ProviderOption => {
    const spec = credentialFor(routeId, id);
    return {
      id,
      name: providerDisplayLabel(id, t),
      key:
        spec === null
          ? "none"
          : hasSavedCredential(spec, settings as SettingsState)
            ? "saved"
            : "missing",
    };
  });
  const chosen = target.mode === "providers" ? target.provider : "";
  const spec = chosen ? credentialFor(routeId, chosen) : null;
  return (
    <StagedRoutePanelView
      routeId={routeId}
      target={target}
      providers={providers}
      credential={
        spec && !isEnterpriseProvider(chosen)
          ? {
              credentialId: spec.credentialId,
              inputs: spec.fields.map((field) => ({
                storeKey: field.storeKey as string,
                label: t(field.labelKey),
                value: String(settings[field.storeKey as keyof SettingsState] ?? ""),
                // I3, R2-3: the acknowledged save's promise is returned to ApiKeyInput unchanged.
                save: (value: string) => saveSecret(field.storeKey, value),
              })),
            }
          : null
      }
      models={modelsForRoute(routeId, chosen)}
      setup={
        chosen === "codex" ? (
          <CodexConnection>
            <CodexModelPicker
              selectedModel={target.model ?? ""}
              onSelect={(model) =>
                void requestDraftTarget(
                  draft.routeId,
                  { mode: "providers", provider: "codex", model },
                  routeId
                )
              }
            />
          </CodexConnection>
        ) : isEnterpriseProvider(chosen) ? (
          <EnterpriseProviderConfig
            key={JSON.stringify([routeId, draftIdentity, chosen])}
            provider={chosen}
            reasoningModel={target.model ?? ""}
            onSelectModel={(model) =>
              void requestDraftTarget(
                draft.routeId,
                { mode: "providers", provider: chosen, model },
                routeId
              )
            }
            onRoutePatch={(patch) => void stageDraftSetup(draft.routeId, patch)}
            pending={draft.kind === "patch" ? draft.patch : draft.setup}
            testConnection={false}
          />
        ) : undefined
      }
      sharedServerUrl={
        routeId === "uploadStt" && target.mode === "self-hosted" ? target.remoteUrl : null
      }
      // Every choice re-plans: a device result applies now, anything else re-stages
      // (keeping setup typed for the same provider, Task 7).
      onTarget={(next) => void requestDraftTarget(draft.routeId, next, routeId)}
    />
  );
}
