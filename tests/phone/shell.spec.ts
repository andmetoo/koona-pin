import { test, expect } from "@playwright/test";
import { FOLD, longPress, navPill, openPhone, systemBack, topScreen, waitForAnimations } from "./fixtures";
import { failOnce } from "../fixtures/app";

// The phone shell (NP-072b wave 0): the nav pill, the stack of screens, sheets and system Back.

test("the nav pill switches tabs, and the app's section follows", async ({ page }) => {
  await openPhone(page);
  const pill = navPill(page);
  await expect(pill.getByRole("button", { name: "Bookmarks", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText("Bookmarks");

  await pill.getByRole("button", { name: "Inbox" }).click();
  await expect(pill.getByRole("button", { name: "Inbox" })).toHaveAttribute("aria-current", "page");
  await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText(/^(Inbox|Sort inbox)$/);

  await pill.getByRole("button", { name: "Reading" }).click();
  await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText("Reading");

  await pill.getByRole("button", { name: "Feeds" }).click();
  await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText("Feeds");
  await expect(pill.getByRole("button", { name: "Bookmarks", exact: true })).not.toHaveAttribute("aria-current");
});

test("the nav pill hides on a pushed route and shows again at the root", async ({ page }) => {
  await openPhone(page);
  await expect(navPill(page)).toBeVisible();
  await topScreen(page).locator("[data-bookmark-id]").first().click();
  await expect(topScreen(page)).toHaveAttribute("data-route");
  await expect(navPill(page)).toHaveAttribute("data-hidden");
  // Slid below the screen's edge and faded out.
  await expect(navPill(page)).not.toBeInViewport();
  await topScreen(page).getByRole("button", { name: "Back" }).click();
  await expect(navPill(page)).not.toHaveAttribute("data-hidden");
  await expect(navPill(page)).toBeInViewport({ ratio: 1 });
});

test("system Back closes a sheet first, then pops the route, then says false at the root", async ({ page }) => {
  await openPhone(page);
  // At the root with nothing open: Android goes to the background.
  expect(await systemBack(page)).toBe(false);

  await topScreen(page).locator("[data-bookmark-id]").first().click();
  const reader = topScreen(page);
  await expect(reader).toHaveAttribute("data-route");
  await reader.getByRole("button", { name: "More" }).click();
  const menu = page.locator('[data-sheet-kind="bookmarkMenu"]');
  await expect(menu.getByRole("dialog")).toBeVisible();

  expect(await systemBack(page)).toBe(true);
  await expect(menu).toHaveCount(0);
  await expect(topScreen(page)).toHaveAttribute("data-route");

  expect(await systemBack(page)).toBe(true);
  await expect(topScreen(page)).not.toHaveAttribute("data-route");
  await expect(navPill(page)).toBeVisible();

  expect(await systemBack(page)).toBe(false);
});

/** iOS's edge swipe as the plugin reports it (src/platform/back.ts, `backDrag`). */
const edge = (page: import("@playwright/test").Page, phase: "begin" | "move" | "end" | "cancel", x = 0, velocity = 0) =>
  page.evaluate(
    ([p, at, v]) =>
      (window as unknown as { __KOONA_MOBILE__: { backDrag: (phase: string, x: number, velocity: number) => boolean } }).__KOONA_MOBILE__.backDrag(p as string, at as number, v as number),
    [phase, x, velocity] as const,
  );

test("the edge swipe moves the reader with the finger over the list; short of 40 % it comes back, past it goes back", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).locator("[data-bookmark-id]").first().click();
  const reader = topScreen(page);
  await expect(reader).toHaveAttribute("data-route");
  await waitForAnimations(page);
  const list = page.locator('[data-screen][data-depth="0"]');

  expect(await edge(page, "begin")).toBe(true);
  expect(await edge(page, "move", 100)).toBe(true);
  await expect(reader).toHaveCSS("translate", "100px");
  // The list shows under it, still inert, coming in from the left.
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("inert");
  expect(await edge(page, "end", 100, 0)).toBe(true);
  await expect(reader).not.toHaveAttribute("data-dragged");
  await expect(topScreen(page)).toHaveAttribute("data-route");
  await expect(list).toBeHidden();

  await edge(page, "begin");
  await edge(page, "move", 260);
  expect(await edge(page, "end", 260, 0)).toBe(true);
  await expect(topScreen(page)).not.toHaveAttribute("data-route");
  await expect(navPill(page)).toBeVisible();
  // At the root nothing follows: the plugin's own rule decides.
  expect(await edge(page, "begin")).toBe(false);
  expect(await edge(page, "end", 200, 0)).toBe(false);
});

test("with a sheet open the edge swipe is the plugin's: the sheet closes, the reader stays", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).locator("[data-bookmark-id]").first().click();
  const reader = topScreen(page);
  await reader.getByRole("button", { name: "More" }).click();
  const menu = page.locator('[data-sheet-kind="bookmarkMenu"]');
  await expect(menu.getByRole("dialog")).toBeVisible();
  expect(await edge(page, "begin")).toBe(false);
  expect(await edge(page, "end", 200, 0)).toBe(false);
  expect(await systemBack(page)).toBe(true);
  await expect(menu).toHaveCount(0);
  await expect(topScreen(page)).toHaveAttribute("data-route");
});

