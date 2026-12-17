import { useId } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Cloud } from "../icons";
import { ProviderIcon } from "./ProviderIcon";

export interface ProviderOption {
  id: string;
  name: string;
  key?: "saved" | "missing" | "none";
}

export function ProviderSelect({
  providers,
  selectedId,
  onSelect,
}: {
  providers: ProviderOption[];
  selectedId: string;
  onSelect: (provider: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const selected = providers.find((provider) => provider.id === selectedId);
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {t("staging.provider")}
      </label>
      <div className="relative flex items-center">
        <span className="pointer-events-none absolute start-3" aria-hidden="true">
          {selected ? (
            <ProviderIcon
              provider={selected.id === "codex" ? "openai" : selected.id}
              className="size-4"
            />
          ) : (
            <Cloud className="size-4" />
          )}
        </span>
        <select
          id={id}
          value={selected?.id ?? ""}
          onChange={(event) => onSelect(event.target.value)}
          className="h-9 w-full min-w-0 cursor-pointer appearance-none truncate rounded-lg border border-input-border bg-background pe-9 ps-9 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="" disabled>
            {t("routes.place.chooseProvider")}
          </option>
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
              {provider.key === "saved"
                ? ` · ${t("staging.keySaved")}`
                : provider.key === "missing"
                  ? ` · ${t("staging.noKey")}`
                  : ""}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          className="pointer-events-none absolute end-3 size-4 text-muted-foreground"
        />
      </div>
    </div>
  );
}
