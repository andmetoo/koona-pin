import { WelcomeDialog } from "../../components/WelcomeDialog";
import { useAppState } from "../../app/appState";
import { useCloseToBackground, useDesktopStatus } from "../../app/desktopStatus";
import { useShortcuts } from "../../app/shortcuts";
import { BackgroundDialog } from "../../components/library/Dialogs";
import { AssistantDialog } from "../../components/settings/AssistantDialog";
import { Workspace } from "./Workspace";
import { UpdateDialog } from "../../components/UpdateDialog";
import { ThanksDialog } from "../../components/ThanksDialog";
import { desktopOnly } from "../../services/api";
import { describeError } from "../../services/errors";
import { useThanksPrompt } from "../../services/thanks";
import { useWelcomePrompt, welcomeSeen } from "../../services/welcome";
import { offer } from "../../services/update";
import { WindowBar } from "./WindowBar";
import { useWindowActive } from "./useWindowActive";
import { useWindowDragClick } from "./useWindowDragClick";
import { opener } from "../../services/opener";

/**
 * The desktop's window (NP-072a): the library with the sidebar and the toolbar, under the window bar
 * of a frameless window, with what only a desktop has: the app's own update and its dialog, the
 * browsers' capture status, the dialog of the first close without a tray (NP-096), the AI
 * assistants' dialog (NP-091), the first run's welcome and the window's keys, `Ctrl Q` among them.
 */
export function DesktopShell() {
  useWindowActive();
  useWindowDragClick();
  const desktop = useDesktopStatus();
  const app = useAppState(desktop);
  useCloseToBackground(app);
  useShortcuts(app);
  const { surface, setSurface, say, copy, t } = app;
  const { update, appVersion, linux } = desktop;
  const offered = offer(update);
  // Nothing is in the person's way: the only moment the app opens a dialog by itself.
  const idle =
    surface === null &&
    !app.listOpen &&
    !app.editing &&
    !app.reading &&
    !app.triage &&
    !app.sheet &&
    !app.deletingCollection &&
    !app.purging &&
    !app.dragging &&
    !app.bulkBusy &&
    !app.veil;
  useThanksPrompt({
    enabled: !app.damaged && !app.movedAside && app.supporter !== null,
    idle,
    onOpen: () => setSurface((cur) => (cur === null ? "thanks" : cur)),
  });
  // A new library's first run; it waits for whatever is open (a link saved from the browser) to close.
  useWelcomePrompt({
    ready: !app.damaged && !app.movedAside && !app.library.loading,
    idle,
    onOpen: () => setSurface((cur) => (cur === null ? "welcome" : cur)),
  });
  return (
    <Workspace
      app={app}
      windowBar={<WindowBar integrated />}
      overlays={
        <>
          {surface === "background" && <BackgroundDialog onClose={() => setSurface(null)} />}
          {surface === "update" && offered && (
            <UpdateDialog
              update={offered}
              current={appVersion}
              linux={linux}
              onClose={() => setSurface(null)}
              onInstall={() => void desktopOnly().installUpdate().catch((err) => say(describeError(err), true))}
              onCancel={() => void desktopOnly().cancelUpdate().catch((err) => say(describeError(err), true))}
              onOpen={opener(say)}
            />
          )}
          {surface === "assistant" && (
            <AssistantDialog onCopy={(text) => void copy(text)} onNotice={say} onClose={() => setSurface(null)} />
          )}
          {surface === "welcome" && (
            <WelcomeDialog
              onClose={() => {
                welcomeSeen();
                setSurface(null);
              }}
            />
          )}
          {surface === "thanks" && (
            <ThanksDialog
              supporter={app.supporter}
              onClose={() => setSurface(null)}
              onOpen={opener(say)}
              onFeedback={() => setSurface("feedback")}
              onSupporter={() => setSurface("supporter")}
              onCopyError={() => say(t("feedback.copyFailed"), true)}
            />
          )}
        </>
      }
    />
  );
}
