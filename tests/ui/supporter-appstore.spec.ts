import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { failOnce } from "../fixtures/app";

// «Support Koona Pin» in the Mac App Store build (`capabilities.purchase` "appstore"): Supporter
// through StoreKit in the desktop's dialog (src/components/StoreSupporterDialog.tsx), over the demo's
// App Store (src/services/demo.ts). Each state is also kept as a picture, light and dark.

const MAC_STORE = {
  file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "store", browser_capture: true, mcp: false, quit: true,
  folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "appstore", app_store: true, in_app_notices: true,
};

/** The demo as the Mac App Store build, with these `koonapin.demo.*` switches. */
async function openStore(page: Page, demo: Record<string, string> = {}, { supporter = "free", theme = "light" } = {}) {
  await page.addInitScript(
    ({ capabilities, demo, supporter, theme }) => {
      (window as { __KOONA__?: unknown }).__KOONA__ = { platform: "desktop", capabilities };
      if (sessionStorage.getItem("store-spec")) return;
      sessionStorage.setItem("store-spec", "1");
      localStorage.clear();
      localStorage.setItem("koonapin.theme", theme);
      localStorage.setItem("koonapin.demo.supporter", supporter);
      for (const [key, value] of Object.entries(demo)) localStorage.setItem(`koonapin.demo.${key}`, value);
    },
    { capabilities: MAC_STORE, demo, supporter, theme },
  );
  await page.goto("/");
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

const openPlans = async (page: Page) => {
  await page.locator("[data-plan-row]").click();
  const plans = page.getByRole("dialog", { name: "Support Koona Pin" });
  await expect(plans.getByRole("radio", { name: /Yearly/ })).toContainText("$9.99 a year");
  return plans;
};

const height = async (page: Page) => Math.round((await page.locator("dialog[open]").last().boundingBox())!.height);

/** The state as a picture, light then dark, attached to the report. */
async function shoot(page: Page, info: TestInfo, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    const file = info.outputPath(`${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await info.attach(`${name}-${theme}`, { path: file, contentType: "image/png" });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
}

test("Mac App Store: the plans at the App Store's prices, what renews, Restore and the legal links; never Paddle", async ({ page }, info) => {
  await openStore(page);
  const plans = await openPlans(page);
  // Sync, the backup folders, the reading themes, the badge.
  await expect(plans.getByRole("listitem")).toHaveCount(4);
  await expect(plans.getByRole("radio", { name: /Yearly/ })).toHaveAttribute("aria-checked", "true");
  await expect(plans.getByRole("radio", { name: /Yearly/ })).toContainText("Save 44%");
  await expect(plans.getByRole("radio", { name: /Monthly/ })).toContainText("$1.49 a month");
  await expect(plans.getByRole("radio", { name: /One-time/ })).toContainText("$29.99 once");
  // App Review 3.1.2: what renews and how to cancel, Restore purchases, the terms and the policy.
  await expect(plans.locator("[data-store-terms]")).toContainText("renew automatically at their price until you cancel");
  await expect(plans.locator("[data-store-terms]")).toContainText("The one-time purchase never renews.");
  for (const name of ["Restore purchases", "Terms of Use", "Privacy Policy", "I'm already a Supporter"]) await expect(plans.getByRole("button", { name })).toBeVisible();
  // App Review 3.1.1: nothing of the checkout in the browser.
  await expect(plans).not.toContainText("Paddle");
  await expect(plans).not.toContainText("Test payments");
  await expect(plans.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(plans.getByRole("button", { name: "Subscribe" })).toBeEnabled();
  await shoot(page, info, "plans");
  // The one-time purchase is bought, not subscribed to.
  await plans.getByRole("radio", { name: /One-time/ }).click();
  await expect(plans.getByRole("button", { name: "Buy", exact: true })).toBeEnabled();

  // The links open the site's pages.
  await page.evaluate(async () => {
    const w = window as unknown as { opened: string[] };
    w.opened = [];
    const { api } = await import("/src/services/api.ts");
    api.openUrl = async (url: string) => void w.opened.push(url);
  });
  await plans.getByRole("button", { name: "Terms of Use" }).click();
  await plans.getByRole("button", { name: "Privacy Policy" }).click();
  expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(["https://koona.app/pin/terms", "https://koona.app/pin/privacy"]);

  // Restore with nothing to restore says so, at the same height.
  const before = await height(page);
  await plans.getByRole("button", { name: "Restore purchases" }).click();
  await expect(plans.getByRole("alert")).toHaveText("This Apple Account has no Supporter purchase to restore.");
  expect(await height(page)).toBe(before);
  await shoot(page, info, "nothing-to-restore");
});

test("Mac App Store: a purchase signed out asks for the email, then the code, then thanks — one height", async ({ page }, info) => {
  await openStore(page);
  const plans = await openPlans(page);
  const tall = await height(page);
  await plans.getByRole("button", { name: "Subscribe" }).click();
  // StoreKit lists the purchase at once: the perks are on, and the email that claims it is optional.
  const email = page.getByRole("dialog", { name: "Paper, Sepia and the heart are on" });
  await expect(email).toContainText("Supporter is active on this Mac. Your email is only for turning on sync");
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "email");
  await email.getByLabel("Email").fill("anna@example.com");
  await email.getByRole("button", { name: "Send code" }).click();
  const code = page.getByRole("dialog", { name: "Check your email" });
  await expect(code).toContainText("We sent a 6-digit code to anna@example.com.");
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "code");
  await code.getByLabel("Code").fill("482913");
  await code.getByRole("button", { name: "Sign in", exact: true }).click();
  const thanks = page.getByRole("dialog", { name: "Thank you for supporting Koona Pin" });
  await expect(thanks).toContainText("Supporter is active for anna@example.com.");
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "thanks");
  await thanks.getByRole("button", { name: "Done" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.locator("[data-plan-row]")).toHaveAttribute("data-plan-row", "supporter");
});

for (const [verdict, title, words, action] of [
  ["pending", "Payment pending", "Waiting for the purchase to be approved…", "Close"],
  ["already_supporter", "You already have Supporter", "Apple can refund this purchase", "Done"],
  ["other_account", "Bought for another account", "belongs to another Koona Pin account", "Sign in"],
  ["owned", "Sign in to use it", "belongs to a Koona Pin account", "Sign in"],
] as const) {
  test(`Mac App Store: a purchase that ends ${verdict} says so at the dialog's height`, async ({ page }, info) => {
    await openStore(page, { play: verdict });
    const plans = await openPlans(page);
    const tall = await height(page);
    await plans.getByRole("button", { name: "Subscribe" }).click();
    const ended = page.getByRole("dialog", { name: title });
    await expect(ended).toContainText(words);
    await expect(ended.getByRole("contentinfo").getByRole("button", { name: action, exact: true })).toBeVisible();
    expect(await height(page)).toBe(tall);
    await shoot(page, info, verdict);
  });
}

