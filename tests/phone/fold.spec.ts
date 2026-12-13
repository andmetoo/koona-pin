import { expect, type Locator, type Page, test } from "@playwright/test";
import { FOLD, longPress, navPill, openPhone, PHONE, systemBack, topScreen } from "./fixtures";

// The Galaxy Z Fold's inner screen (NP-072b wave 2, frames FL1–FL3): the vertical rail on the side
// the person holds, the list pane next to it, the detail sheet on the far side; the handedness
// switch; Back on the Fold; and what survives folding and unfolding, on the demo backend.

/** FL1's Android zones: a 32 status bar and a 24 gesture inset. */
const INSETS = { top: 32, right: 0, bottom: 24, left: 0 };

const rail = (page: Page) => page.locator("[data-rail]");
const primary = (page: Page) => page.locator("[data-rail-primary]");
const listPane = (page: Page) => page.locator('[data-pane="list"]');
const detailPane = (page: Page) => page.locator('[data-pane="detail"]');
const detailScreen = (page: Page) => detailPane(page).locator("[data-screen]:not([hidden])");
const rows = (page: Page) => listPane(page).locator("[data-screen]:not([hidden]) [data-bookmark-id]");
const editSheet = (page: Page) => page.locator('[data-sheet-kind="edit"]');

const openFold = (page: Page, settings: Record<string, string> = {}) => openPhone(page, { viewport: FOLD, insets: INSETS, settings });

const box = async (locator: Locator) => (await locator.boundingBox())!;

test("the rail is on the right by default, the list next to it and the detail sheet on the far side", async ({ page }) => {
  await openFold(page);
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "right");
  await expect(navPill(page)).toHaveCount(0);

  // 72 wide, 32 from the edge (clear of the 24 back-gesture strip), 16 above the gesture inset.
  const r = await box(rail(page));
  expect(r.width).toBe(72);
  expect(Math.round(FOLD.width - (r.x + r.width))).toBe(32);
  expect(Math.round(FOLD.height - (r.y + r.height))).toBe(24 + 16);
  // The Inbox's name says how many wait there, as its badge does.
  await expect(rail(page).getByRole("button", { name: "Inbox: 2 waiting", exact: true })).toBeVisible();
  for (const name of ["Bookmarks", "Reading", "Feeds", "New link"]) await expect(rail(page).getByRole("button", { name, exact: true })).toBeVisible();
  await expect(rail(page).getByRole("button", { name: "Bookmarks", exact: true })).toHaveAttribute("aria-current", "page");
  // The account cluster stands above the rail, centred on it, and not in the list's header.
  const account = await box(page.locator(".ph-rail-account [data-account]"));
  expect(account.y + account.height).toBeLessThanOrEqual(r.y);
  expect(Math.abs(account.x + account.width / 2 - (r.x + r.width / 2))).toBeLessThan(1);
  await expect(listPane(page).locator("[data-account]")).toHaveCount(0);
  // With the keyboard up the whole column hides and leaves the focus order, the account too.
  await page.evaluate(() => document.documentElement.style.setProperty("--kp-inset-bottom", "334px"));
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect(page.locator(".ph-rail-column")).toHaveAttribute("inert", "");
  await page.evaluate(() => document.documentElement.style.setProperty("--kp-inset-bottom", `${24}px`));
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect(page.locator(".ph-rail-column")).not.toHaveAttribute("inert");
  // Nothing selected: no primary action, the calm empty sheet.
  await expect(primary(page)).toHaveCount(0);
  await expect(page.locator("[data-detail-empty]")).toBeVisible();

  const detail = await box(detailPane(page));
  const list = await box(listPane(page));
  expect(Math.round(detail.x)).toBe(24);
  expect(Math.round(detail.y)).toBe(32 + 16);
  expect(list.x).toBeGreaterThanOrEqual(detail.x + detail.width);
  expect(list.x + list.width).toBeLessThanOrEqual(r.x);
  // The multitasking handle at the top centre stays clear: nothing tappable above the sheet.
  expect(detail.y).toBeGreaterThan(46);
});

