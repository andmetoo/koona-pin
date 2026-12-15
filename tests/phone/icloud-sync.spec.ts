import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DUO_OUTER, FOLD, openPhone, waitForAnimations } from "./fixtures";
import { labelProblems } from "./labels";

// iCloud sync on the iPhone (`capabilities.icloud_sync`, the App Store build): the sync card of
// "You & sync", the account's circle, the shared Sync dialog inside the safe area, the Supporter
// sheet's optional email. Over the demo's iCloud (`koonapin.demo.icloud`, src/services/demo.ts).
// `ICLOUD_SHOTS` names a folder to collect the pictures in.

const STORE = { purchase: "appstore", app_store: true, icloud_sync: true, share_intake: false } as const;
/** The App Store purchase alone: Supporter by StoreKit, no account. */
const OWNER = { "demo.supporter": "free", "demo.storeEntitled": "on" };
type Open = Parameters<typeof openPhone>[1];
const open = (page: Page, demo: Record<string, string> = {}, more: Open = {}) =>
  openPhone(page, { platform: "ios", capabilities: STORE, ...more, settings: { ...OWNER, ...demo, ...(more?.settings ?? {}) } });

const openYou = async (page: Page) => {
  await page.locator("[data-screen]:not([hidden]) [data-account], .ph-rail-account [data-account]").last().click();
  const sheet = page.locator('[data-sheet-kind="you"]').getByRole("dialog", { name: "You & sync" });
  await expect(sheet).toBeVisible();
  return sheet;
};
const sharedDialog = (page: Page) => page.locator("dialog[open]");