test("Mac App Store: a purchase kept is asked about again, never bought twice; one that failed says so", async ({ page }, info) => {
  await openStore(page, { play: "kept" });
  const plans = await openPlans(page);
  const tall = await height(page);
  await plans.getByRole("button", { name: "Subscribe" }).click();
  // Paid as far as StoreKit knows: it is theirs already, and the server is asked again — the App
  // Store's sheet is not offered meanwhile.
  const kept = page.getByRole("dialog", { name: "Supporter", exact: true });
  await expect(kept.getByRole("alert")).toContainText("couldn't confirm your purchase with the App Store yet");
  await expect(kept.getByRole("button", { name: "Subscribe" })).toHaveCount(0);
  await expect(kept.getByRole("button", { name: "Try again" })).toBeEnabled();
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "kept");
  await page.evaluate(() => localStorage.setItem("koonapin.demo.play", "paid"));
  await kept.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("dialog", { name: "Thank you for supporting Koona Pin" })).toBeVisible();
});

test("Mac App Store: a purchase that did not go through says why under the plans, which stay on offer", async ({ page }, info) => {
  await openStore(page, { play: "error" });
  const plans = await openPlans(page);
  const tall = await height(page);
  await plans.getByRole("button", { name: "Subscribe" }).click();
  await expect(plans.getByRole("alert")).toHaveText("The App Store couldn't finish the purchase.");
  await expect(plans.getByRole("button", { name: "Subscribe" })).toBeEnabled();
  await expect(plans.locator("[data-store-terms]")).toBeVisible();
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "failed");
  await page.evaluate(() => localStorage.setItem("koonapin.demo.play", "unavailable"));
  await plans.getByRole("button", { name: "Subscribe" }).click();
  await expect(plans.getByRole("alert")).toHaveText("Purchases aren't allowed on this Mac right now.");
  await shoot(page, info, "not-allowed");
  // Cancelled in the App Store's sheet: back to the plans without a word.
  await page.evaluate(() => localStorage.setItem("koonapin.demo.play", "canceled"));
  await plans.getByRole("button", { name: "Subscribe" }).click();
  await expect(plans.getByRole("alert")).toHaveCount(0);
});

