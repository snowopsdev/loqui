import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/button";
import { Check, ChevronDown, CircleCheck, Copy, FolderOpen, Terminal } from "./icons";
import { writeClipboardText } from "../utils/writeClipboardText";
import type { CodexDiagnostics, PersonalInferenceAPI } from "../services/ai/personalInferenceTypes";
import codexPolicy from "../config/codex.json";
import {
  ensureRouteFactsSubscribed,
  refreshRouteFacts,
  useRouteFactsStore,
} from "../stores/routeFactsStore";

type Status = Awaited<ReturnType<PersonalInferenceAPI["codexStatus"]>>;

function connectionError(error: Error) {
  return error.message.replace(
    /^Error invoking remote method ['"]personal-inference:codex-[\w-]+['"]:\s*(?:Error:\s*)?/i,
    ""
  );
}

function DiagnosticsResult({ result }: { result: CodexDiagnostics }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const ok = result.outcome === "compatible";
  const manual = result.source === "manual";
  const copyReport = async () => {
    // Only fixed tags and validated version numbers. The local path, account,
    // raw environment, and CLI / IPC error output must never enter the report.
    const report = [
      `Loqui · Codex CLI (${result.platform} ${result.arch})`,
      `Result: ${result.outcome}`,
      `Version: ${result.version ?? "unknown"} (minimum ${result.minimumVersion})`,
      `Source: ${result.source ?? "none"}`,
      `Checked: ${result.searched.join(", ")}`,
    ];
    setCopied(await writeClipboardText(report.join("\n")));
  };
  return (
    <div className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm" role="status">
      <p className="font-medium" dir="ltr">
        Codex CLI {result.version}{" "}
        {result.source && (
          <>
            · <bdi>{manual ? t("codexConnection.diagnostics.manual") : result.source}</bdi>
          </>
        )}
      </p>
      {result.location && (
        <code className="block select-text break-all text-xs text-muted-foreground" dir="ltr">
          {result.selectedLocation ? (
            <>
              {result.selectedLocation}
              <br />→ {result.location}
            </>
          ) : (
            result.location
          )}
        </code>
      )}
      <p>
        {t(`codexConnection.diagnostics.${result.outcome}`, {
          minimumVersion: result.minimumVersion,
          checkStatus: t("codexConnection.checkStatus"),
        })}
      </p>
      {!ok && (
        <div className="text-xs text-muted-foreground">
          {t("codexConnection.diagnostics.terminal")}
          <code dir="ltr" className="block select-text break-words text-foreground">
            command -v codex &amp;&amp; codex --version
          </code>
        </div>
      )}
      {!manual && (
        <p className="text-xs text-muted-foreground">
          {t("codexConnection.diagnostics.searched", { sources: result.searched.join(", ") })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => void copyReport()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? t("common.copied") : t("codexConnection.diagnostics.copy")}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t(
            copied === false
              ? "codexConnection.diagnostics.copyFailed"
              : "codexConnection.diagnostics.privacy"
          )}
        </span>
      </div>
    </div>
  );
}

export default function CodexConnection({
  children,
  onSignedInChange,
  onStatusChecked,
  checkStatusOnMount = false,
}: {
  children?: ReactNode;
  /** Called when a later status refresh finds the ChatGPT account signed in or out. */
  onSignedInChange?: (signedIn: boolean) => void;
  /** Setup may re-read the passive model catalog after an explicit status check. */
  onStatusChecked?: () => void;
  /**
   * Read status when mounted. Only onboarding opts in (OnboardingFlow.tsx; Plan 05
   * owns that step). Settings never does: codexStatus starts the Codex app server
   * (codexAppServer.js:359-367) and may ask GitHub to verify the release (codexCli.js:309-340).
   */
  checkStatusOnMount?: boolean;
} = {}) {
  const { t } = useTranslation();
  // Main-confirmed presence (Task 2 stats the Codex profile's auth.json: no
  // process, no network). null until main has listed credentials.
  const storedAccount = useRouteFactsStore((s) => s.facts.credentials?.get("codex") ?? null);
  const [status, setStatus] = useState<Status | null>(null);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diagnostics, setDiagnostics] = useState<CodexDiagnostics | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);
  const api = window.electronAPI?.personalInference;
  const signedInRef = useRef<boolean | null>(null);
  const onSignedInChangeRef = useRef(onSignedInChange);
  onSignedInChangeRef.current = onSignedInChange;
  const onStatusCheckedRef = useRef(onStatusChecked);
  onStatusCheckedRef.current = onStatusChecked;
  const mountedRef = useRef(false);
  const refreshSeqRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    ensureRouteFactsSubscribed();
  }, []);
  const refresh = useCallback(async () => {
    if (!api) return;
    const seq = ++refreshSeqRef.current;
    const next = await api.codexStatus();
    // A read that finishes after unmount, or after a newer read began, is stale:
    // it must not update state or tell the owner about an account change.
    if (!mountedRef.current || seq !== refreshSeqRef.current) return;
    setStatus(next);
    setDiagnostics(null);
    onStatusCheckedRef.current?.();
    const signedIn = next.account?.type === "chatgpt";
    // The first read only establishes the baseline; later changes are reported.
    if (signedInRef.current !== null && signedInRef.current !== signedIn)
      onSignedInChangeRef.current?.(signedIn);
    signedInRef.current = signedIn;
    // A successful explicit read can be the first read after Connect. Its
    // baseline callback remains unchanged, but setup still needs main's local
    // auth.json presence even when login completed before that first reply.
    void refreshRouteFacts(["credentials"]);
    if (signedIn) {
      setLoginId(null);
      try {
        const limits = await api.codexRateLimits();
        if (!mountedRef.current || seq !== refreshSeqRef.current) return;
        const percentages = [
          limits.rateLimits?.primary?.usedPercent,
          limits.rateLimits?.secondary?.usedPercent,
        ].filter((value) => typeof value === "number") as number[];
        setRemaining(percentages.length ? Math.max(0, 100 - Math.max(...percentages)) : null);
      } catch {
        if (mountedRef.current && seq === refreshSeqRef.current) setRemaining(null);
      }
    } else setRemaining(null);
  }, [api]);
  // Onboarding only; see checkStatusOnMount.
  useEffect(() => {
    if (checkStatusOnMount) void refresh().catch((error) => setError(connectionError(error)));
  }, [checkStatusOnMount, refresh]);
  // Account events follow an explicit sign-in or sign-out (the app server runs
  // only after one of the buttons below), so they still refresh.
  useEffect(
    () =>
      api?.onTextEvent((event) => {
        if (event.type !== "account") return;
        if (event.method === "account/login/completed" && event.params?.success === false) {
          setLoginId(null);
          setError(String(event.params.error || t("codexConnection.loginFailed")));
        }
        void refresh().catch((error) => setError(connectionError(error)));
      }),
    [api, refresh, t]
  );
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setDiagnostics(null);
    setError("");
    try {
      await fn();
    } catch (error) {
      setError(connectionError(error as Error));
    } finally {
      setBusy(false);
    }
  };
  const diagnose = () =>
    run(async () => {
      setChecking(true);
      try {
        setDiagnostics(await api.codexDiagnostics());
      } catch {
        setError(t("codexConnection.diagnostics.failed"));
      } finally {
        setChecking(false);
      }
    });
  const changeCli = async (reset: boolean) => {
    setBusy(true);
    try {
      const change = await (reset ? api.codexResetCli() : api.codexChooseCli());
      if (!change || !mountedRef.current) return;
      if ("reason" in change) {
        setError(
          t(`codexConnection.diagnostics.${change.reason}`, {
            minimumVersion: codexPolicy.minimumVersion,
          })
        );
        return;
      }
      // A failed status check for the previous location must not disable Connect.
      ++refreshSeqRef.current;
      setStatus((previous) => (previous?.available === false ? null : previous));
      setError("");
      setDiagnostics(change.diagnostics);
    } catch {
      setError(t("codexConnection.diagnostics.failed"));
    } finally {
      setBusy(false);
    }
  };
  // Sign-in and sign-out are explicit, so the status read that follows them is too.
  const action = (fn: () => Promise<unknown>) =>
    run(async () => {
      await fn();
      await refresh();
    });
  // A read status wins over the stored presence (a stale auth.json reads as signed out).
  const signedIn = status ? status.account?.type === "chatgpt" : storedAccount === true;
  return (
    <div className={children ? "space-y-2" : "space-y-3 rounded-lg border p-4"}>
      {signedIn && children}
      {!signedIn && (
        <div className="space-y-1">
          <div className="text-sm font-medium">{t("codexConnection.title")}</div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("codexConnection.description", { minimumVersion: codexPolicy.minimumVersion })}
          </p>
        </div>
      )}
      <details key={String(signedIn)} open={!signedIn} className="group/account text-xs">
        {signedIn ? (
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <CircleCheck aria-hidden className="size-3.5 shrink-0 text-locality-device" />
            <span className="min-w-0 break-words">
              {status?.account?.type === "chatgpt"
                ? t("codexConnection.connected", {
                    account: status.account.email || status.account.planType || "ChatGPT",
                  })
                : t("codexConnection.signedInStored")}
            </span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0 group-open/account:rotate-180" />
          </summary>
        ) : (
          <summary className="hidden" />
        )}
        {remaining !== null && signedIn && (
          <p className="py-1 text-xs text-muted-foreground">
            {t("codexConnection.remaining", { percent: Math.round(remaining) })}
          </p>
        )}
        {loginId && !signedIn && <p className="text-sm">{t("codexConnection.waiting")}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {!signedIn &&
            (loginId ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    await api.codexCancelLogin(loginId);
                    setLoginId(null);
                  })
                }
              >
                {t("codexConnection.cancel")}
              </Button>
            ) : (
              // Connect is the explicit action that starts Codex; only a status read that
              // found Codex unavailable disables it.
              <Button
                disabled={busy || status?.available === false}
                onClick={() =>
                  void action(async () => {
                    const login = await api.codexLogin();
                    setLoginId(login.loginId);
                  })
                }
              >
                {t("codexConnection.connect")}
              </Button>
            ))}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            data-action="codex-check-status"
            title={t("codexConnection.checkStatusTitle")}
            onClick={() => void run(refresh)}
          >
            {t("codexConnection.checkStatus")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            size="sm"
            data-action="codex-diagnostics"
            title={t("codexConnection.diagnostics.title")}
            onClick={() => void diagnose()}
          >
            <Terminal aria-hidden />
            {t(
              checking ? "codexConnection.diagnostics.running" : "codexConnection.diagnostics.run"
            )}
          </Button>
          {signedIn && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void action(() => api.codexLogout())}
            >
              {t("codexConnection.disconnect")}
            </Button>
          )}
        </div>
      </details>
      {diagnostics && (
        <DiagnosticsResult
          key={diagnostics.source + ":" + diagnostics.location}
          result={diagnostics}
        />
      )}
      {(error || (!diagnostics && status?.error)) && (
        <p className="text-sm text-destructive" role="alert">
          {error || status.error}
        </p>
      )}
      {!loginId && (diagnostics || error || status?.error) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            data-action="codex-choose-cli"
            onClick={() => void changeCli(false)}
          >
            <FolderOpen aria-hidden />
            {t("codexConnection.diagnostics.choose")}
          </Button>
          {diagnostics?.source === "manual" && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              data-action="codex-reset-cli"
              onClick={() => void changeCli(true)}
            >
              {t("codexConnection.diagnostics.automatic")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
