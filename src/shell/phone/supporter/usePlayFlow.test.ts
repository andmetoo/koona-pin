// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupporterStatus } from "../../../types";

const fake = vi.hoisted(() => ({
  getPlayOffer: vi.fn(async () => null),
  startPlayPurchase: vi.fn(),
  playClaimEmail: vi.fn(),
  retryPlayPurchase: vi.fn(),
  openUrl: vi.fn(),
  getAppStoreOffer: vi.fn(async () => null),
  startAppStorePurchase: vi.fn(),
  appStoreClaimEmail: vi.fn(),
  retryAppStorePurchase: vi.fn(),
  manageAppStoreSubscriptions: vi.fn(),
  verifySignInCode: vi.fn(),
  sendSignInCode: vi.fn(),
  restoreAppStorePurchases: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("../../../services/api", () => ({ api: fake }));

import { usePlayPurchase } from "./playFlow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const keptSupporter = (): SupporterStatus => ({
  available: true,
  sandbox: false,
  email: "anna@example.com",
  plan: null,
  check_failed: false,
  plan_unknown: false,
  awaiting_sign_in: false,
  play: { state: "kept", email: null },
});

const keptAppStoreSupporter = (): SupporterStatus => ({
  ...keptSupporter(),
  play: undefined,
  appstore: { state: "kept", email: null },
});

describe("usePlayPurchase", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    vi.clearAllMocks();
  });

  it("preserves kept=true across a non-network retry() failure so Retry never re-opens Play buy()", async () => {
    let flow!: ReturnType<typeof usePlayPurchase>;
    function Probe() {
      flow = usePlayPurchase(keptSupporter(), "play");
      return null;
    }

    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(createElement(Probe));
    });
    expect(flow.kept).toBe(true);

    fake.retryPlayPurchase.mockRejectedValueOnce(new Error("server"));
    await act(async () => {
      await flow.retry();
    });

    expect(flow.kept).toBe(true);
    expect(flow.error).toContain("server");
    expect(fake.retryPlayPurchase).toHaveBeenCalledTimes(1);
    expect(fake.startPlayPurchase).not.toHaveBeenCalled();

    fake.retryPlayPurchase.mockResolvedValueOnce("paid");
    await act(async () => {
      await flow.retry();
    });
    expect(fake.retryPlayPurchase).toHaveBeenCalledTimes(2);
    expect(fake.startPlayPurchase).not.toHaveBeenCalled();
    expect(flow.kept).toBe(false);
    expect(flow.step).toBe("paid");
  });

  it("preserves kept=true across a non-network restore() failure on appstore and clears it on paid", async () => {
    let flow!: ReturnType<typeof usePlayPurchase>;
    function Probe() {
      flow = usePlayPurchase(keptAppStoreSupporter(), "appstore");
      return null;
    }

    root = createRoot(document.createElement("div"));
    await act(async () => {
      root!.render(createElement(Probe));
    });
    expect(flow.kept).toBe(true);

    fake.restoreAppStorePurchases.mockRejectedValueOnce(new Error("storekit down"));
    await act(async () => {
      await flow.restore();
    });
    expect(flow.kept).toBe(true);
    expect(flow.error).toContain("storekit down");

    fake.restoreAppStorePurchases.mockResolvedValueOnce("paid");
    await act(async () => {
      await flow.restore();
    });
    expect(flow.kept).toBe(false);
    expect(flow.step).toBe("paid");
  });
});