test("Mac App Store: the server out of reach after the App Store's sheet — the plans give way, Try again asks the server", async ({ page }, info) => {
  await openStore(page);
  const plans = await openPlans(page);
  const tall = await height(page);
  await failOnce(page, "startAppStorePurchase", "network");
  await plans.getByRole("button", { name: "Subscribe" }).click();
  await expect(plans.getByRole("alert")).toContainText("Couldn't reach the Koona Pin server. If you paid, the purchase is kept");
  // Nothing to buy twice meanwhile.
  await expect(plans.getByRole("radio")).toHaveCount(0);
  await expect(plans.getByRole("button", { name: "Subscribe" })).toHaveCount(0);
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "unreachable");
  await page.evaluate(() => localStorage.setItem("koonapin.demo.play", "pending"));
  await plans.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("dialog", { name: "Payment pending" })).toBeVisible();
});

test("Mac App Store: nothing on sale, a subscription on hold, and what the Apple Account owns already", async ({ page }, info) => {
  // The App Store sells nothing here: a notice in the plans' place, Restore still offered.
  await openStore(page, { playProducts: "none" });
  await page.locator("[data-plan-row]").click();
  const plans = page.getByRole("dialog", { name: "Support Koona Pin" });
  await expect(plans.getByRole("status")).toHaveText("The App Store can't sell Supporter on this Mac right now.");
  await expect(plans.getByRole("radio")).toHaveCount(0);
  await expect(plans.getByRole("button", { name: "Subscribe" })).toHaveCount(0);
  await expect(plans.getByRole("button", { name: "Restore purchases" })).toBeVisible();
  const tall = await height(page);
  await shoot(page, info, "not-available");
  await page.keyboard.press("Escape");

  // In billing retry: the payment is fixed in the App Store, nothing to buy.
  await page.evaluate(() => {
    localStorage.removeItem("koonapin.demo.playProducts");
    localStorage.setItem("koonapin.demo.playSuspended", "on");
  });
  await page.locator("[data-plan-row]").click();
  const hold = page.getByRole("dialog", { name: "Supporter is on hold" });
  await expect(hold).toContainText("The App Store couldn't take the last payment.");
  await expect(hold.getByRole("button", { name: /Fix payment in the App Store/ })).toBeVisible();
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "suspended");
});