test("the account cluster opens You & sync; the scrim and Back close it", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).locator("[data-account]").click();
  const you = page.locator('[data-sheet-kind="you"]');
  await expect(you.getByRole("dialog", { name: "You & sync" })).toBeVisible();
  await page.locator(".ph-scrim").click({ position: { x: 20, y: 20 } });
  await expect(you).toHaveCount(0);

  await topScreen(page).locator("[data-account]").click();
  await expect(you.getByRole("dialog")).toBeVisible();
  expect(await systemBack(page)).toBe(true);
  await expect(you).toHaveCount(0);

  await topScreen(page).locator("[data-account]").click();
  await expect(you.getByRole("dialog")).toBeVisible();
  // Settings from the sheet: the sheet closes, the settings route is pushed.
  await you.getByRole("button", { name: "Settings" }).click();
  await expect(you).toHaveCount(0);
  await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText("Settings");
});

test('"+" opens the New link sheet; dragging its grabber down dismisses it', async ({ page }) => {
  await openPhone(page);
  await navPill(page).getByRole("button", { name: "New link" }).click();
  const sheet = page.locator('[data-sheet-kind="newLink"]');
  const dialog = sheet.getByRole("dialog", { name: "New link" });
  await expect(dialog).toBeVisible();
  await waitForAnimations(page, dialog);
  const grab = (await sheet.locator(".ph-sheet-grab").boundingBox())!;
  await page.mouse.move(grab.x + grab.width / 2, grab.y + grab.height / 2);
  await page.mouse.down();
  await page.mouse.move(grab.x + grab.width / 2, grab.y + 100, { steps: 5 });
  await page.mouse.move(grab.x + grab.width / 2, grab.y + 260, { steps: 5 });
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
});

test("a sheet grabbed while it still rises follows the finger from where it is, and a held release keeps it", async ({ page }) => {
  await openPhone(page);
  await navPill(page).getByRole("button", { name: "New link" }).click();
  const sheet = page.locator('[data-sheet-kind="newLink"]');
  const dialog = sheet.getByRole("dialog", { name: "New link" });
  await expect(dialog).toBeAttached();
  // Its rise held a little way in, as a finger would find it.
  await dialog.evaluate((el) => el.getAnimations().forEach((a) => (a.pause(), (a.currentTime = 60))));
  const rising = (await dialog.boundingBox())!;
  const grab = (await sheet.locator(".ph-sheet-grab").boundingBox())!;
  const x = grab.x + grab.width / 2;
  await page.mouse.move(x, grab.y + grab.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, grab.y + grab.height / 2 + 40, { steps: 5 });
  const dragged = (await dialog.boundingBox())!;
  expect(Math.abs(dragged.y - (rising.y + 40))).toBeLessThan(2);
  // Held before letting go: no flick, and 40 px is short of dismissing.
  await page.waitForTimeout(150);
  await page.mouse.up();
  await waitForAnimations(page, dialog);
  await expect(dialog).toBeVisible();
});

test("an Edit from the long-press menu opens the edit sheet; Cancel closes the editor", async ({ page }) => {
  await openPhone(page);
  const row = topScreen(page).locator("[data-bookmark-id]").first();
  const menu = page.locator('[data-sheet-kind="bookmarkMenu"]');
  await longPress(page, row, menu.getByRole("dialog"), { x: 40, y: 20 });
  await menu.getByRole("button", { name: "Edit" }).click();
  const edit = page.locator('[data-sheet-kind="edit"]');
  await expect(edit.getByRole("dialog", { name: "Edit link" })).toBeVisible();
  await edit.getByRole("button", { name: "Cancel" }).click();
  await expect(edit).toHaveCount(0);
  // The editor is closed with it: Back has nothing left over the root.
  expect(await systemBack(page)).toBe(false);
});

