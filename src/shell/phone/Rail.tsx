import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Plus, Settings } from "lucide-react";
import { selection } from "../../platform/haptics";
import { useBack } from "../../platform/useBack";
import { TABS } from "./navigation/stack";
import { usePhone, usePrimary } from "./PhoneContext";
import { CircleButton } from "./ui/buttons";
import { glass } from "./ui/Glass";
import { TAB_ICONS, tabLabel } from "./ui/NavPill";
import { PhIcon } from "./ui/icons";
import { useLongPress } from "./ui/useLongPress";
import { openSettings } from "./you/settingsRoute";

/**
 * The Fold's vertical rail (docs/mobile-design.md, "Foldables"; FL1R/FL2R, mirrored in FL1/FL2): a
 * floating chrome-glass pill 72 wide, clear of the edge's back-gesture strip and anchored low above
 * the gesture inset, on the side the person holds (`data-hand` on the shell's root). On top the
 * four places (Inbox with its count; the open one on an accent-soft pill), a hairline, then the
 * thumb part: the screen's primary action as a flat accent circle (Read on a bookmark, Save on a
 * post; none when the screen offers none) and the ink "+" at the very bottom. No labels; a long
 * press anywhere on it opens a small popover to move the controls to the other side (FL3). The
 * account cluster stands above it, on the same side (owner, 19 October: at the top of the list it
 * looked out of place), upright to keep the rail's width.
 *
 * On iPhone Duo (iOS 27.1) the rail stands in the system's vertical bar instead, where UIKit puts
 * its tab bar, on both displays (frames DU1–DU4): no account cluster (it stays in the headers) and
 * no popover, since the controls do not change sides there. On the outer display it shows where
 * the nav pill would (`hidden`: a pushed screen, the keyboard), and in the reader, whose drop takes
 * the "+" slot (`thumb`): the rail stays where it is on every screen.
 */
export function Rail({
  account,
  hidden = false,
  inert: sheetInert = false,
  thumb,
}: {
  account: ReactNode;
  hidden?: boolean;
  inert?: boolean;
  thumb?: (el: HTMLElement | null) => void;
}) {
  const { app, stack, sheets, keyboardUp, bar } = usePhone();
  const primary = usePrimary();
  const { t } = app;
  const [menu, setMenu] = useState(false);
  const away = keyboardUp || hidden;
  const blocked = away || sheetInert;
  useEffect(() => {
    if (blocked) setMenu(false);
  }, [blocked]);
  const press = useLongPress(
    () => {
      if (bar) return;
      void selection();
      setMenu(true);
    },
    undefined,
    !bar && !blocked,
  );
  const closeMenu = useCallback(() => setMenu(false), []);
  const inbox = app.counts.inbox;
  const then = (run: () => void) => () => {
    setMenu(false);
    run();
  };
  return (
    <>
      <div className="ph-rail-column" data-hidden={away || undefined} inert={blocked || undefined} data-open={menu || undefined}>
      {account && <div className="ph-rail-account">{account}</div>}
      <nav
        aria-label={t("phone.rail.label")}
        data-rail
        data-open={menu || undefined}
        data-hidden={away || undefined}
        inert={blocked || undefined}
        className={`ph-rail ${glass()}`}
        {...press}
      >
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            aria-label={tabLabel(t, tab, inbox)}
            aria-current={tab === stack.tab ? "page" : undefined}
            className="ph-rail-slot"
            onClick={then(() => stack.selectTab(tab))}
          >
            <PhIcon icon={TAB_ICONS[tab]} at="nav" />
            {tab === "inbox" && inbox > 0 && (
              <span className="ph-rail-badge" aria-hidden="true">
                {inbox > 99 ? "99+" : inbox}
              </span>
            )}
          </button>
        ))}
        <span className="ph-rail-rule" aria-hidden="true" />
        {/* iPhone Duo: a screen's own control in the "+" slot (the reader's drop, DO2). */}
        {thumb && <div ref={thumb} className="ph-rail-thumb" data-vbar-thumb />}
        {primary && (
          <CircleButton
            icon={primary.icon}
            kind="accent"
            size={56}
            label={primary.label}
            aria-pressed={primary.pressed}
            className="ph-rail-primary"
            data-rail-primary
            onClick={then(primary.run)}
          >
            <PhIcon icon={primary.icon} at="nav" />
          </CircleButton>
        )}
        <CircleButton kind="ink" size={56} label={t("phone.nav.new")} className="ph-rail-new" onClick={then(() => sheets.open({ kind: "newLink", props: {} }))}>
          <PhIcon icon={Plus} at="nav" />
        </CircleButton>
      </nav>
      </div>
      {menu && <RailMenu onClose={closeMenu} />}
    </>
  );
}

/**
 * FL3's popover beside the rail: "Navigation rail", move the controls to the other side, or the
 * Layout page of Settings. A tap outside, Escape or Back closes it.
 */
function RailMenu({ onClose }: { onClose: () => void }) {
  const { app, stack, hand, setHand } = usePhone();
  const { t } = app;
  const first = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  useBack(onClose);
  useEffect(() => {
    opener.current = document.activeElement;
    first.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement || !!active.closest?.("[data-rail-menu]")) {
        const back = opener.current;
        if (back instanceof HTMLElement && back.isConnected && !back.closest("[inert]")) back.focus({ preventScroll: true });
      }
    };
  }, [onClose]);
  const other = hand === "right" ? "left" : "right";
  return (
    <>
      <div className="ph-rail-scrim" aria-hidden="true" onClick={onClose} />
      <div role="menu" aria-label={t("phone.rail.menu")} className={`ph-rail-menu ${glass()}`} data-rail-menu>
        <p className="ph-rail-menu-title" aria-hidden="true">
          {t("phone.rail.menu")}
        </p>
        <button
          ref={first}
          type="button"
          role="menuitem"
          className="ph-rail-menu-item"
          data-main
          onClick={() => {
            onClose();
            setHand(other);
          }}
        >
          <PhIcon icon={other === "left" ? ArrowLeft : ArrowRight} />
          {t(other === "left" ? "phone.rail.moveLeft" : "phone.rail.moveRight")}
        </button>
        <button
          type="button"
          role="menuitem"
          className="ph-rail-menu-item"
          onClick={() => {
            onClose();
            openSettings(stack, "layout");
          }}
        >
          <PhIcon icon={Settings} />
          {t("phone.rail.layout")}
        </button>
      </div>
    </>
  );
}
