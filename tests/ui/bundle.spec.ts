// The bundle (share-bundle.md, piece B): the capsule, the panel and its ways in, against the browser
// preview; the system Save dialog is mocked.
import { test, expect, type Page } from "@playwright/test";
import { openApp } from "../fixtures/app";

const capsule = (page: Page) => page.locator("[data-bundle-capsule] > button").first();
const panel = (page: Page) => page.getByRole("dialog", { name: /./ }).and(page.locator("[data-bundle-panel]"));
const bar = (page: Page) => page.getByRole("toolbar", { name: "Selected bookmarks" });
const announcer = (page: Page) => page.locator("[data-announcer]");
const sidebar = (page: Page) => page.getByRole("complementary", { name: "Library" });
const card = (page: Page, title: string) =>
  page.locator("article[data-bookmark-id]").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
const rows = (page: Page) => panel(page).locator("[data-bundle-row] > button[aria-expanded]");

async function select(page: Page, titles: string[]) {
  for (const title of titles) await card(page, title).locator("h2").first().click({ modifiers: ["ControlOrMeta"] });
  await expect(bar(page).getByRole("status")).toHaveText(`${titles.length} selected`);
}
async function addSelection(page: Page) {
  await bar(page).getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: /^Add to bundle/ }).click();
}
async function openFromMenu(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Share as list…/ }).click();
  await expect(panel(page)).toBeVisible();
}
/** Save answers as the desktop app would, and keeps what it was given. */
async function mockSave(page: Page, delay = 0) {
  await page.evaluate(async (delay) => {
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const calls: { text: string; id: string; name?: string }[] = [];
    (window as unknown as { saveCalls: typeof calls }).saveCalls = calls;
    bundleApi.save = async (text, id, name) => {
      calls.push({ text, id, name });
      // The system dialog takes a while to come up.
      await new Promise((done) => setTimeout(done, delay));
      return { outcome: "saved", file_name: name ?? `${id}.kpin`, count: 1 };
    };
  }, delay);
}
const saveCalls = (page: Page) => page.evaluate(() => (window as unknown as { saveCalls: { text: string; id: string; name?: string }[] }).saveCalls);

test.beforeEach(({ page }) => openApp(page, { viewport: { width: 1200, height: 800 }, settings: { view: "grid" }, cards: 6 }));

test("Export → Add to bundle; the capsule sits above the bulk bar and comes down without it", async ({ page }) => {
  await expect(capsule(page)).toHaveAccessibleName("Bundle");
  await expect(page.locator("[data-bundle-count]")).toHaveCount(0);
  await select(page, ["The architecture of silence", "Typography is a voice"]);
  await addSelection(page);
  await expect(announcer(page)).toHaveText("Added 2 bookmarks to the bundle, 2 items");
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 2 items");
  const bottom = async () => 800 - (await capsule(page).boundingBox())!.y - (await capsule(page).boundingBox())!.height;
  // 24 + 52 (the bar) + 12 above the window's bottom while the bar shows (S6), never beside it.
  expect(Math.round(await bottom())).toBe(88);
  // Again: nothing new comes in.
  await addSelection(page);
  await expect(announcer(page)).toHaveText("Already in the bundle, 2 items");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(async () => Math.round(await bottom())).toBe(24);
});

test("“Add {view}” adds a collection, a tag, Bookmarks and a feed, each as its section says", async ({ page }) => {
  await sidebar(page).getByRole("treeitem", { name: /^Development/ }).click();
  await openFromMenu(page);
  // The empty bundle: the button of the empty state, focused.
  await expect(panel(page).locator("[data-bundle-empty]")).toBeVisible();
  const addDev = panel(page).getByRole("button", { name: /^Add Development · 1$/ });
  await expect(addDev).toBeFocused();
  await addDev.click();
  await expect(announcer(page)).toHaveText("Added Development to the bundle, 1 item");
  await expect(panel(page).locator("[data-bundle-section]")).toHaveCount(1);
  await expect(panel(page).locator("[data-bundle-add]")).toHaveCount(0);
  await expect(panel(page).getByRole("textbox", { name: "Title" })).toHaveValue("Development");

  // A tag of Bookmarks.
  await sidebar(page).getByRole("button", { name: /^All \d/ }).click();
  const tag = sidebar(page).getByRole("button", { name: "design", exact: true });
  await tag.click();
  await panel(page).locator("[data-bundle-add]").click();
  await expect(panel(page).locator("[data-bundle-section='tag:design']")).toBeVisible();
  await expect(panel(page).getByRole("textbox", { name: "Title" })).toHaveValue("Development and 1 more");
  await tag.click();

  // Bookmarks: what is not in yet goes to Links, on top.
  await panel(page).getByRole("button", { name: /^Add Bookmarks · 6$/ }).click();
  await expect(announcer(page)).toHaveText(/^Added \d bookmarks? to the bundle, 6 items$/);
  await expect(panel(page).locator("[data-bundle-section]").first()).toHaveAttribute("data-bundle-section", "links");
  await expect(panel(page).locator("[data-bundle-add]")).toHaveCount(0);

  // A feed: into Feeds, last. The feeds are in the Feeds mode (2.24.0).
  await page.getByRole("tab", { name: "Feeds" }).click();
  await sidebar(page).getByRole("button", { name: /^The Verge \d/ }).click();
  await panel(page).getByRole("button", { name: /^Add The Verge · 1$/ }).click();
  await expect(panel(page).locator("[data-bundle-section]").last()).toHaveAttribute("data-bundle-section", "feeds");
  await expect(panel(page).locator("[data-bundle-meta]")).toHaveText("7 items · CC-BY-4.0, attribution required");
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 7 items");
});

