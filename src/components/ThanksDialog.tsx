import { useId, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, Heart, MessageSquare, Star, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useBack } from "../platform/useBack";
import {
  canShowGitHub,
  canShowSupporter,
  GITHUB_REPO_URL,
  shareDisplay,
  telegramShareUrl,
  useCopyShareLink,
  xShareUrl,
} from "../services/thanks";
import type { SupporterStatus } from "../types";
import { Icon, Mascot, TelegramIcon, XShareIcon } from "./icons";
import { Button, IconButton } from "./ui/Button";

/**
 * One-time Thank-You dialog shown once after a week of using Koona Pin (desktop shell).
 * Uses Koona Pin's `--np-*` glass dialog styling, calm elevation tokens, and zero-shift
 * copy confirmation.
 */
export function ThanksDialog({
  supporter,
  onClose,
  onOpen,
  onFeedback,
  onSupporter,
  onCopyError,
}: {
  supporter: SupporterStatus | null;
  onClose: () => void;
  onOpen: (url: string) => void;
  onFeedback: () => void;
  onSupporter: () => void;
  onCopyError: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const shareHeadingId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useBack(() => closeRef.current(), true);

  const [open, setOpen] = useState(false);
  const { copied, copy } = useCopyShareLink({ onError: onCopyError });

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    setOpen(true);
    return () => {
      dialog?.close();
      if (previous?.isConnected && !document.querySelector("dialog[open]")) {
        previous.focus();
      }
    };
  }, []);

  const showGitHub = canShowGitHub();
  const showSupporter = canShowSupporter(supporter);
  const shareText = t("thanks.shareText");

  const shareBaseClass =
    "inline-flex h-[34px] items-center justify-center gap-1.5 rounded-[9px] border px-3 text-xs font-medium transition-[background-color,color,border-color] duration-150";
  const shareRestClass =
    "border-border bg-card text-ink hover:bg-hover dark:bg-secondary dark:hover:bg-secondary-hover";
  const shareCopiedClass = "border-accent/40 bg-accent-soft text-on-accent-soft";

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-thanks-dialog
      style={{ width: 460 }}
      className="app-dialog m-auto max-h-[calc(100vh-32px)] max-w-[calc(100vw-32px)] flex-col overflow-hidden p-0 text-ink outline-none open:flex"
      onCancel={(e) => {
        e.preventDefault();
        if (e.target === ref.current) closeRef.current();
      }}
      onClick={(e) => {
        if (e.target === ref.current) closeRef.current();
      }}
    >
      {open && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* Hero with Koona Pin mark and personal note */}
            <div className="flex items-start gap-4 px-6 pt-6 pb-4">
              <span
                aria-hidden="true"
                className="mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-2xl border border-hairline bg-accent-soft"
              >
                <Mascot size={26} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <h2 id={titleId} className="text-[17px] leading-[22px] font-semibold tracking-[-0.015em] text-ink">
                    {t("thanks.heading")}
                  </h2>
                  <IconButton label={t("common.close")} onClick={onClose} className="-mt-1.5 -mr-2 shrink-0">
                    <Icon icon={X} />
                  </IconButton>
                </div>
                <div id={bodyId} className="mt-2 flex flex-col gap-1.5 text-sm leading-[20px] text-muted">
                  <p>{t("thanks.body1")}</p>
                  <p>{t(showGitHub ? "thanks.body2" : "thanks.body2AppStore")}</p>
                </div>
              </div>
            </div>

            {/* Action card: Star + Feedback row, then Share link row */}
            <div className="mx-5 mb-5 overflow-hidden rounded-2xl border border-line bg-secondary dark:bg-well">
              <div className="flex flex-wrap items-center gap-2 p-3">
                {showGitHub ? (
                  <>
                    <Button
                      variant="primary"
                      size="lg"
                      className="min-w-[180px] flex-1 rounded-[9px]"
                      onClick={() => onOpen(GITHUB_REPO_URL)}
                    >
                      <Icon icon={Star} size={15} />
                      {t("thanks.star")}
                    </Button>
                    <Button
                      variant="outline"
                      size="lg"
                      className="rounded-[9px] bg-card text-ink hover:bg-hover dark:bg-secondary dark:hover:bg-secondary-hover"
                      onClick={onFeedback}
                    >
                      <Icon icon={MessageSquare} size={15} className="text-icon" />
                      {t("thanks.feedback")}
                    </Button>
                  </>
                ) : (
                  <Button variant="primary" size="lg" className="flex-1 rounded-[9px]" onClick={onFeedback}>
                    <Icon icon={MessageSquare} size={15} />
                    {t("thanks.feedback")}
                  </Button>
                )}
              </div>

              <div className="h-px bg-divider" aria-hidden="true" />

              <section aria-labelledby={shareHeadingId} className="flex flex-col gap-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span id={shareHeadingId} className="text-xs font-medium text-muted">
                    {t("thanks.shareHeading")}
                  </span>
                  <span className="text-2xs font-medium text-muted">{shareDisplay()}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className={`${shareBaseClass} ${shareRestClass} flex-none`}
                    onClick={() => onOpen(telegramShareUrl(shareText))}
                  >
                    <Icon icon={TelegramIcon} size={14} className="shrink-0 text-icon" />
                    <span>Telegram</span>
                  </button>
                  <button
                    type="button"
                    aria-label="X"
                    title="X"
                    className={`${shareBaseClass} ${shareRestClass} min-w-[40px] flex-none px-2.5`}
                    onClick={() => onOpen(xShareUrl(shareText))}
                  >
                    <Icon icon={XShareIcon} size={14} strokeWidth={1.35} className="shrink-0 text-icon" />
                  </button>
                  <button
                    type="button"
                    data-copied={copied || undefined}
                    className={`${shareBaseClass} ${copied ? shareCopiedClass : shareRestClass} min-w-[128px] flex-1`}
                    onClick={() => void copy()}
                  >
                    <Icon
                      icon={copied ? Check : Copy}
                      size={14}
                      strokeWidth={copied ? 2.1 : 1.5}
                      className={`shrink-0 ${copied ? "text-on-accent-soft" : "text-icon"}`}
                    />
                    <span className="inline-grid items-center justify-items-center">
                      <span
                        aria-hidden={copied || undefined}
                        className={`col-start-1 row-start-1 whitespace-nowrap ${copied ? "invisible" : ""}`}
                      >
                        {t("thanks.copyLink")}
                      </span>
                      <span
                        aria-hidden={!copied || undefined}
                        className={`col-start-1 row-start-1 font-semibold whitespace-nowrap ${copied ? "" : "invisible"}`}
                      >
                        {t("thanks.copied")}
                      </span>
                    </span>
                  </button>
                </div>
                <span role="status" className="sr-only">
                  {copied ? t("thanks.copied") : ""}
                </span>
              </section>
            </div>
          </div>

          {/* Calm footer strip: one-time notice + optional Support + Close */}
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-divider bg-secondary/50 px-5 py-3">
            <span className="min-w-0 text-xs text-muted">{t("thanks.once")}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              {showSupporter && (
                <button
                  type="button"
                  onClick={onSupporter}
                  className="inline-flex h-[30px] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted transition-[background-color,color] duration-150 hover:bg-hover hover:text-ink"
                >
                  <Icon icon={Heart} size={14} className="shrink-0 text-season" />
                  <span>{t("thanks.supporter")}</span>
                </button>
              )}
              <Button
                variant="outline"
                size="md"
                onClick={onClose}
                className="bg-card text-ink hover:bg-hover dark:bg-secondary dark:hover:bg-secondary-hover"
              >
                {t("common.close")}
              </Button>
            </div>
          </footer>
        </>
      )}
    </dialog>
  );
}