/** Moves the first bookmark to the trash from its menu: the app says so with Undo. */
async function trashFirst(page: import("@playwright/test").Page) {
  await topScreen(page).getByRole("button", { name: "Search" }).waitFor();
  const row = topScreen(page).locator("[data-bookmark-id]").first();
  const title = (await row.locator(".ph-row").textContent())!;
  await topScreen(page).locator("[data-bookmark-id]").first().click();
  await topScreen(page).getByRole("button", { name: "More" }).click();
  await page.locator('[data-sheet-kind="bookmarkMenu"]').getByRole("button", { name: "Move to Trash" }).click();
  await topScreen(page).getByRole("button", { name: "Back" }).click();
  return title;
}

test("the snackbar shows the app's notice above the pill; Undo takes the change back", async ({ page }) => {
  await openPhone(page);
  const title = await trashFirst(page);
  const snackbar = page.locator("[data-snackbar]");
  await expect(snackbar).toBeVisible();
  await expect(topScreen(page).locator(".ph-row", { hasText: title })).toHaveCount(0);
  const bar = (await snackbar.boundingBox())!;
  const pill = (await navPill(page).boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(pill.y);
  await snackbar.getByRole("button", { name: "Undo" }).click();
  await expect(topScreen(page).locator(".ph-row", { hasText: title })).toHaveCount(1);
});

test("the snackbar goes after 5 s, and waits while a finger is on it", async ({ page }) => {
  await page.clock.install();
  await openPhone(page);
  await trashFirst(page);
  const snackbar = page.locator("[data-snackbar]");
  await expect(snackbar).toBeVisible();
  // The reader's lift (over its action pill) goes with it: the snackbar slides down first, and a
  // finger is put where it comes to rest.
  await waitForAnimations(page, page.locator(".ph-snackbar-slot"));
  const box = (await snackbar.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.clock.runFor(8000);
  await expect(snackbar).toBeVisible();
  await page.mouse.up();
  await page.mouse.move(box.x + 40, box.y - 200);
  await page.clock.runFor(6000);
  await expect(snackbar).toHaveCount(0);
});

test("snackbar over a shared dialog inherits phone styles, tracks keyboard lift, and cleans up on close (NP-092)", async ({ page }) => {
  await openPhone(page, { settings: { "demo.supporter": "canceling", "demo.sync": "on" } });
  await topScreen(page).locator("[data-account]").click();
  const you = page.locator('[data-sheet-kind="you"]:not([data-leaving])');
  await expect(you).toBeVisible();
  await you.locator('[data-supporter="plan"]').click();
  await page.locator('[data-sheet-kind="plan"]:not([data-leaving])').getByRole("button", { name: /Sync/ }).click();
  const dialog = page.locator("dialog[open]");
  await failOnce(page, "openUrl", "internal", "No browser to open the link");
  await dialog.getByRole("button", { name: "Help ↗" }).click();
  const snackbar = dialog.locator(".ph-snackbar").filter({ hasText: "No browser to open the link" });
  await expect(snackbar).toBeVisible();
  // The phone's pill, not a bare box: its styles come with it into the dialog.
  expect(await snackbar.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("999px");
  const onTop = await snackbar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(onTop).toBe(true);
  // The keyboard comes up: the root lifts and says so; the snackbar in the dialog lifts with it.
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-phone]")!;
    root.style.setProperty("--ph-lift", "240px");
    root.setAttribute("data-keyboard", "");
  });
  const box = dialog.locator(".phone");
  await expect(box).toHaveAttribute("data-keyboard", "");
  expect(await box.evaluate((el) => el.style.getPropertyValue("--ph-lift"))).toBe("240px");
  // Closed while the dialog stays: no second «phone» is left in it.
  await snackbar.getByRole("button", { name: "Close" }).click();
  await expect(snackbar).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".phone, [data-fold], [data-pill], [data-keyboard]")).toHaveCount(0);

  // Triggered again and dialog dismissed: the same alert returns to the phone.
  await failOnce(page, "openUrl", "internal", "No browser to open the link");
  await dialog.getByRole("button", { name: "Help ↗" }).click();
  await expect(snackbar).toBeVisible();
  await snackbar.evaluate((el) => el.setAttribute("data-same", ""));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-phone] .ph-snackbar[data-same]")).toBeVisible();
});

test.describe("on the Fold's inner screen", () => {
  test("the rail replaces the nav pill and switches tabs", async ({ page }) => {
    await openPhone(page, { viewport: FOLD, insets: { top: 32, right: 0, bottom: 24, left: 0 } });
    await expect(navPill(page)).toHaveCount(0);
    const rail = page.locator("[data-rail]");
    await expect(rail).toBeVisible();
    await rail.getByRole("button", { name: "Feeds" }).click();
    await expect(topScreen(page).getByRole("heading", { level: 1 })).toHaveText("Feeds");
  });
});
