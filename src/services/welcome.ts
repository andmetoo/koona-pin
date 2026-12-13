import { useEffect, useRef, useState } from "react";
import { api } from "./api";

/**
 * The first run's welcome: asks, when the library is on the screen, whether this library has seen
 * it (`app_settings.welcome_seen`, `0` only in a new library made on a computer) and opens it once
 * the app is idle: never over an editor, a sheet or another dialog (a first start made by a save
 * from the browser). A failed read asks again at the next change; the welcome is never worth an error.
 */
export function useWelcomePrompt({
  ready,
  idle,
  onOpen,
}: {
  /** The library is open and loaded. */
  ready: boolean;
  /** No dialog, sheet, editor, reader, triage or drag is in the way. */
  idle: boolean;
  onOpen: () => void;
}) {
  const [wanted, setWanted] = useState(false);
  const asked = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    void api.getAppSettings().then(
      (settings) => {
        if (!settings.welcome_seen) setWanted(true);
      },
      () => {
        asked.current = false;
      },
    );
  }, [ready, idle]);
  useEffect(() => {
    if (!wanted || !idle) return;
    setWanted(false);
    onOpenRef.current();
  }, [wanted, idle]);
}

/** The welcome was closed: it does not open by itself again. A failed write only shows it once more. */
export function welcomeSeen() {
  void api.setWelcomeSeen().catch(() => {});
}
