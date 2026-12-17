import React from "react";
import { useTranslation } from "react-i18next";
import type { RouteState } from "../../lib/routeGraph";
import type { InferenceMode } from "../../types/electron";
import { RouteStateChip } from "../settings/routing/RouteChips";
import { stepLinear } from "./rovingNav";
import { SettingsControlLabel } from "./settingsControlLabel";
import { useSettingsLayout } from "./useSettingsLayout";

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}

export const SettingsSection: React.FC<SettingsSectionProps> = ({
  title,
  description,
  children,
  className = "",
}) => {
  return (
    <div className={`space-y-3 ${className}`}>
      <div>
        <h3 className="text-xs font-semibold text-foreground tracking-tight">{title}</h3>
        {description && (
          <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">{description}</p>
        )}
      </div>
      {children}
    </div>
  );
};

interface SettingsRowProps {
  label: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

export const SettingsRow: React.FC<SettingsRowProps> = ({
  label,
  description,
  children,
  className = "",
}) => {
  const { isCompact } = useSettingsLayout();
  const labelId = React.useId();

  return (
    <SettingsControlLabel.Provider value={labelId}>
      <div
        className={`flex ${
          isCompact ? "flex-col items-start gap-2" : "items-center justify-between gap-4"
        } ${className}`}
      >
        <div className="min-w-0 flex-1">
          <p id={labelId} className="text-xs font-medium text-foreground">
            {label}
          </p>
          {description && (
            <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">{description}</p>
          )}
        </div>
        <div className={isCompact ? "" : "shrink-0"}>{children}</div>
      </div>
    </SettingsControlLabel.Provider>
  );
};

export function SettingsPanel({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-lg border border-border/70 dark:border-border-subtle/70 bg-card/50 dark:bg-surface-2/50 backdrop-blur-sm divide-y divide-border/60 dark:divide-border-subtle/50 ${className}`}
    >
      {children}
    </div>
  );
}

export function SettingsPanelRow({
  children,
  className = "",
  settingId,
}: {
  children: React.ReactNode;
  className?: string;
  settingId?: string;
}) {
  const { isCompact } = useSettingsLayout();

  return (
    <div
      data-setting-id={settingId}
      className={`${isCompact ? "px-3 py-2.5" : "px-4 py-3"} ${className}`}
    >
      {children}
    </div>
  );
}

export function SectionHeader({
  title,
  description,
  note,
}: {
  title?: string;
  description?: string;
  note?: string | false;
}) {
  return (
    <div className="mb-3">
      {title && <h3 className="text-xs font-semibold text-foreground tracking-tight">{title}</h3>}
      {description && (
        <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">{description}</p>
      )}
      {note && <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">{note}</p>}
    </div>
  );
}

export interface InferenceModeOption {
  id: InferenceMode;
  disabled?: boolean;
  badge?: string;
  label: string;
  description: string;
  icon: React.ReactNode;
}

export function InferenceModeSelector({
  label,
  modes,
  activeMode,
  onSelect,
  routeState,
  stagedMode = null,
}: {
  /** Accessible name of the radio group, e.g. "Dictation runs on". */
  label: string;
  modes: InferenceModeOption[];
  activeMode: InferenceMode | null;
  onSelect: (mode: InferenceMode) => void;
  /** State of the route the applied mode resolves to; shown next to "Current". */
  routeState?: RouteState;
  /** A mode staged behind Apply (Task 8). It is the checked radio; the applied one stays "Current". */
  stagedMode?: InferenceMode | null;
}) {
  const { t, i18n } = useTranslation();
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const [focusIndex, setFocusIndex] = React.useState<number | null>(null);
  const rtl = (i18n?.dir?.() ?? "ltr") === "rtl";
  const disabled = modes.map((mode) => !!mode.disabled);
  const checkedId = stagedMode ?? activeMode;
  const checkedIndex = modes.findIndex((mode) => mode.id === checkedId);
  const anchor = checkedIndex >= 0 ? checkedIndex : Math.max(0, disabled.indexOf(false));
  const tabStop =
    focusIndex !== null && focusIndex < modes.length && !disabled[focusIndex] ? focusIndex : anchor;
  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const next = stepLinear(index, event.key, disabled, rtl);
    if (next === index) return;
    event.preventDefault();
    setFocusIndex(next);
    refs.current[next]?.focus();
  };

  return (
    <SettingsPanel className="@container overflow-hidden">
      <div
        role="radiogroup"
        aria-label={label}
        className="grid divide-y divide-border/60 dark:divide-border-subtle/50 @xl:grid-flow-col @xl:auto-cols-fr @xl:divide-x @xl:divide-y-0"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setFocusIndex(null);
        }}
      >
        {modes.map((mode, index) => {
          const isChecked = index === checkedIndex;
          const isCurrent = activeMode === mode.id;
          const isStaged = stagedMode === mode.id && stagedMode !== activeMode;
          const isDisabled = !!mode.disabled;
          return (
            <button
              key={mode.id}
              role="radio"
              aria-checked={isChecked}
              tabIndex={index === tabStop ? 0 : -1}
              type="button"
              aria-disabled={isDisabled || undefined}
              ref={(el) => {
                refs.current[index] = el;
              }}
              onClick={() => {
                if (!isDisabled && !isStaged) onSelect(mode.id);
              }}
              onFocus={() => setFocusIndex(index)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={`flex min-w-0 flex-col gap-1.5 px-3.5 py-3 text-start outline-none transition-colors duration-[var(--motion-fast)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                isChecked ? "bg-[var(--ms-selected)]" : ""
              } ${isDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-foreground/5"}`}
            >
              <div className="flex w-full items-center gap-2">
                <span className={isChecked ? "text-ring" : "text-muted-foreground"}>
                  {mode.icon}
                </span>
                <span className="min-w-0 flex-1 text-[13px] font-semibold text-foreground">
                  {mode.label}
                </span>
                <div
                  aria-hidden="true"
                  className={`grid size-4 shrink-0 place-items-center rounded-full border-2 ${
                    isChecked ? "border-ring bg-ring" : "border-muted-foreground"
                  }`}
                >
                  {isChecked && <div className="size-1.5 rounded-full bg-primary-foreground" />}
                </div>
              </div>
              <p className="text-xs leading-snug text-muted-foreground">{mode.description}</p>
              <div className="mt-auto flex flex-wrap items-center gap-1.5 empty:hidden">
                {isCurrent && !isDisabled && (
                  <span className="rounded-sm bg-muted px-1.5 py-px text-xs font-medium text-foreground">
                    {t("routes.selection.current")}
                  </span>
                )}
                {isCurrent && routeState && (
                  <RouteStateChip state={routeState} className="h-5 px-0" />
                )}
                {isStaged && (
                  <span className="rounded-sm border border-dashed border-locality-remote px-1.5 py-px text-xs font-medium text-foreground">
                    {t("routes.selection.staged")}
                  </span>
                )}
                {isDisabled && mode.badge && (
                  <span className="rounded-sm bg-muted/80 px-1.5 py-px text-xs font-medium text-muted-foreground dark:bg-surface-3">
                    {mode.badge}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </SettingsPanel>
  );
}