test("controls on the left are the exact mirror", async ({ page }) => {
  await openFold(page, { foldHand: "left" });
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "left");
  const r = await box(rail(page));
  expect(Math.round(r.x)).toBe(32);
  const detail = await box(detailPane(page));
  const list = await box(listPane(page));
  expect(Math.round(FOLD.width - (detail.x + detail.width))).toBe(24);
  expect(list.x).toBeGreaterThanOrEqual(r.x + r.width);
  expect(list.x + list.width).toBeLessThanOrEqual(detail.x);

  // The sheet's circles mirror too: more on the outer (right) side, favourite next to the list.
  await rows(page).nth(1).click();
  const more = await box(detailScreen(page).getByRole("button", { name: "More" }));
  const open = await box(detailScreen(page).getByRole("button", { name: "Open original" }));
  const heart = await box(detailScreen(page).getByRole("button", { name: /favorite/i }));
  // Reading stands next to the heart, between it and open original (#414).
  const book = await box(detailScreen(page).getByRole("button", { name: "Send to Reading", exact: true }));
  expect(more.x).toBeGreaterThan(open.x);
  expect(open.x).toBeGreaterThan(book.x);
  expect(book.x).toBeGreaterThan(heart.x);
  // Text stays left-aligned.
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toHaveCSS("text-align", /start|left/);
});