test("Mac App Store: owned by the Apple Account without an account here — active, and the email only turns on sync", async ({ page }, info) => {
  await openStore(page, { storeEntitled: "on", play: "email" });
  // The sidebar's row is a Supporter's already; with no plan to show, it opens this dialog.
  await expect(page.locator("[data-plan-row]")).toHaveAttribute("data-plan-row", "supporter");
  await page.locator("[data-plan-row]").click();
  const active = page.getByRole("dialog", { name: "Supporter", exact: true });
  await expect(active).toContainText("Supporter is active on this Mac");
  await expect(active.getByRole("radio")).toHaveCount(0);
  await expect(active.getByRole("button", { name: "Restore purchases" })).toBeVisible();
  const tall = await height(page);
  await shoot(page, info, "active");
  // Signed out with nothing waiting: «Turn on sync» is the sign-in.
  await active.getByRole("button", { name: "Turn on sync" }).click();
  await expect(page.getByRole("dialog", { name: "Sign in as a Supporter" })).toBeVisible();
  await page.keyboard.press("Escape");

  // A purchase restored that waits for its email: the email is optional, «Not now» keeps it.
  await page.evaluate(() => localStorage.setItem("koonapin.demo.restore", "email"));
  await page.locator("[data-plan-row]").click();
  await active.getByRole("button", { name: "Restore purchases" }).click();
  const email = page.getByRole("dialog", { name: "Paper, Sepia and the heart are on" });
  await expect(email).toContainText("Supporter is active on this Mac. Your email is only for turning on sync");
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "email-optional");
  await email.getByRole("button", { name: "Not now" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("Mac App Store: what the Apple Account owns has the backup folders, and one without access is added again", async ({ page }, info) => {
  await openStore(page, { storeEntitled: "on", backupFolder: "no_access" });
  await page.locator("[data-plan-row]").click();
  const active = page.getByRole("dialog", { name: "Supporter", exact: true });
  const folders = active.getByRole("list", { name: "Backup folders" }).locator("[data-backup-folder]");
  await expect(folders).toHaveCount(2);
  const lost = folders.nth(1);
  await expect(lost).toHaveAttribute("data-backup-folder", "unreachable");
  await expect(lost.getByRole("status")).toHaveText("No access to E:\\Koona Pin backups: add it again");
  const tall = await height(page);
  await shoot(page, info, "folder-no-access");
  await active.getByRole("button", { name: "Add…" }).click();
  await page.getByRole("menuitem", { name: /^Folder…/ }).click();
  await expect(lost).toHaveAttribute("data-backup-folder", "reachable");
  await expect(folders).toHaveCount(2);
  expect(await height(page)).toBe(tall);
  await shoot(page, info, "folders");
});

test("Mac App Store: a purchase the app learns of leaves the storage form open; the last failure is the one said", async ({ page }) => {
  await openStore(page, { storeEntitled: "on", backupFolder: "many", restore: "nothing_to_restore" });
  await page.locator("[data-plan-row]").click();
  const active = page.getByRole("dialog", { name: "Supporter", exact: true });
  const add = async (item: RegExp) => {
    await active.getByRole("button", { name: "Add…" }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  // Every folder of the preview is in the list: refused, until the purchase is asked about.
  await add(/^Folder…/);
  await expect(active.getByRole("alert")).toContainText("in the list already");
  await active.getByRole("button", { name: "Restore purchases" }).click();
  await expect(active.getByRole("alert")).toHaveText("This Apple Account has no Supporter purchase to restore.");
  await add(/^Folder…/);
  await expect(active.getByRole("alert")).toContainText("in the list already");

  // Back from the browser with the key: the app's own look at the purchases found one waiting for its email.
  await add(/^S3-compatible storage…/);
  const form = page.getByRole("dialog", { name: "Add S3-compatible storage" });
  await form.getByLabel("Endpoint").fill("https://s3.eu-central.example.com");
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    localStorage.setItem("koonapin.demo.restore", "email");
    await api.restoreAppStorePurchases();
  });
  await expect(form.getByLabel("Endpoint")).toHaveValue("https://s3.eu-central.example.com");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog", { name: "Paper, Sepia and the heart are on" })).toBeVisible();
});

test("Mac App Store: a folder's failure is read before the dialog moves on, and the list is asked for after its events are heard", async ({ page }) => {
  await openStore(page, { storeEntitled: "on", backupFolder: "many", restore: "email" });
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const target = api as unknown as Record<string, (...args: unknown[]) => unknown>;
    const calls: string[] = ((window as unknown as { calls: string[] }).calls = []);
    for (const method of ["onBackupFolders", "getBackupFolders"]) {
      const real = target[method];
      target[method] = (...args) => (calls.push(method), real(...args));
    }
    // Closing the picker focuses the window: a purchase waiting for its email is found before the add is refused.
    const add = target.addBackupFolder;
    target.addBackupFolder = async (...args) => {
      await api.restoreAppStorePurchases();
      return add(...args);
    };
  });
  await page.locator("[data-plan-row]").click();
  const active = page.getByRole("dialog", { name: "Supporter", exact: true });
  await active.getByRole("button", { name: "Add…" }).click();
  await page.getByRole("menuitem", { name: /^Folder…/ }).click();
  await expect(active.getByRole("alert")).toContainText("in the list already");
  await expect(active.getByRole("button", { name: "Add…" })).toBeEnabled();
  await expect(active.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { calls: string[] }).calls.slice(0, 2))).toEqual(["onBackupFolders", "getBackupFolders"]);
  // Acting on it moves on.
  await active.getByRole("button", { name: "Turn on sync" }).click();
  await expect(page.getByRole("dialog", { name: "Paper, Sepia and the heart are on" })).toBeVisible();
});