async function shoot(page: Page, info: TestInfo, name: string) {
  const folder = process.env.ICLOUD_SHOTS;
  if (folder) mkdirSync(folder, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    const file = folder ? path.join(folder, `phone-${name}-${theme}.png`) : info.outputPath(`${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await info.attach(`${name}-${theme}`, { path: file, contentType: "image/png" });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
}

/** Every control of the dialog a finger can reach is at least 48 px tall. */
async function expectTouchTargets(page: Page, min = 48) {
  const small = await sharedDialog(page).evaluate((dialog, min) => {
    const out: string[] = [];
    for (const el of dialog.querySelectorAll<HTMLElement>("button, [role=radio], a")) {
      if (el.closest("[inert], [aria-hidden=true]")) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.height < min) out.push(`${el.textContent?.trim().slice(0, 30)}: ${Math.round(box.height)}`);
    }
    return out;
  }, min);
  expect(small).toEqual([]);
}

test("without the capability the iPhone's owner still sees the email as the way to sync", async ({ page }) => {
  await openPhone(page, { platform: "ios", capabilities: { ...STORE, icloud_sync: false }, settings: OWNER });
  const you = await openYou(page);
  await expect(you.locator('[data-sync-card="claim"]')).toBeVisible();
  await expect(you).not.toContainText("iCloud");
});

test("the sync card offers both ways while off, and the dialog's choice fits the phone", async ({ page }, info) => {
  await open(page);
  const you = await openYou(page);
  const card = you.locator('[data-sync-card="off"]');
  await expect(card).toContainText("Sync is off");
  await expect(card).toContainText("Sync with iCloud on your Apple devices, or with Koona relay on every platform.");
  await shoot(page, info, "you-off");
  await card.getByRole("button", { name: "Set up…" }).click();
  const dialog = sharedDialog(page);
  await expect(dialog.locator("[data-icloud-view]")).toHaveAttribute("data-icloud-view", "mode");
  await expect(dialog.getByRole("radio", { name: /^iCloud/ })).toHaveAttribute("aria-checked", "true");
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(393);
  await expectTouchTargets(page);
  await shoot(page, info, "mode");
  await dialog.getByRole("radio", { name: /Koona relay/ }).click();
  await expect(dialog.getByRole("button", { name: "Add email…" })).toBeVisible();
  await shoot(page, info, "mode-relay");
  // iCloud: nothing in the account, so it is on at once, and the card says so.
  await dialog.getByRole("radio", { name: /^iCloud/ }).click();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.locator('[data-icloud-banner="synced"]')).toContainText("Synced with iCloud just now");
  await expectTouchTargets(page);
  await dialog.getByRole("button", { name: "Done" }).click();
  const on = page.locator('[data-sync-card="on"]');
  await expect(on).toHaveAttribute("data-sync-mode", "icloud");
  await expect(on).toHaveAttribute("data-state", "synced");
  await expect(on).toContainText("Your Apple devices");
});

test("on: the card, Sync now and the account's circle follow iCloud", async ({ page }, info) => {
  await open(page, { "demo.icloud": "offline" });
  await expect(page.locator("[data-screen]:not([hidden]) [data-account]").last()).toHaveAttribute("data-sync", "offline");
  const you = await openYou(page);
  const card = you.locator('[data-sync-card="on"]');
  await expect(card).toHaveAttribute("data-state", "offline");
  await shoot(page, info, "you-on");
  await card.getByRole("button", { name: "Sync now" }).click();
  await expect(card).toHaveAttribute("data-state", "synced");
  await expect(card).toContainText("Synced with iCloud just now");
  // No devices to list: iCloud keeps them, not the app.
  await expect(you.getByRole("list", { name: "Devices" })).toHaveCount(0);
});

test("a pause on the phone: the card's circle, and the dialog with both answers", async ({ page }, info) => {
  await open(page, { "demo.icloud": "account_switched" });
  const you = await openYou(page);
  const card = you.locator('[data-sync-card="on"]');
  await expect(card).toHaveAttribute("data-state", "error");
  await expect(card).toContainText("A different iCloud account");
  await card.locator(".ys-sync-status").click();
  const dialog = sharedDialog(page);
  const banner = dialog.locator('[data-icloud-banner="pause:account_switched"]');
  await expect(banner.getByRole("button")).toHaveText(["Turn off…", "Use this account…"]);
  await expectTouchTargets(page);
  await shoot(page, info, "pause-account");
  await banner.getByRole("button", { name: "Use this account…" }).click();
  await expect(dialog.locator("[data-icloud-view]")).toHaveAttribute("data-icloud-view", "libraries");
  await expectTouchTargets(page);
  await shoot(page, info, "libraries");
});

test("turning off on the phone: keep by default, deleting asked once more", async ({ page }, info) => {
  await open(page, { "demo.icloud": "many" });
  const you = await openYou(page);
  await you.locator('[data-sync-card="on"] .ys-sync-status').click();
  const dialog = sharedDialog(page);
  await expect(dialog.locator("[data-icloud-banner]")).toHaveCount(3);
  await shoot(page, info, "notice-many");
  await dialog.getByRole("button", { name: "Turn off…" }).last().click();
  await expect(dialog.getByRole("radio", { name: /keep the iCloud copy/ })).toHaveAttribute("aria-checked", "true");
  await expectTouchTargets(page);
  await shoot(page, info, "turn-off");
  await dialog.getByRole("radio", { name: /delete the iCloud copy/ }).click();
  await dialog.getByRole("button", { name: "Delete from iCloud…" }).click();
  await expect(dialog).toContainText("This can’t be undone.");
  await shoot(page, info, "delete-confirm");
  await dialog.getByRole("button", { name: "Delete from iCloud", exact: true }).click();
  await expect(dialog.locator("[data-icloud-view]")).toHaveAttribute("data-icloud-view", "mode");
});

test("the Supporter sheet of the iPhone's owner: iCloud sync first, the email optional", async ({ page }, info) => {
  await open(page);
  const you = await openYou(page);
  await you.locator("[data-supporter]").first().click();
  const sheet = page.locator('[data-sheet-kind="supporter"]');
  const owner = sheet.locator("[data-supporter-entitled]");
  await expect(owner).toContainText("Paper, Sepia, the heart and iCloud sync are yours. No account needed.");
  await expect(owner.locator("[data-add-email]")).toContainText("Optional: add your email");
  await expect(owner.locator("[data-add-email]")).toContainText("You can skip it.");
  await shoot(page, info, "supporter-owner");
  for (const name of ["Set up iCloud sync", "Add email"]) {
    const box = (await owner.getByRole("button", { name }).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(48);
  }
  await owner.getByRole("button", { name: "Set up iCloud sync" }).click();
  await expect(sharedDialog(page).locator("[data-icloud-view]")).toHaveAttribute("data-icloud-view", "mode");
});

test("large text: the choice and the overview keep their words whole", async ({ page }, info) => {
  await open(page, { "demo.icloud": "zone_deleted" }, { system: { powerSave: false, lowRam: false, textScale: 1.3 } });
  const you = await openYou(page);
  await you.locator('[data-sync-card="on"] .ys-sync-status').click();
  const dialog = sharedDialog(page);
  await expect(dialog.locator('[data-icloud-banner="pause:zone_deleted"]')).toBeVisible();
  const clipped = await dialog.evaluate((el) => [...el.querySelectorAll<HTMLElement>("button, dt, dd")].filter((n) => !n.closest("[inert]") && n.scrollWidth > n.clientWidth + 1).map((n) => n.textContent));
  expect(clipped).toEqual([]);
  await shoot(page, info, "large-text-pause");
});

test("on the Fold the dialog stays inside the screen", async ({ page }, info) => {
  await open(page, { "demo.icloud": "counts" }, { viewport: FOLD });
  const you = await openYou(page);
  await you.locator('[data-sync-card="on"] .ys-sync-status').click();
  const box = (await sharedDialog(page).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(FOLD.width);
  expect(box.y + box.height).toBeLessThanOrEqual(FOLD.height);
  await shoot(page, info, "fold-overview");
});

test("iPhone Duo's outer screen: the dialog keeps clear of the vertical bar", async ({ page }, info) => {
  await open(page, { "demo.icloud": "counts" }, { viewport: DUO_OUTER.viewport, insets: DUO_OUTER.insets as never, bar: DUO_OUTER.bar });
  const you = await openYou(page);
  await you.locator('[data-sync-card="on"] .ys-sync-status').click();
  const box = (await sharedDialog(page).boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(DUO_OUTER.viewport.width - DUO_OUTER.insets.right);
  await shoot(page, info, "duo-overview");
});

for (const language of ["de", "pl", "fr", "ru"])
  test(`${language}: iCloud sync's labels fit the phone`, { tag: "@languages" }, async ({ page }, info) => {
    await open(page, { "demo.icloud": "account_switched", language });
    const problems: string[] = [];
    const check = async (frame: string) => {
      await waitForAnimations(page);
      for (const problem of await labelProblems(page)) problems.push(`${frame}: ${problem}`);
      // The shared dialog is outside the phone's root: its own controls stay inside it, on one line where they are buttons.
      if (await sharedDialog(page).count())
        for (const problem of await sharedDialog(page).evaluate((dialog) => {
          const out: string[] = [];
          const frame = dialog.getBoundingClientRect();
          if (frame.left < 0 || frame.right > innerWidth || frame.bottom > innerHeight) out.push("the dialog leaves the screen");
          for (const el of dialog.querySelectorAll<HTMLElement>("button, a, h2, h3, dt, dd")) {
            if (el.closest("[inert], [aria-hidden=true]") || !el.offsetParent) continue;
            const box = el.getBoundingClientRect();
            if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) out.push(`outside the dialog: ${el.textContent!.trim().slice(0, 40)}`);
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") out.push(`cut: ${el.textContent!.trim().slice(0, 40)}`);
          }
          return out;
        }))
          problems.push(`${frame}: ${problem}`);
      await shoot(page, info, `lang-${language}-${frame}`);
    };
    await page.locator("[data-screen]:not([hidden]) [data-account]").last().click();
    const you = page.locator('[data-sheet-kind="you"]');
    await expect(you.locator('[data-sync-card="on"]')).toBeVisible();
    await check("you");
    await you.locator('[data-sync-card="on"] .ys-sync-status').click();
    const dialog = sharedDialog(page);
    await expect(dialog.locator('[data-icloud-banner="pause:account_switched"]')).toBeVisible();
    await check("pause");
    await dialog.locator("[data-icloud-view] [data-icloud-turn-off]").click();
    await expect(dialog.locator('[data-icloud-view="turnOff"]')).toBeVisible();
    await check("turn-off");
    await dialog.locator('[data-icloud-view="turnOff"] footer button').last().click();
    await expect(dialog.locator('[data-icloud-view="mode"]')).toBeVisible();
    await dialog.locator('[data-icloud-view] [data-choice="relay"]').click();
    await check("mode");
    expect(problems).toEqual([]);
  });
