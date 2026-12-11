import "./ThanksSheet.css";
import { useRef } from "react";
import { Check, Copy, Heart, MessageSquare, Star } from "lucide-react";
import { Mascot, TelegramIcon, XShareIcon } from "../../../components/icons";
import { selection } from "../../../platform/haptics";
import { opener } from "../../../services/opener";
import {
  canShowGitHub,
  canShowSupporter,
  GITHUB_REPO_URL,
  shareDisplay,
  telegramShareUrl,
  useCopyShareLink,
  xShareUrl,
} from "../../../services/thanks";
import { usePhone } from "../PhoneContext";
import { Button } from "../ui/buttons";
import { PhIcon } from "../ui/icons";
import { Sheet, useCloseSheet } from "../ui/Sheet";

export type ThanksSheetProps = Record<string, never>;

/**
 * One-time Thank-You sheet on phones and foldables ("Paper & Glass", docs/mobile-design.md).
 * Shown strictly once after a week of use when the user is idle at a tab root.
 */
export function ThanksSheet(_: { props: ThanksSheetProps }) {
  const { app } = usePhone();
  const { t, supporter, say, setSurface } = app;
  const close = useCloseSheet();
  const ranRef = useRef(false);
  const openUrl = opener(say);

  const { copied, copy } = useCopyShareLink({
    onSuccess: () => selection(),
    onError: () => say(t("feedback.copyFailed"), true),
  });

  const showGitHub = canShowGitHub();
  const showSupporter = canShowSupporter(supporter);
  const shareText = t("thanks.shareText");

  const goSurface = (next: "feedback" | "supporter") => {
    if (ranRef.current) return;
    ranRef.current = true;
    close();
    setSurface(next);
  };

  return (
    <Sheet
      variant="detached"
      label={t("thanks.heading")}
      title={
        <span className="th-title-lockup">
          <span className="th-badge" aria-hidden="true">
            <Mascot size={22} className="th-mascot" />
          </span>
          <span>{t("thanks.heading")}</span>
        </span>
      }
      className="th-sheet"
    >
      <div className="th-copy" data-thanks-sheet>
        <p>{t("thanks.body1")}</p>
        <p>{t(showGitHub ? "thanks.body2" : "thanks.body2AppStore")}</p>
      </div>

      <div className="th-actions">
        {showGitHub ? (
          <>
            <Button kind="primary" block icon={Star} onClick={() => openUrl(GITHUB_REPO_URL)}>
              {t("thanks.star")}
            </Button>
            <Button kind="clear" compact block icon={MessageSquare} onClick={() => goSurface("feedback")}>
              {t("thanks.feedback")}
            </Button>
          </>
        ) : (
          <Button kind="primary" block icon={MessageSquare} onClick={() => goSurface("feedback")}>
            {t("thanks.feedback")}
          </Button>
        )}
      </div>

      <section className="th-share" aria-label={t("thanks.shareHeading")}>
        <div className="th-share-head">
          <span className="th-share-label ph-caption">{t("thanks.shareHeading")}</span>
          <span className="th-share-url ph-caption">{shareDisplay()}</span>
        </div>
        <div className="th-share-row">
          <button type="button" className="th-share-btn ph-hit" onClick={() => openUrl(telegramShareUrl(shareText))}>
            <PhIcon icon={TelegramIcon} size={16} strokeWidth={1.6} className="th-share-icon" />
            <span>Telegram</span>
          </button>
          <button
            type="button"
            aria-label="X"
            data-icon-only=""
            className="th-share-btn ph-hit"
            onClick={() => openUrl(xShareUrl(shareText))}
          >
            <PhIcon icon={XShareIcon} size={16} strokeWidth={1.45} className="th-share-icon" />
          </button>
          <button
            type="button"
            data-copied={copied ? "" : undefined}
            className="th-share-btn ph-hit"
            onClick={() => void copy()}
          >
            <PhIcon icon={copied ? Check : Copy} size={16} strokeWidth={copied ? 2.1 : 1.6} className="th-share-icon" />
            <span className="th-copy-stack">
              <span aria-hidden={copied || undefined} className={copied ? "th-copy-hidden" : undefined}>
                {t("thanks.copyLink")}
              </span>
              <span aria-hidden={!copied || undefined} className={copied ? undefined : "th-copy-hidden"}>
                {t("thanks.copied")}
              </span>
            </span>
          </button>
        </div>
        <span role="status" className="sr-only">
          {copied ? t("thanks.copied") : ""}
        </span>
      </section>

      <div className="th-foot">
        {showSupporter && (
          <Button kind="ghost" compact className="th-supporter" onClick={() => goSurface("supporter")}>
            <Heart size={16} strokeWidth={1.75} absoluteStrokeWidth className="th-heart" aria-hidden="true" />
            {t("thanks.supporter")}
          </Button>
        )}
        <p className="th-once ph-meta">{t("thanks.once")}</p>
      </div>
    </Sheet>
  );
}
