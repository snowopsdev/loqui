import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2, X } from "../icons";
import { VOICE_INK } from "../dictation/voiceInk";
import { TechnicalErrorDetails } from "./TechnicalErrorDetails";
import { Button } from "./button";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { dismissNotice, runNoticeAction, type Notice } from "./notices";

/**
 * VO-R6 B: the card *is* the transcript. A one-line header names what
 * failed, the recovered words follow, selectable and draggable straight into
 * the target field, then a status line and the actions. Beside the pill the
 * card is Margin's dark ink voice surface. Primary actions use the ink Button
 * (D1: orange is for voice controls only). Only Dismiss, or an action that
 * delivered the words, removes the card; Copy never does.
 */
export function WordsFirstCard({
  notice,
  onHeight,
  hotkeyLabel = null,
  moreCount = 0,
  onShowMore,
  floating = false,
}: {
  notice: Notice;
  onHeight?: (px: number) => void;
  hotkeyLabel?: string | null;
  moreCount?: number;
  onShowMore?: () => void;
  /** Beside the pill over an arbitrary desktop: dark ink in every app theme. */
  floating?: boolean;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLElement>(null);
  const words = notice.words ?? "";
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const currentNotice = useRef(notice);
  currentNotice.current = notice;
  // "Copied" only after a clipboard confirmed the write (R2-I3).
  const { copied, copyText, confirmCopied } = useCopyFeedback(words, { resetMs: 1200 });
  const [copyFailed, setCopyFailed] = useState(false);

  useLayoutEffect(() => {
    const card = rootRef.current;
    if (!card || !onHeight) return;
    let lastHeight = 0;
    const measure = () => {
      const height = Math.ceil(Math.max(card.offsetHeight, card.scrollHeight));
      if (height > 0 && height !== lastHeight) {
        lastHeight = height;
        onHeight(height);
      }
    };
    measure();
    card.addEventListener("toggle", measure, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(card);
    return () => {
      card.removeEventListener("toggle", measure, true);
      observer?.disconnect();
    };
  }, [words, notice.title, notice.body, notice.details, copyFailed, moreCount, onHeight]);

  const copy = async () => {
    const ok = await copyText(words);
    if (!live.current || currentNotice.current !== notice) return;
    setCopyFailed(!ok);
    if (ok) confirmCopied(words);
  };
  const copyState = copyFailed ? "failed" : copied ? "copied" : "idle";
  const actions = notice.actions ?? [];
  const hasPrimary = actions.some((action) => action.primary);
  // Delivered-but-uncleaned words are amber and polite; undelivered words are an alert.
  const warning = notice.tone === "warning";

  return (
    <section
      ref={rootRef}
      className={floating ? `words-card ${VOICE_INK}` : "words-card"}
      data-tone={warning ? "warning" : undefined}
      role={warning ? "status" : "alert"}
      aria-live={warning ? "polite" : "assertive"}
    >
      <div className="words-card__header">
        <AlertTriangle size={14} aria-hidden="true" />
        <b className="words-card__title" dir="auto">
          {notice.title}
        </b>
        <button
          type="button"
          className="words-card__close"
          aria-label={t("notices.dismiss")}
          onClick={() => dismissNotice(notice.id)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <p
        className="words-card__words"
        dir="auto"
        draggable="true"
        title={t("notices.wordsCard.dragHint")}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", words);
          e.dataTransfer.effectAllowed = "copy";
          e.currentTarget.classList.add("is-drag");
        }}
        onDragEnd={(e) => e.currentTarget.classList.remove("is-drag")}
      >
        {words}
      </p>
      {notice.body ? (
        <p className="words-card__status" dir="auto">
          {notice.body}
        </p>
      ) : null}
      <div className="words-card__actions">
        {actions.map((action) => (
          <Button
            key={action.label}
            size="sm"
            variant={action.primary ? "default" : "secondary"}
            disabled={notice.busy}
            aria-keyshortcuts={action.primary && hotkeyLabel ? "Alt+Enter" : undefined}
            onClick={() => void runNoticeAction(notice.id, action)}
          >
            {notice.busy && action.primary && (
              <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
            )}
            {action.label}
          </Button>
        ))}
        <Button
          size="sm"
          variant="secondary"
          data-copy=""
          data-copy-state={copyState}
          onClick={() => void copy()}
        >
          {copyState === "failed"
            ? t("notices.wordsCard.copyFailed")
            : copyState === "copied"
              ? t("notices.wordsCard.copied")
              : t("notices.wordsCard.copy")}
        </Button>
        {hasPrimary && hotkeyLabel ? (
          <kbd className="words-card__kbd" aria-hidden="true">
            {hotkeyLabel}
          </kbd>
        ) : null}
      </div>
      {copyFailed ? (
        <p className="words-card__copy-failed">{t("notices.wordsCard.copyFailedHint")}</p>
      ) : null}
      {moreCount > 0 && onShowMore ? (
        <button type="button" className="words-card__more" onClick={onShowMore}>
          {t("notices.wordsCard.more", { count: moreCount })}
        </button>
      ) : null}
      <TechnicalErrorDetails details={notice.details} />
      {warning ? null : <p className="words-card__hint">{t("notices.wordsCard.hint")}</p>}
    </section>
  );
}
