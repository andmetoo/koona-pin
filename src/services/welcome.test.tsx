// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAppSettings = vi.fn();
vi.mock("./api", () => ({ api: { getAppSettings: () => getAppSettings() } }));
import { useWelcomePrompt } from "./welcome";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe(props: { ready: boolean; idle: boolean; onOpen: () => void }) {
  useWelcomePrompt(props);
  return null;
}

describe("useWelcomePrompt", () => {
  let root: Root;
  const onOpen = vi.fn();
  const show = (ready: boolean, idle: boolean) => act(async () => root.render(<Probe ready={ready} idle={idle} onOpen={onOpen} />));
  beforeEach(() => {
    root = createRoot(document.createElement("div"));
    onOpen.mockReset();
    getAppSettings.mockReset();
  });
  afterEach(() => act(async () => root.unmount()));

  it("opens once for a new library, when the library is ready", async () => {
    getAppSettings.mockResolvedValue({ welcome_seen: false });
    await show(false, true);
    expect(getAppSettings).not.toHaveBeenCalled();
    await show(true, true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    await show(true, false);
    await show(true, true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(getAppSettings).toHaveBeenCalledTimes(1);
  });

  it("stays shut for a library that has seen it", async () => {
    getAppSettings.mockResolvedValue({ welcome_seen: true });
    await show(true, true);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("waits for what is open, an editor or a sheet, to close", async () => {
    getAppSettings.mockResolvedValue({ welcome_seen: false });
    await show(true, false);
    expect(onOpen).not.toHaveBeenCalled();
    await show(true, true);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("asks again after a failed read", async () => {
    getAppSettings.mockRejectedValueOnce(new Error("busy")).mockResolvedValue({ welcome_seen: false });
    await show(true, false);
    expect(onOpen).not.toHaveBeenCalled();
    await show(true, true);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