test("keyboard only: Tab to the capsule, Enter, F6 both ways, Delete a row, Esc back to the capsule", async ({ page }) => {
  await select(page, ["Typography is a voice", "Notes on attention"]);
  await addSelection(page);
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  // The capsule is in the tab order after the list.
  await card(page, "Notes on attention").focus();
  for (let i = 0; i < 40 && !(await capsule(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(capsule(page)).toBeFocused();
  await expect(capsule(page)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveAttribute("aria-modal", "false");
  await expect(capsule(page)).toHaveAttribute("aria-expanded", "true");
  await expect(rows(page).first()).toBeFocused();
  await page.keyboard.press("F6");
  await expect(page.locator("[data-view] [data-bookmark-id]:focus")).toHaveCount(1);
  await page.keyboard.press("F6");
  await expect(rows(page).first()).toBeFocused();
  // Enter opens a row; Delete removes the focused one and leaves the library alone.
  await page.keyboard.press("Enter");
  await expect(rows(page).first()).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toBeFocused();
  await expect(page.locator("[data-bookmark-id]")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(capsule(page)).toBeFocused();
  // From ⋯ the focus goes back to ⋯.
  await openFromMenu(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeFocused();
});

test("Save writes the built list under the title's name; Copy gives Markdown; Clear has Undo", async ({ page, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockSave(page);
  await sidebar(page).getByRole("treeitem", { name: /^Design/ }).click();
  await openFromMenu(page);
  await panel(page).getByRole("button", { name: /^Add Design/ }).click();
  await panel(page).getByRole("button", { name: "Add description and author" }).click();
  await panel(page).getByRole("textbox", { name: "Description" }).fill("Two good reads.");
  await panel(page).getByRole("button", { name: "Save .kpin…" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Saved design.kpin");
  await expect(panel(page).getByRole("button", { name: "Show" })).toBeVisible();
  const [call] = await saveCalls(page);
  expect(call.id).toBe("design");
  const file = JSON.parse(call.text);
  expect(file).toMatchObject({ format: "koona", title: "Design", description: "Two good reads.", license: "CC-BY-4.0" });
  expect(file.sections).toEqual([expect.objectContaining({ name: "Design" })]);
  // The contents stay after a save.
  await expect(rows(page)).toHaveCount(2);

  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Copy as Markdown" }).click();
  await expect(panel(page).getByRole("status")).toHaveText(/^Copied 2 links as Markdown/);
  if (browserName === "chromium")
    expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toMatch(/^# Design\n\nTwo good reads\.\n\n## Design\n\n- \[/);

  await panel(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(panel(page).locator("[data-bundle-empty]")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Save .kpin…" })).toBeDisabled();
  await expect(panel(page).getByRole("button", { name: "Share" })).toBeDisabled();
  await panel(page).getByRole("button", { name: "Undo" }).click();
  await expect(rows(page)).toHaveCount(2);
});

test("without a file manager the Saved notice offers no “Show”", async ({ page }) => {
  // A desktop build whose capabilities have no file manager, as a phone's do (platform.ts).
  await page.addInitScript(() => {
    (window as { __KOONA__?: unknown }).__KOONA__ = {
      platform: "desktop",
      capabilities: { file_manager: false, tray: true, menu_bar: false, autostart: true, updates: "self", browser_capture: true, mcp: true, quit: true, folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "paddle" },
    };
  });
  await page.reload();
  await mockSave(page);
  await sidebar(page).getByRole("treeitem", { name: /^Design/ }).click();
  await openFromMenu(page);
  await panel(page).getByRole("button", { name: /^Add Design/ }).click();
  await panel(page).getByRole("button", { name: "Save .kpin…" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Saved design.kpin");
  await expect(panel(page).getByRole("button", { name: "Clear" }).last()).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Show" })).toHaveCount(0);
});

test("a double click on Save opens one dialog; a title in Cyrillic names the file, the id stays ASCII", async ({ page }) => {
  await mockSave(page, 300);
  await sidebar(page).getByRole("treeitem", { name: /^Design/ }).click();
  await openFromMenu(page);
  await panel(page).getByRole("button", { name: /^Add Design/ }).click();
  await panel(page).getByRole("textbox", { name: "Title" }).fill("Мои ссылки");
  // Two clicks before React renders again, as a fast double click on a busy machine lands.
  await panel(page)
    .getByRole("button", { name: "Save .kpin…" })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(panel(page).getByRole("status")).toContainText("Saved мои-ссылки.kpin");
  const calls = await saveCalls(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ id: "moi-ssylki", name: "мои-ссылки.kpin" });
  const file = JSON.parse(calls[0].text);
  expect(file.title).toBe("Мои ссылки");
  expect(file.id).toBe("moi-ssylki");
});

test("the resting capsule has no hide button, hides in Reading Mode, and accepts drag-and-drop", async ({ page }) => {
  await expect(capsule(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide the bundle" })).toHaveCount(0);

  // Reading Mode hides the capsule and brings it back on exit.
  await card(page, "Typography is a voice").locator("h2").first().click();
  await page.keyboard.press("Space");
  await expect(page.locator("[data-bundle-capsule]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(capsule(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);

  await select(page, ["Typography is a voice"]);
  await addSelection(page);
  await page.keyboard.press("Escape");
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 1 item");

  await select(page, ["The architecture of silence", "Noticing the everyday"]);
  const target = page.locator("[data-bundle-capsule]");
  const preview = page.locator("[data-bookmark-id][data-selected] [data-preview]").first();
  const a = (await preview.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2 + 8, { steps: 3 });
  await expect(target).toBeVisible();
  await expect(target).not.toHaveAttribute("data-over");
  const b = (await target.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
  await expect(target).toHaveAttribute("data-over", "");
  await expect(target).toContainText("Add 2 bookmarks to bundle");
  await expect(page.locator("[data-drop-hint]")).toHaveText("Add 2 bookmarks to bundle");
  await page.mouse.up();
  await expect(announcer(page)).toHaveText("Added 2 bookmarks to the bundle, 3 items");
  await page.keyboard.press("Escape");
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 3 items");
  await capsule(page).click();
  await expect(rows(page)).toHaveCount(3);
});

test("the sidebar has no right-click menus; a reload restores the saved draft and Clear removes it", async ({ page }) => {
  await sidebar(page).locator("[data-collection-row]").first().click({ button: "right" });
  await expect(page.locator("[role=menu]")).toHaveCount(0);
  // The feeds are in the Feeds mode (2.24.0).
  await page.getByRole("tab", { name: "Feeds" }).click();
  for (const row of [
    sidebar(page).getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /^All/ }),
    sidebar(page).locator("[data-feed-row]").first(),
  ]) {
    await row.click({ button: "right" });
    await expect(page.locator("[role=menu]")).toHaveCount(0);
  }
  await page.getByRole("tab", { name: "Bookmarks" }).click();
  await select(page, ["Typography is a voice"]);
  await addSelection(page);
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 1 item");
  // Wait deterministically for the debounced draft save, then reload and verify restoration.
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("koonapin.demo.bundleDrafts") ?? "[]").length))
    .toBe(1);
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 1 item");
  await capsule(page).click();
  await expect(rows(page)).toHaveCount(1);
  // Clearing removes the draft so the next reload starts empty.
  await panel(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(panel(page).locator("[data-bundle-empty]")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("koonapin.demo.bundleDrafts") ?? "[]").length))
    .toBe(0);
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(capsule(page)).toHaveAccessibleName("Bundle");
  await expect(page.locator("[data-bundle-count]")).toHaveCount(0);
});

test("a bookmark trashed while the panel is open leaves the bundle, and Save never writes it", async ({ page }) => {
  await mockSave(page);
  await select(page, ["Ten principles for good design", "Notes on attention"]);
  await addSelection(page);
  await page.keyboard.press("Escape");
  await openFromMenu(page);
  await expect(rows(page)).toHaveCount(2);
  await card(page, "Ten principles for good design").locator("h2").first().click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("Delete");
  await expect(card(page, "Ten principles for good design")).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
  await expect(panel(page).locator("[data-bundle-meta]")).toHaveText("1 item · CC-BY-4.0, attribution required · 1 item left the bundle");
  await panel(page).getByRole("button", { name: "Save .kpin…" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Saved");
  const [call] = await saveCalls(page);
  expect(JSON.parse(call.text).items.map((i: { title: string }) => i.title)).toEqual(["Notes on attention"]);
});

test("Collection menu “Share as list…”, bulk notes, 1.1 author details, Copy .kpin JSON, and Create link (addme.dev)", async ({ page, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // Give the first Design bookmark a personal note, reload so the collection reads fresh, then mock publish.
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const { items } = await api.getBookmarks({ collectionId: 1 });
    await api.updateBookmark(items[0].id, { description: "First description.", notes: "Personal curator note." });
  });
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await page.evaluate(async () => {
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const published: { visibility: string; text: string }[] = [];
    const deleted: { id: string; deleteToken: string }[] = [];
    (window as unknown as { publishCalls: typeof published; deleteCalls: typeof deleted }).publishCalls = published;
    (window as unknown as { publishCalls: typeof published; deleteCalls: typeof deleted }).deleteCalls = deleted;
    bundleApi.publish = async (text, visibility = "unlisted") => {
      published.push({ text, visibility });
      return { id: "design-1", url: "https://addme.dev/p/design-1", kpin_url: "https://addme.dev/p/design-1.kpin", visibility, delete_token: "tok" };
    };
    bundleApi.deletePublished = async (id, deleteToken) => {
      deleted.push({ id, deleteToken });
    };
  });

  const designRow = sidebar(page).locator("[data-collection-row]").first();
  await designRow.hover();
  await designRow.locator("[data-collection-menu]").click();
  await page.getByRole("menuitem", { name: /^Share as list…/ }).click();
  await expect(panel(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);

  // Include all notes checks all noted items and keeps description + note separate.
  const allNotes = panel(page).locator("[data-bundle-all-notes]");
  await expect(allNotes).toBeVisible();
  await allNotes.check();
  await rows(page).first().click();
  await expect(panel(page).locator("[data-bundle-note]")).toHaveText("Personal curator note.");

  // Expanded .kpin 1.1 details feed into copied JSON.
  await panel(page).getByRole("button", { name: "Add description and author" }).click();
  await panel(page).getByRole("textbox", { name: "Author", exact: true }).fill("Alexey Volkov");
  await panel(page).getByRole("textbox", { name: "Author URL" }).fill("https://volkov.example/");
  await panel(page).getByRole("textbox", { name: "List website" }).fill("https://lists.example/design");
  await panel(page).getByRole("textbox", { name: "Author bio" }).fill("Interface designer.");

  await panel(page).getByRole("button", { name: "Share" }).click();
  // Terms & privacy is a keyboard-reachable menuitem inside Share.
  const termsItem = page.getByRole("menuitem", { name: "Terms & privacy (addme.dev)" });
  await expect(termsItem).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(termsItem).toBeFocused();
  await page.getByRole("menuitem", { name: "Copy .kpin JSON" }).click();
  await expect(panel(page).getByRole("status")).toHaveText("Copied .kpin JSON");
  if (browserName === "chromium") {
    const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    expect(copied).toMatchObject({
      version: "1.1",
      license: "CC-BY-4.0",
      homepage: "https://lists.example/design",
      author: { name: "Alexey Volkov", url: "https://volkov.example/", bio: "Interface designer." },
    });
    expect(copied.sections[0].items[0]).toMatchObject({ description: "First description.", note: "Personal curator note." });
  }

  // Switching license updates the meta line, omits `license` when set to None, and persists on reopen.
  const licenseSelect = panel(page).getByRole("combobox", { name: "License" });
  await licenseSelect.selectOption("CC0-1.0");
  await expect(panel(page).locator("[data-bundle-meta]")).toHaveText("2 items · CC0, anyone may reuse it");
  await licenseSelect.selectOption("");
  await expect(panel(page).locator("[data-bundle-meta]")).toHaveText("2 items · All rights reserved");
  await panel(page).getByRole("button", { name: "Close the bundle" }).click();
  await capsule(page).click();
  await expect(panel(page).locator("[data-bundle-meta]")).toHaveText("2 items · All rights reserved");
  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Copy .kpin JSON" }).click();
  if (browserName === "chromium") {
    const copiedNone = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    expect(copiedNone.license).toBeUndefined();
  }

  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Create link (addme.dev)" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Link created and copied: https://addme.dev/p/design-1");
  await expect(panel(page).getByRole("button", { name: "Open link" })).toBeVisible();
  await panel(page).getByRole("button", { name: "Delete link" }).click();
  await expect(panel(page).getByRole("status")).toHaveText("Link deleted");
  const calls = await page.evaluate(() => ({
    publish: (window as unknown as { publishCalls: { visibility: string }[] }).publishCalls,
    del: (window as unknown as { deleteCalls: { id: string; deleteToken: string }[] }).deleteCalls,
  }));
  expect(calls.publish.map((c) => c.visibility)).toEqual(["unlisted"]);
  expect(calls.del).toEqual([{ id: "design-1", deleteToken: "tok" }]);
});

test("Right-click context menu adds single or multi-selected bookmarks in Grid & List views, and is absent in Trash", async ({ page }) => {
  // Single bookmark right-click in Grid view.
  await card(page, "The architecture of silence").click({ button: "right" });
  const singleItem = page.getByRole("menuitem", { name: "Add to bundle", exact: true });
  await expect(singleItem).toBeVisible();
  await singleItem.click();
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 1 item");

  // Multi-select two other bookmarks, right-click one of them: explicit plural label adds both.
  await select(page, ["Typography is a voice", "Notes on attention"]);
  await card(page, "Typography is a voice").click({ button: "right" });
  const multiItem = page.getByRole("menuitem", { name: "Add 2 selected to bundle", exact: true });
  await expect(multiItem).toBeVisible();
  await multiItem.click();
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 3 items");

  // Right-click an unselected card while multi-selection is active: adds only that single card.
  await card(page, "Ten principles for good design").click({ button: "right" });
  const unselectedItem = page.getByRole("menuitem", { name: "Add to bundle", exact: true });
  await expect(unselectedItem).toBeVisible();
  await unselectedItem.click();
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 4 items");

  // Switch to List view (BookmarkRow) and verify right-click Add to bundle works there too.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const listRow = card(page, "Interfaces that stay out of the way");
  await listRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to bundle", exact: true }).click();
  await expect(capsule(page)).toHaveAccessibleName("Bundle, 5 items");

  // Trash a bookmark, navigate to Trash, and verify Add to bundle is not offered there.
  await listRow.click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("Delete");
  await sidebar(page).getByRole("button", { name: /^Trash/ }).click();
  const trashedRow = page.locator("article[data-bookmark-id]").first();
  await expect(trashedRow).toBeVisible();
  await trashedRow.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Restore" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /bundle/i })).toHaveCount(0);
});

test("Phase 2 curation: inline curator comment, custom/hidden description, reordering, section rename, author links, and BookmarkEditor description", async ({
  page,
}) => {
  await mockSave(page);
  // 1. Edit bookmark Description permanently in BookmarkEditor.
  await card(page, "Typography is a voice").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const descBox = page.getByRole("textbox", { name: "Description" });
  await expect(descBox).toBeVisible();
  await descBox.fill("Permanent curated summary.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(descBox).toHaveCount(0);
  // Re-open Edit to confirm the description persisted on the bookmark.
  await card(page, "Typography is a voice").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  await expect(page.getByRole("textbox", { name: "Description" })).toHaveValue("Permanent curated summary.");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Description" })).toHaveCount(0);

  // 2. Add Design collection to bundle, curate row inline, reorder links, rename section, add author link.
  const designRow = sidebar(page).locator("[data-collection-row]").first();
  await designRow.hover();
  await designRow.locator("[data-collection-menu]").click();
  await page.getByRole("menuitem", { name: /^Share as list…/ }).click();
  await expect(panel(page)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);

  // Open first row, record initial titles, write curator comment, hide scraped description, and move it down.
  const firstBefore = (await rows(page).nth(0).locator("span.truncate").textContent())?.trim() ?? "";
  const secondBefore = (await rows(page).nth(1).locator("span.truncate").textContent())?.trim() ?? "";
  expect(firstBefore).not.toBe(secondBefore);

  await rows(page).first().click();
  await panel(page).locator("[data-bundle-curator-note]").fill("Essential reading for UI craft.");
  await panel(page).getByRole("button", { name: "Hide description" }).click();
  await expect(panel(page).locator("[data-bundle-item-desc]")).toHaveValue("");
  await expect(panel(page).getByRole("button", { name: "Reset" })).toBeVisible();
  await panel(page).getByRole("button", { name: "Move down" }).first().click();

  // Edit section metadata (icon, custom name, description).
  const sec = panel(page).locator("[data-bundle-section]").first();
  await sec.getByRole("button", { name: "Edit section" }).click();
  await sec.getByRole("textbox", { name: "Section icon" }).fill("🎨");
  await sec.getByRole("textbox", { name: "Section name" }).fill("Typography & Design");
  await sec.getByRole("textbox", { name: "Section description (optional)" }).fill("Curated essays.");

  // Add list icon + author link in details.
  await panel(page).getByRole("button", { name: "Add description and author" }).click();
  await panel(page).getByRole("textbox", { name: "Icon", exact: true }).fill("✨");
  await panel(page).getByRole("button", { name: "+ Add link" }).click();
  await panel(page).getByRole("textbox", { name: "Label" }).fill("GitHub");
  await panel(page).getByRole("textbox", { name: "Author link URL" }).fill("https://github.com/koona");

  await panel(page).getByRole("button", { name: "Save .kpin…" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Saved");
  const [call] = await saveCalls(page);
  const file = JSON.parse(call.text);
  expect(file.version).toBe("1.1");
  expect(file.icon).toBe("✨");
  expect(file.author.links).toEqual([{ label: "GitHub", url: "https://github.com/koona" }]);
  expect(file.sections[0]).toMatchObject({ name: "Typography & Design", icon: "🎨", description: "Curated essays." });
  // Moved item is now index 1 (order actually swapped) with curator note and hidden description.
  expect(file.sections[0].items[0].title).toBe(secondBefore);
  expect(file.sections[0].items[1].title).toBe(firstBefore);
  expect(file.sections[0].items[1]).toMatchObject({ note: "Essential reading for UI craft." });
  expect(file.sections[0].items[1].description).toBeUndefined();
});

test("Desktop inline addme.dev OTP flow on publish_auth_required, Escape dismissal, and sign out", async ({ page }) => {
  await page.evaluate(async () => {
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const { CommandError } = await import("/src/services/errors.ts");
    let authed = false;
    bundleApi.getAuthStatus = async () =>
      authed
        ? { signed_in: true, email: "curator@example.com", source: "addme", is_supporter: false }
        : { signed_in: false, email: null, source: "none", is_supporter: false };
    bundleApi.publish = async (_text, visibility = "unlisted") => {
      if (visibility === "community" && !authed) {
        throw new CommandError("invalid_request", "Sign in required", "publish_auth_required");
      }
      return {
        id: "comm-1",
        url: "https://addme.dev/p/comm-1",
        kpin_url: "https://addme.dev/p/comm-1.kpin",
        visibility,
        delete_token: "tok",
      };
    };
    bundleApi.sendAuthCode = async () => {};
    bundleApi.verifyAuthCode = async (email) => {
      authed = true;
      return { signed_in: true, email, source: "addme", is_supporter: false };
    };
    bundleApi.signOutAuth = async () => {
      authed = false;
    };
  });

  await card(page, "Typography is a voice").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to bundle", exact: true }).click();
  await capsule(page).click();
  await expect(panel(page)).toBeVisible();

  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Publish to community" }).click();
  const otpBox = panel(page).locator("[data-bundle-addme-auth]");
  await expect(otpBox).toBeVisible();

  // Escape inside OTP box dismisses only the OTP box and keeps focus inside the panel (2nd Escape closes panel).
  const emailInputInitial = otpBox.getByRole("textbox", { name: "Email address" });
  await expect(emailInputInitial).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(otpBox).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Share" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await capsule(page).click();
  await expect(panel(page)).toBeVisible();

  // Re-trigger and complete email -> code -> auto-publish -> signed-in bar -> sign out.
  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Publish to community" }).click();
  await expect(otpBox).toBeVisible();
  const emailInput = otpBox.getByRole("textbox", { name: "Email address" });
  await expect(emailInput).toBeFocused();
  await emailInput.fill("curator@example.com");
  await emailInput.press("Enter");

  const codeInput = otpBox.getByRole("textbox", { name: "6-digit code" });
  await expect(codeInput).toBeVisible();
  await expect(codeInput).toBeFocused();
  await codeInput.fill("123456");
  await codeInput.press("Enter");

  await expect(otpBox).toHaveCount(0);
  await expect(panel(page).getByRole("status")).toContainText("https://addme.dev/p/comm-1");
  await expect(panel(page)).toContainText("curator@example.com");
  await panel(page).getByRole("button", { name: "Sign out" }).click();
  await expect(panel(page)).not.toContainText("curator@example.com");
});

test("Phase 3: multi-drafts (+ New list, switch, reload, delete) and My lists published reopen, PUT update, and delete", async ({ page }) => {
  await page.evaluate(async () => {
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const updateCalls: { id: string; visibility: string; title: string }[] = [];
    const deleteCalls: { id: string; deleteToken: string }[] = [];
    (window as unknown as { p3Updates: typeof updateCalls; p3Deletes: typeof deleteCalls }).p3Updates = updateCalls;
    (window as unknown as { p3Updates: typeof updateCalls; p3Deletes: typeof deleteCalls }).p3Deletes = deleteCalls;
    bundleApi.publish = async (_text, visibility = "unlisted") => ({
      id: "phase3-comm",
      url: "https://addme.dev/p/phase3-comm",
      kpin_url: "https://addme.dev/p/phase3-comm.kpin",
      visibility,
      tier: visibility === "author" ? "author" : "community",
      delete_token: "tok-p3",
    });
    bundleApi.update = async (id, text, visibility) => {
      const parsed = JSON.parse(text) as { title?: string };
      updateCalls.push({ id, visibility, title: parsed.title ?? "" });
      return {
        id,
        url: `https://addme.dev/p/${id}`,
        kpin_url: `https://addme.dev/p/${id}.kpin`,
        visibility,
        tier: visibility === "author" ? "author" : "community",
        delete_token: "",
      };
    };
    const origDelete = bundleApi.deletePublished.bind(bundleApi);
    bundleApi.deletePublished = async (id, deleteToken) => {
      deleteCalls.push({ id, deleteToken });
      await origDelete(id, deleteToken);
    };
  });

  // 1. Draft One: add a bookmark and name it.
  await card(page, "Typography is a voice").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to bundle", exact: true }).click();
  await capsule(page).click();
  await expect(panel(page)).toBeVisible();
  await panel(page).getByRole("textbox", { name: "Title" }).fill("Draft One");

  // 2. Switch to My lists tab, create + New list (Draft Two), add a different bookmark.
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await expect(panel(page).locator("[data-bundle-my-lists]")).toBeVisible();
  await expect(panel(page).locator("[data-bundle-draft-id]")).toHaveCount(1);
  await panel(page).locator("[data-bundle-new-draft]").click();
  await expect(panel(page).locator("[data-bundle-empty]")).toBeVisible();
  await card(page, "The architecture of silence").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to bundle", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "Title" }).fill("Draft Two");

  // 3. Switch back to My lists: both drafts appear; open Draft One and delete Draft Two.
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await expect(panel(page).locator("[data-bundle-draft-id]")).toHaveCount(2);
  await panel(page).locator("[data-bundle-draft-id]").filter({ hasText: "Draft One" }).locator("button").first().click();
  await expect(panel(page).getByRole("textbox", { name: "Title" })).toHaveValue("Draft One");
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await panel(page).locator("[data-bundle-draft-id]").filter({ hasText: "Draft Two" }).getByRole("button", { name: "Delete draft" }).click();
  await expect(panel(page).locator("[data-bundle-draft-id]")).toHaveCount(1);

  // 4. Publish Draft One to community -> appears in Published -> Edit -> Update link -> New copy -> Delete from addme.dev.
  await panel(page).locator("[data-bundle-tab='editor']").click();
  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Publish to community" }).click();
  await expect(panel(page).getByRole("status")).toContainText("https://addme.dev/p/phase3-comm");

  await panel(page).locator("[data-bundle-tab='lists']").click();
  const pubCard = panel(page).locator("[data-bundle-published-id='phase3-comm']");
  await expect(pubCard).toBeVisible();
  await expect(pubCard).toContainText("Community");
  await pubCard.getByRole("button", { name: "Edit" }).click();

  await expect(panel(page).locator("[data-bundle-editing]")).toBeVisible();
  await panel(page).getByRole("textbox", { name: "Title" }).fill("Draft One v2");
  await panel(page).getByRole("button", { name: "Update link" }).click();
  await expect(panel(page).getByRole("status")).toContainText("Link updated: https://addme.dev/p/phase3-comm");

  // Detach via New copy -> returns to Save .kpin… primary button.
  await panel(page).locator("[data-bundle-editing]").getByRole("button", { name: "New copy" }).click();
  await expect(panel(page).locator("[data-bundle-editing]")).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Save .kpin…" })).toBeVisible();

  // Delete from addme.dev in My lists.
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await expect(pubCard).toContainText("Draft One v2");
  await pubCard.getByRole("button", { name: "Delete from addme.dev" }).click();
  await expect(pubCard).toHaveCount(0);

  const calls = await page.evaluate(() => ({
    updates: (window as unknown as { p3Updates: { id: string; visibility: string; title: string }[] }).p3Updates,
    deletes: (window as unknown as { p3Deletes: { id: string; deleteToken: string }[] }).p3Deletes,
  }));
  expect(calls.updates).toEqual([{ id: "phase3-comm", visibility: "community", title: "Draft One v2" }]);
  expect(calls.deletes).toEqual([{ id: "phase3-comm", deleteToken: "tok-p3" }]);
});

test("Phase 3 edge cases: Update link OTP resume uses latest edited title (no stale closure) and Unlisted banner clears after publishing new link", async ({
  page,
}) => {
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const { CommandError } = await import("/src/services/errors.ts");
    const items = (await api.getBookmarks({}, { limit: 10 })).items;
    const mkModel = (title: string) =>
      JSON.stringify({
        v: 1,
        title,
        titleEdited: true,
        description: "",
        icon: "",
        author: "",
        authorUrl: "",
        authorBio: "",
        authorLinks: [],
        homepage: "",
        license: "CC-BY-4.0",
        sections: [{ origin: { kind: "links" }, name: "Links", items: [{ kind: "bookmark", id: items[0].id, useNote: false }] }],
      });
    await bundleApi.savePublished({
      id: "comm-otp",
      url: "https://addme.dev/p/comm-otp",
      kpin_url: "https://addme.dev/p/comm-otp.kpin",
      visibility: "community",
      tier: "community",
      title: "Before OTP",
      delete_token: null,
      model_json: mkModel("Before OTP"),
      published_at: "2026-12-12T10:00:00.000Z",
      updated_at: "2026-12-12T10:00:00.000Z",
    });
    await bundleApi.savePublished({
      id: "unlisted-old",
      url: "https://addme.dev/p/unlisted-old",
      kpin_url: "https://addme.dev/p/unlisted-old.kpin",
      visibility: "unlisted",
      tier: "community",
      title: "Unlisted Snapshot",
      delete_token: "tok-u",
      model_json: mkModel("Unlisted Snapshot"),
      published_at: "2026-12-12T09:00:00.000Z",
      updated_at: "2026-12-12T09:00:00.000Z",
    });
    let authed = false;
    const updatedTitles: string[] = [];
    (window as unknown as { otpUpdatedTitles: string[] }).otpUpdatedTitles = updatedTitles;
    bundleApi.sendAuthCode = async () => {};
    bundleApi.verifyAuthCode = async (email) => {
      authed = true;
      return { signed_in: true, email, source: "addme", is_supporter: false };
    };
    bundleApi.update = async (id, text, visibility) => {
      if (!authed) throw new CommandError("invalid_request", "Sign in required", "publish_auth_required");
      updatedTitles.push((JSON.parse(text) as { title: string }).title);
      return { id, url: `https://addme.dev/p/${id}`, kpin_url: `https://addme.dev/p/${id}.kpin`, visibility, tier: "community", delete_token: "" };
    };
  });

  await capsule(page).click();
  await expect(panel(page)).toBeVisible();
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await panel(page).locator("[data-bundle-published-id='comm-otp']").getByRole("button", { name: "Edit" }).click();
  await expect(panel(page).locator("[data-bundle-editing]")).toBeVisible();

  // Trigger Update link -> OTP prompt appears; edit title WHILE OTP is open -> verify latest title is sent!
  await panel(page).getByRole("button", { name: "Update link" }).click();
  const otpBox = panel(page).locator("[data-bundle-addme-auth]");
  await expect(otpBox).toBeVisible();
  await panel(page).getByRole("textbox", { name: "Title" }).fill("Edited During OTP");
  await otpBox.getByRole("textbox", { name: "Email address" }).fill("owner@example.com");
  await otpBox.getByRole("textbox", { name: "Email address" }).press("Enter");
  await otpBox.getByRole("textbox", { name: "6-digit code" }).fill("123456");
  await otpBox.getByRole("textbox", { name: "6-digit code" }).press("Enter");
  await expect(panel(page).getByRole("status")).toContainText("Link updated: https://addme.dev/p/comm-otp");
  expect(await page.evaluate(() => (window as unknown as { otpUpdatedTitles: string[] }).otpUpdatedTitles)).toEqual(["Edited During OTP"]);

  // Reopen Unlisted published list -> shows hint banner -> publishing a new link clears the stale banner.
  await panel(page).locator("[data-bundle-tab='lists']").click();
  await panel(page).locator("[data-bundle-published-id='unlisted-old']").getByRole("button", { name: "Edit" }).click();
  await expect(panel(page).locator("[data-bundle-editing]")).toContainText("Unlisted links can't be updated in place");
  await panel(page).getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Create link (addme.dev)" }).click();
  await expect(panel(page).locator("[data-bundle-editing]")).toHaveCount(0);
});