test("a long press on the rail opens its popover: it moves the controls, and the side stays after a reload", async ({ page }) => {
  await openFold(page);
  const menu = page.locator("[data-rail-menu]");
  await longPress(page, rail(page), menu, { x: 36, y: 30 });
  await expect(menu).toBeVisible();
  await expect(menu).toContainText("Navigation rail");
  await expect(menu.getByRole("menuitem", { name: "Move controls to the left" })).toBeFocused();
  // The long press is not a tap: the place under the finger did not change.
  await expect(rail(page).getByRole("button", { name: "Inbox" })).not.toHaveAttribute("aria-current", "page");

  await menu.getByRole("menuitem", { name: "Move controls to the left" }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "left");
  expect(Math.round((await box(rail(page))).x)).toBe(32);

  await page.reload();
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "left");

  // Escape and Back close it without a change.
  await longPress(page, rail(page), menu, { x: 36, y: 30 });
  await expect(menu.getByRole("menuitem", { name: "Move controls to the right" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await longPress(page, rail(page), menu, { x: 36, y: 30 });
  // Focus comes after the menu has taken its place for Back: visible alone is a moment too early.
  await expect(menu.getByRole("menuitem", { name: "Move controls to the right" })).toBeFocused();
  expect(await systemBack(page)).toBe(true);
  await expect(menu).toHaveCount(0);
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "left");

  // "Layout settings…" opens Settings → Layout in the detail sheet.
  await longPress(page, rail(page), menu, { x: 36, y: 30 });
  await menu.getByRole("menuitem", { name: "Layout settings…" }).click();
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toHaveText("Layout");
  await expect(detailScreen(page).getByRole("radio", { name: "Controls on the left" })).toBeChecked();
  await detailScreen(page).getByRole("radio", { name: "Controls on the right" }).click();
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-hand", "right");
});

test("a row's tap selects it into the detail sheet; Read on the rail opens the reader there; Back walks back", async ({ page }) => {
  await openFold(page);
  const row = rows(page).nth(1);
  const title = (await row.locator(".ph-row").textContent())!;
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(detailScreen(page)).toContainText(/Saved /);
  // The list stays: the tab's screen still shows beside it.
  await expect(listPane(page).getByRole("heading", { level: 1 })).toHaveText("Bookmarks");
  await expect(primary(page)).toHaveAccessibleName("Read");

  await primary(page).click();
  await expect(detailScreen(page).getByRole("progressbar", { name: "Read so far" })).toBeVisible();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(primary(page)).toHaveCount(0);

  // Back: the reader, then the selection, then nothing to close at the tab's root.
  expect(await systemBack(page)).toBe(true);
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toHaveText(title);
  expect(await systemBack(page)).toBe(true);
  await expect(page.locator("[data-detail-empty]")).toBeVisible();
  await expect(row).not.toHaveAttribute("aria-current", "true");
  expect(await systemBack(page)).toBe(false);

  // Another row replaces the selection; Back clears it in one step.
  await rows(page).nth(0).click();
  await rows(page).nth(2).click();
  await expect(rows(page).nth(2)).toHaveAttribute("aria-current", "true");
  expect(await systemBack(page)).toBe(true);
  await expect(page.locator("[data-detail-empty]")).toBeVisible();
});

test("Search fills the list pane; Cancel closes it with the result chosen from it", async ({ page }) => {
  await openFold(page);
  await listPane(page).getByRole("button", { name: /Search/ }).click();
  await page.keyboard.type("design");
  const result = listPane(page).locator("[data-screen]:not([hidden]) [data-bookmark-id]").first();
  await result.click();
  await expect(result).toHaveAttribute("aria-current", "true");
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toBeVisible();
  await listPane(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("[data-detail-empty]")).toBeVisible();
  await expect(listPane(page).getByRole("heading", { level: 1 })).toHaveText("Bookmarks");
});

test("a post from Feeds fills the detail sheet; Save on the rail saves it as a bookmark", async ({ page }) => {
  await openFold(page);
  await rail(page).getByRole("button", { name: "Feeds" }).click();
  const post = listPane(page).locator(".fd-post").first();
  const title = (await post.locator(".fd-title").textContent())!;
  await post.click();
  await expect(post).toHaveAttribute("aria-current", "true");
  await expect(detailScreen(page).locator(".reader-title")).toHaveText(title);
  for (const name of ["Text and theme", "Open original", "Add to Reading"]) await expect(detailScreen(page).getByRole("button", { name })).toBeVisible();

  await expect(primary(page)).toHaveAccessibleName("Save as bookmark");
  await primary(page).click();
  await expect(primary(page)).toHaveAccessibleName("Saved as a bookmark");
  await expect(primary(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-snackbar]")).toBeVisible();
  await expect(post).toContainText("Saved");
});

test("folding and unfolding keeps the tab, the open bookmark or post, and an edit's draft", async ({ page }) => {
  await openPhone(page, { viewport: PHONE });
  // A phone's reader becomes the Fold's selection, read in the detail sheet…
  const first = topScreen(page).locator("[data-bookmark-id]").nth(1);
  const id = await first.getAttribute("data-bookmark-id");
  await first.click();
  await expect(topScreen(page).getByRole("progressbar", { name: "Read so far" })).toBeVisible();
  await page.setViewportSize(FOLD);
  await expect(rail(page)).toBeVisible();
  await expect(detailScreen(page).getByRole("progressbar", { name: "Read so far" })).toBeVisible();
  await expect(rows(page).and(page.locator(`[data-bookmark-id="${id}"]`))).toHaveAttribute("aria-current", "true");

  // …and a bookmark chosen on the Fold is its reader once folded; Back returns to the list.
  const other = rows(page).nth(2);
  const label = (await other.locator(".ph-row").textContent())!;
  await other.click();
  await expect(detailScreen(page).getByRole("heading", { level: 1 })).toHaveText(label);
  await page.setViewportSize(PHONE);
  await expect(topScreen(page)).toHaveAttribute("aria-label", label);
  await expect(topScreen(page).getByRole("progressbar", { name: "Read so far" })).toBeVisible();
  expect(await systemBack(page)).toBe(true);
  await expect(navPill(page)).toBeVisible();
  expect(await systemBack(page)).toBe(false);

  // The tab and a post: Feeds stays open, the post moves between the stack and the detail sheet.
  await navPill(page).getByRole("button", { name: "Feeds" }).click();
  const post = topScreen(page).locator(".fd-post").first();
  const postTitle = (await post.locator(".fd-title").textContent())!;
  await post.click();
  await expect(topScreen(page).locator(".reader-title")).toHaveText(postTitle);
  await page.setViewportSize(FOLD);
  await expect(rail(page).getByRole("button", { name: "Feeds" })).toHaveAttribute("aria-current", "page");
  await expect(detailScreen(page).locator(".reader-title")).toHaveText(postTitle);
  await expect(listPane(page).locator(".fd-post").first()).toHaveAttribute("aria-current", "true");
  await page.setViewportSize(PHONE);
  await expect(topScreen(page).locator(".reader-title")).toHaveText(postTitle);
  expect(await systemBack(page)).toBe(true);

  // An open sheet and what was typed in it.
  await navPill(page).getByRole("button", { name: "Bookmarks", exact: true }).click();
  await longPress(page, topScreen(page).locator("[data-bookmark-id]").first(), page.locator('[data-sheet-kind="bookmarkMenu"]'), { x: 40, y: 20 });
  await page.locator('[data-sheet-kind="bookmarkMenu"]').getByRole("button", { name: "Edit" }).click();
  const field = editSheet(page).getByRole("textbox", { name: "Title" });
  await field.fill("A draft that survives the hinge");
  await page.setViewportSize(FOLD);
  await expect(rail(page)).toBeVisible();
  await expect(editSheet(page)).toBeVisible();
  await expect(field).toHaveValue("A draft that survives the hinge");
  await page.setViewportSize(PHONE);
  await expect(navPill(page)).toBeAttached();
  await expect(field).toHaveValue("A draft that survives the hinge");
});

/** A Galaxy S23+ held sideways (2340 × 1080 at density 420): wider than 840, but 411 tall. */
const SIDEWAYS = { width: 891, height: 411 };
/** The Fold layout's least height: `FOLD` in src/shell/phone/PhoneShell.tsx says the same. */
const FOLD_MIN_HEIGHT = 600;
const SUPPORTER = { "demo.supporter": "supporter", "demo.sync": "on" };

/** The topmost edge of anything drawn in the rail's column, or null when nothing of it is drawn. */
const columnTop = (page: Page) =>
  page.evaluate(() => {
    const column = document.querySelector(".ph-rail-column");
    if (!column) return null;
    const tops = [column, ...column.querySelectorAll("*")].map((el) => el.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0).map((b) => b.top);
    return tops.length ? Math.min(...tops) : null;
  });

test("a phone held sideways keeps the phone's layout: nothing climbs under the status bar", async ({ page }) => {
  const insets = { top: 24, right: 0, bottom: 24, left: 0 };
  await openPhone(page, { viewport: SIDEWAYS, insets, settings: SUPPORTER });
  await expect(page.locator("[data-phone]")).not.toHaveAttribute("data-fold");
  await expect(navPill(page)).toBeVisible();
  await expect(rail(page)).toHaveCount(0);
  // Nothing in a rail column sits above the status bar (there is no column at all).
  expect(await columnTop(page)).toBeNull();
  // The account stands in the list's header, below the status bar; the pill above the gesture inset.
  const account = await box(topScreen(page).locator("[data-account]"));
  expect(account.y).toBeGreaterThanOrEqual(insets.top);
  const pill = await box(navPill(page));
  expect(pill.y + pill.height).toBeLessThanOrEqual(SIDEWAYS.height - insets.bottom);

  // Turned upright again, then unfolded: the Fold's layout comes back.
  await page.setViewportSize({ width: SIDEWAYS.height, height: SIDEWAYS.width });
  await expect(navPill(page)).toBeVisible();
  await page.setViewportSize(FOLD);
  await expect(rail(page)).toBeVisible();
});

test("at its shortest the Fold's layout keeps the rail's tallest column below the status bar", async ({ page }) => {
  // A Supporter's upright heart and sync circle, a primary action and Android's three-button bar.
  const insets = { top: 32, right: 0, bottom: 48, left: 0 };
  await openPhone(page, { viewport: { width: SIDEWAYS.width, height: FOLD_MIN_HEIGHT }, insets, settings: SUPPORTER });
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-fold", "true");
  await expect(page.locator(".ph-rail-account [data-account]")).toBeVisible();
  await rows(page).nth(1).click();
  await expect(primary(page)).toBeVisible();
  await expect(page.locator(".ph-rail-column")).toBeVisible();
  await expect(page.locator(".ph-rail-column")).not.toHaveAttribute("data-hidden");
  const top = await columnTop(page);
  expect(top).not.toBeNull();
  expect(top!).toBeGreaterThanOrEqual(insets.top + 16);

  // A pixel shorter is a phone's window.
  await page.setViewportSize({ width: SIDEWAYS.width, height: FOLD_MIN_HEIGHT - 1 });
  await expect(page.locator("[data-phone]")).not.toHaveAttribute("data-fold");
  await expect(rail(page)).toHaveCount(0);
});
