import { describe, expect, test } from "vitest";
import { APP_STORE_URL, canShowSupporter, GITHUB_REPO_URL, SHARE_URL, telegramShareUrl, xShareUrl } from "./thanks";
import type { SupporterStatus } from "../types";

const baseStatus: SupporterStatus = {
  available: true,
  sandbox: false,
  email: null,
  plan: null,
  plan_unknown: false,
  awaiting_sign_in: false,
  paid_again: false,
  check_failed: false,
  store_entitled: false,
};

describe("thanks helpers", () => {
  test("builds encoded Telegram and X share intent URLs for koona.app/pin", () => {
    const text = "Koona Pin — fast & private";
    const tg = new URL(telegramShareUrl(text));
    expect(tg.origin + tg.pathname).toBe("https://t.me/share/url");
    expect(tg.searchParams.get("url")).toBe(SHARE_URL);
    expect(tg.searchParams.get("text")).toBe(text);

    const x = new URL(xShareUrl(text));
    expect(x.origin + x.pathname).toBe("https://x.com/intent/post");
    expect(x.searchParams.get("url")).toBe(SHARE_URL);
    expect(x.searchParams.get("text")).toBe(text);

    const appStoreTg = new URL(telegramShareUrl(text, APP_STORE_URL));
    expect(appStoreTg.searchParams.get("url")).toBe(APP_STORE_URL);

    expect(GITHUB_REPO_URL).toBe("https://github.com/andmetoo/koona-pin");
  });

  test("shows Supporter action only when billing is available and user is not already covered", () => {
    expect(canShowSupporter(null)).toBe(false);
    expect(canShowSupporter({ ...baseStatus, available: false })).toBe(false);
    expect(canShowSupporter(baseStatus)).toBe(true);
    expect(canShowSupporter({ ...baseStatus, plan_unknown: true })).toBe(false);
    expect(canShowSupporter({ ...baseStatus, awaiting_sign_in: true })).toBe(false);
    expect(canShowSupporter({ ...baseStatus, store_entitled: true })).toBe(false);
    expect(
      canShowSupporter({
        ...baseStatus,
        plan: {
          interval: "lifetime",
          status: "active",
          valid_until: null,
          renews_at: null,
          offline_until: "2099-01-01T00:00:00Z",
          also_renews: false,
          store: "paddle",
        },
      }),
    ).toBe(false);
  });
});
