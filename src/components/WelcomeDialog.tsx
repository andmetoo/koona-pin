import { useEffect, useRef, useState } from "react";
import { BookOpen, ClipboardPaste, FolderOpen, Globe, Inbox, ListPlus, type LucideIcon, Lock, LogIn, Plus, Power, Puzzle, Search, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import { capabilities } from "../platform/capabilities";
import { desktopApi } from "../services/api";
import { shortcut } from "../services/keys";
import { Icon, Mascot } from "./icons";
import { Button } from "./ui/Button";
import { TabPanels } from "./ui/Controls";
import { Dialog } from "./ui/Dialog";
import { Kbd } from "./ui/Hint";

const STEPS = ["what", "save", "browser", "later"] as const;
type Step = (typeof STEPS)[number];

type Row = { icon: LucideIcon; title: string; text: string; keys?: string };

/**
 * The first run's welcome (shown once on a new library, again from Settings): what the app is, how a
 * link gets in, the browser's part, and what the app may ask for later. It only tells: no system
 * prompt opens from here, no setting changes, nothing is sold. Every step has the height of the
 * tallest, so the title and the buttons keep their places.
 */
export function WelcomeDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const steps = STEPS.filter((step) => step !== "browser" || capabilities.browser_capture);
  const [step, setStep] = useState<Step>("what");
  const at = steps.indexOf(step);
  const last = at === steps.length - 1;
  const mac = capabilities.menu_bar;
  // A desktop without a tray (GNOME) keeps the app «in the background»: the words Settings uses.
  const [tray, setTray] = useState(true);
  useEffect(() => {
    if (capabilities.tray && !mac) void desktopApi?.getDesktop().then((desktop) => setTray(desktop.tray), () => {});
  }, [mac]);
  const footer = useRef<HTMLElement>(null);
  const safari = capabilities.app_store;
  const rows: Record<Step, Row[]> = {
    what: [
      { icon: Lock, title: t("welcome.what.privateTitle"), text: t("welcome.what.privateText") },
      { icon: Inbox, title: t("welcome.what.inboxTitle"), text: t("welcome.what.inboxText") },
      { icon: BookOpen, title: t("welcome.what.readingTitle"), text: t("welcome.what.readingText") },
    ],
    save: [
      { icon: Upload, title: t("welcome.save.importTitle"), text: t("welcome.save.importText") },
      { icon: Plus, title: t("welcome.save.newTitle"), text: t("welcome.save.newText"), keys: shortcut("N") },
      { icon: ClipboardPaste, title: t("welcome.save.pasteTitle"), text: t("welcome.save.pasteText"), keys: shortcut("V") },
      { icon: Search, title: t("welcome.save.searchTitle"), text: t("welcome.save.searchText"), keys: shortcut("K") },
    ],
    browser: [
      { icon: Puzzle, title: t(safari ? "welcome.browser.addTitleSafari" : "welcome.browser.addTitle"), text: t(safari ? "welcome.browser.addTextSafari" : "welcome.browser.addText") },
      { icon: ListPlus, title: t("welcome.browser.menuTitle"), text: t("welcome.browser.menuText") },
      { icon: Power, title: t("welcome.browser.closedTitle"), text: t("welcome.browser.closedText") },
    ],
    later: [
      ...(capabilities.browser_capture ? [{ icon: Puzzle, title: t("welcome.later.browserTitle"), text: t("welcome.later.browserText") }] : []),
      { icon: FolderOpen, title: t("welcome.later.filesTitle"), text: t("welcome.later.filesText") },
      ...(capabilities.autostart
        ? [{ icon: LogIn, title: t(mac ? "welcome.later.loginTitleMac" : "welcome.later.loginTitle"), text: t(mac ? "welcome.later.loginTextMac" : tray ? "welcome.later.loginText" : "welcome.later.loginTextBackground") }]
        : []),
      { icon: Globe, title: t("welcome.later.networkTitle"), text: t(capabilities.updates === "self" ? "welcome.later.networkText" : "welcome.later.networkTextStore") },
    ],
  };
  return (
    <Dialog title={t("welcome.title")} onClose={onClose} width={560}>
      <TabPanels value={step} tabs={steps}>
        {(shown) => (
          <>
            <div className="mb-1 flex items-center gap-3">
              {/* The mascot on every step: the one thing that is not a row's icon. */}
              <Mascot size={36} />
              <div className="min-w-0">
                <h3 className="text-md font-semibold">{t(`welcome.${shown}.heading`)}</h3>
                <p className="text-pretty text-sm leading-[18px] text-muted">{t(`welcome.${shown}.lead`)}</p>
              </div>
            </div>
            <ul className="flex flex-col gap-3.5">
              {rows[shown].map((row) => (
                <li key={row.title} className="flex gap-3">
                  {/* As wide as the mascot above: the heading and every row start at one edge. */}
                  <span className="flex w-9 shrink-0 justify-center pt-0.5 text-icon">
                    <Icon icon={row.icon} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      {row.title}
                      {row.keys && <Kbd>{row.keys}</Kbd>}
                    </span>
                    <span className="block text-pretty text-sm leading-[18px] text-muted">{row.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </TabPanels>
      <footer ref={footer} className="mt-6 flex items-center gap-2">
        <span className="flex flex-1 items-center gap-1.5" aria-label={t("welcome.progress", { step: at + 1, total: steps.length })} role="img">
          {steps.map((name, i) => (
            <span key={name} className={`h-1.5 rounded-full transition-[width,background-color] duration-150 ${i === at ? "w-4 bg-accent" : "w-1.5 bg-subtle"}`} />
          ))}
        </span>
        <Button variant="ghost" className={at === 0 ? "invisible" : ""} disabled={at === 0} onClick={() => {
            // Back leaves the first step without itself: the focus goes to the button that stays.
            if (at === 1) footer.current?.querySelector<HTMLButtonElement>("button:last-of-type")?.focus();
            setStep(steps[at - 1]);
          }}
        >
          {t("welcome.back")}
        </Button>
        <Button variant="primary" autoFocus onClick={() => (last ? onClose() : setStep(steps[at + 1]))} className="min-w-[96px]">
          {t(last ? "welcome.start" : "welcome.continue")}
        </Button>
      </footer>
    </Dialog>
  );
}
