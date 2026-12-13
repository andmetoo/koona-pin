import { useEffect, useRef } from "react";
import { api } from "./api";

/**
 * The first run's welcome: asks once, when the library is on the screen, whether this library has
 * seen it (`app_settings.welcome_seen`, `0` only in a library made new) and opens it if not. A
 * failed read opens nothing: the welcome is never worth an error.
 */
export function useWelcomePrompt({ ready, onOpen }: { ready: boolean; onOpen: () => void }) {
  const asked = useRef(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => {
    if (!ready || asked.current) return;
    asked.current = true;
    void api.getAppSettings().then(
      (settings) => {
        if (!settings.welcome_seen) onOpenRef.current();
      },
      () => {},
    );
  }, [ready]);
}

/** The welcome was closed: it does not open by itself again. A failed write only shows it once more. */
export function welcomeSeen() {
  void api.setWelcomeSeen().catch(() => {});
}
