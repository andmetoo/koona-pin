import { expect, test } from "@playwright/test";
import { openApp } from "../fixtures/app";

test("integrated window controls align on the 52 px header row and sidebar draws a 1 px divider", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const controls = page.locator("[data-window-controls][data-window-integrated]");
  await expect(controls).toBeVisible();
  const controlsBox = (await controls.boundingBox())!;
  expect(Math.round(controlsBox.height)).toBe(52);
  expect(Math.round(controlsBox.y)).toBe(0);

  const readButton = page.locator("button[data-read-mode]");
  const readBox = (await readButton.boundingBox())!;
  expect(readBox.x + readBox.width).toBeLessThanOrEqual(controlsBox.x);
  expect(Math.abs(readBox.y + readBox.height / 2 - (controlsBox.y + controlsBox.height / 2))).toBeLessThanOrEqual(2);

  const sidebar = page.locator("aside[data-sidebar]");
  await expect(sidebar).toHaveCSS("border-right-width", "1px");
  expect(Math.round((await sidebar.boundingBox())!.width)).toBe(240);

  await expect(page.locator("main h1")).toHaveAttribute("data-tauri-drag-region", "true");
  await expect(page.locator("main h1 > span").first()).toHaveAttribute("data-tauri-drag-region", "true");
  await expect(page.locator('aside[data-sidebar] button[aria-label="koona pin"]')).toHaveAttribute("data-window-drag-click", "true");
});

test("sidebar resize persists, syncs ReadingMode queue width, and double-click resets to 240 px", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const sidebar = page.locator("aside[data-sidebar]");
  const resizer = page.locator("[data-sidebar-resizer]");
  await expect(resizer).toBeVisible();

  const box = (await resizer.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 60, startY, { steps: 6 });
  await page.mouse.up();

  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(300);
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(300);

  // Reading mode queue inherits --sidebar-w and keeps collapse icon locked at Sidebar's exact (x, y).
  const libCollapseBox = (await page.locator('[data-sidebar-toggle="collapse"]').boundingBox())!;
  await page.locator("button[data-read-mode]").click();
  const queue = page.locator("[data-reading-queue]");
  await expect(queue).toBeVisible();
  expect(Math.round((await queue.boundingBox())!.width)).toBe(300);
  const modeCollapseBox = (await page.locator('[data-reading-queue-toggle="collapse"]').boundingBox())!;
  expect(Math.abs(modeCollapseBox.x - libCollapseBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(modeCollapseBox.y - libCollapseBox.y)).toBeLessThanOrEqual(2);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-reading-mode]")).toHaveCount(0);

  // Double-click resets to default 240 px.
  const resized = (await resizer.boundingBox())!;
  await page.mouse.dblclick(resized.x + resized.width / 2, resized.y + resized.height / 2);
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(240);

  // Dragging to minimum width (228 px) never truncates the "koona pin" brand label or overlaps the bell.
  const atDefault = (await resizer.boundingBox())!;
  const minStartX = atDefault.x + atDefault.width / 2;
  const minStartY = atDefault.y + atDefault.height / 2;
  await page.mouse.move(minStartX, minStartY);
  await page.mouse.down();
  await page.mouse.move(minStartX - 60, minStartY, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(228);

  const brand = page.locator('aside[data-sidebar] button[aria-label="koona pin"] span').first();
  const overflows = await brand.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(overflows).toBe(false);
  const brandBox = (await brand.boundingBox())!;
  const bellBox = (await page.locator("[data-notification-bell]").boundingBox())!;
  expect(brandBox.x + brandBox.width).toBeLessThan(bellBox.x);
});

test("sidebar collapse and expand work via header buttons and Ctrl+\\ and persist across reload", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const sidebar = page.locator("aside[data-sidebar]");
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(0);
  const expand = page.locator('[data-sidebar-toggle="expand"]');
  await expect(expand).toBeVisible();

  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(expand).toBeVisible();

  await expand.click();
  await expect(sidebar).not.toHaveAttribute("data-collapsed");
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(240);

  // Keyboard toggle Ctrl+\
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(sidebar).not.toHaveAttribute("data-collapsed");
});

test("toolbar shows a subtle hairline only after scrolling and window blur dims chrome gently", async ({ page }) => {
  await openApp(page, { viewport: { width: 1000, height: 420 } });
  const head = page.locator("[data-drop-head]").first();
  const scroller = page.locator('[data-scroll="main"]');
  await expect(head).not.toHaveAttribute("data-scrolled");
  await scroller.evaluate((el) => el.scrollTo({ top: 180 }));
  await expect(head).toHaveAttribute("data-scrolled", "true");
  await scroller.evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(head).not.toHaveAttribute("data-scrolled");

  const sidebar = page.locator("aside[data-sidebar]");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(page.locator("html")).toHaveAttribute("data-window-inactive", "");
  await expect(sidebar).toHaveCSS("opacity", "0.78");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("html")).not.toHaveAttribute("data-window-inactive");
  await expect(sidebar).toHaveCSS("opacity", "1");
});

test("toolbar omits duplicate section count when expanded sidebar shows it, and shows it when collapsed or searching", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const heading = page.locator("main h1");
  await expect(heading).toHaveText("Bookmarks");
  await expect(page.getByRole("button", { name: "All 6", exact: true })).toBeVisible();

  // Filtered views keep showing "N of M".
  const search = page.getByRole("textbox", { name: "Search the library" });
  await search.fill("Design");
  await expect(heading).toContainText("of 6");
  await search.fill("");
  await expect(heading).toHaveText("Bookmarks");

  // Collapsing the sidebar brings back the section count in the header.
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect(heading).toHaveText(/Bookmarks\s*6/);

  await page.locator('[data-sidebar-toggle="expand"]').click();
  await expect(heading).toHaveText("Bookmarks");
});

test("collapsed sidebar hides ReadingMode queue seamlessly and can be expanded inside ReadingMode", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const sidebar = page.locator("aside[data-sidebar]");
  const libraryExpand = page.locator('[data-sidebar-toggle="expand"]');

  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(0);
  const libExpandBox = (await libraryExpand.boundingBox())!;

  await page.locator("button[data-read-mode]").click();
  const mode = page.locator("[data-reading-mode]");
  const queueShell = mode.locator("[data-reading-queue-shell]");
  const expandInMode = mode.locator('[data-reading-queue-toggle="expand"]');

  await expect(queueShell).toHaveAttribute("data-collapsed", "true");
  await expect.poll(async () => Math.round((await queueShell.boundingBox())!.width)).toBe(0);
  await expect(expandInMode).toBeVisible();

  const modeExpandBox = (await expandInMode.boundingBox())!;
  expect(Math.abs(modeExpandBox.x - libExpandBox.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(modeExpandBox.y - libExpandBox.y)).toBeLessThanOrEqual(2);

  // Expanding inside ReadingMode opens the queue smoothly and switches toggle to collapse.
  await expandInMode.click();
  await expect(queueShell).not.toHaveAttribute("data-collapsed");
  await expect.poll(async () => Math.round((await queueShell.boundingBox())!.width)).toBe(240);
  await expect(mode.locator('[data-reading-queue-toggle="collapse"]')).toBeVisible();

  // Ctrl+\ toggles it back collapsed without leaving ReadingMode.
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(queueShell).toHaveAttribute("data-collapsed", "true");
  await expect.poll(async () => Math.round((await queueShell.boundingBox())!.width)).toBe(0);
  await expect(mode.locator(".toolbar-glass [data-tauri-drag-region]").first()).toBeVisible();

  // Single Escape closes ReadingMode when no queue is visible, keeping sidebar collapsed underneath.
  await page.keyboard.press("Escape");
  await expect(mode).toHaveCount(0);
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
});

test("interactive desktop controls show pointer cursor while drag regions, resizer, and disabled items keep desktop cursors", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const sidebar = page.locator("aside[data-sidebar]");

  await expect(sidebar.locator('button[aria-label="koona pin"]')).toHaveCSS("cursor", "pointer");
  await expect(sidebar.locator("button[data-new-link]")).toHaveCSS("cursor", "pointer");
  await expect(sidebar.getByRole("button", { name: /^All/ })).toHaveCSS("cursor", "pointer");
  await expect(sidebar.getByRole("tab", { name: /^Feeds/ })).toHaveCSS("cursor", "pointer");
  await expect(sidebar.locator('[data-sidebar-toggle="collapse"]')).toHaveCSS("cursor", "pointer");
  await expect(sidebar.getByRole("treeitem", { name: /^Design/ })).toHaveCSS("cursor", "pointer");

  await expect(page.locator("button[data-read-mode]")).toHaveCSS("cursor", "pointer");
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(more).toHaveCSS("cursor", "pointer");
  await expect(page.locator('[role="group"] button').first()).toHaveCSS("cursor", "pointer");
  await expect(page.locator("[data-window-controls] button").first()).toHaveCSS("cursor", "pointer");

  await expect(page.locator("main h1[data-tauri-drag-region]")).toHaveCSS("cursor", "default");
  await expect(page.locator(".sidebar-resizer")).toHaveCSS("cursor", "col-resize");
  await expect(page.locator("article[data-bookmark-id]").first()).toHaveCSS("cursor", /^(auto|default)$/);

  await more.click();
  const importMenuItem = page.getByRole("menuitem", { name: "Import a file…" });
  await expect(importMenuItem).toHaveCSS("cursor", "pointer");
  await importMenuItem.click();

  const dialog = page.locator("dialog[open]");
  await expect(dialog.locator("[data-import-file]")).toHaveCSS("cursor", "pointer");
  await expect(dialog.locator("button:disabled").filter({ visible: true }).first()).toHaveCSS("cursor", "default");
  await page.keyboard.press("Escape");

  await sidebar.getByRole("tab", { name: /^Feeds/ }).click();
  await expect(page.locator("[data-feed-item]").first()).toHaveCSS("cursor", "pointer");
  await expect(page.getByRole("button", { name: "Unread", exact: true })).toHaveCSS("cursor", "pointer");
});

test("More toggles closed, sidebar collapse moves focus to expand toggle, and ReadingMode toasts stay undocked over selection", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });

  // Clicking More a second time closes its menu instead of immediately reopening it.
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await more.click();
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Collapsing the sidebar moves focus onto the expand control instead of document.body.
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect(page.locator('[data-sidebar-toggle="expand"]')).toBeFocused();
  await page.locator('[data-sidebar-toggle="expand"]').click();

  // Selecting an item and entering ReadingMode shows action notices undocked above ReadingMode.
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    api.fetchReaderPage = async (url: string) => ({ kind: "status", url, status: 403 });
  });
  await page.locator("article[data-bookmark-id] h2").first().click();
  await expect(page.getByRole("toolbar", { name: "Selected bookmarks" })).toBeVisible();

  await page.locator("button[data-read-mode]").click();
  const mode = page.locator("[data-reading-mode]");
  await expect(mode).toBeVisible();
  await mode.getByRole("button", { name: "Mark as read" }).click();

  const toast = page.locator("[data-toast]");
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("Marked as read");
  await expect(toast).not.toHaveAttribute("data-docked", "true");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(toast).toHaveCount(0);
});

test("Linux CSD modes (right-integrated, left fallback, tiled WM) align and expose clean window controls", async ({ page }) => {
  await openApp(page, {
    viewport: { width: 1200, height: 800 },
    settings: {
      "demo.desktop": JSON.stringify({
        native_frame: false,
        linux: true,
        left: [],
        right: ["minimize", "maximize", "close"],
        tray: true,
        appimage: false,
      }),
    },
  });
  const integrated = page.locator("[data-window-controls][data-window-integrated]");
  await expect(integrated).toBeVisible();
  await expect(integrated).toHaveAttribute("data-buttons", "linux");
  const controlsBox = (await integrated.boundingBox())!;
  const readBox = (await page.locator("button[data-read-mode]").boundingBox())!;
  expect(readBox.x + readBox.width).toBeLessThanOrEqual(controlsBox.x);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--win-controls-end").trim())).toBe("120px");

  await page.evaluate(() => {
    localStorage.setItem(
      "koonapin.demo.desktop",
      JSON.stringify({ native_frame: false, linux: true, left: ["close"], right: [], tray: true, appimage: false }),
    );
  });
  await page.reload();
  const leftControls = page.locator("[data-window-controls]");
  await expect(leftControls).toBeVisible();
  await expect(leftControls).not.toHaveAttribute("data-window-integrated");

  await page.evaluate(() => {
    localStorage.setItem(
      "koonapin.demo.desktop",
      JSON.stringify({ native_frame: false, linux: true, left: [], right: [], tray: true, appimage: false }),
    );
  });
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(page.locator("[data-window-controls]")).toHaveCount(0);
});

test("docked editor, Triage, Feeds expanded article, ReadingMode resize Escape, and Trash ReadingSheet behave cleanly", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const controls = page.locator("[data-window-controls][data-window-integrated]");
  await expect(controls).toBeVisible();
  const controlsBoxWide = (await controls.boundingBox())!;

  // Docked BookmarkEditor has zero horizontal overflow and keeps its header clear of window controls.
  const firstCard = page.locator("article[data-bookmark-id]").first();
  await firstCard.hover();
  await firstCard.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Edit…" }).click();
  const editorAside = page.locator('aside[aria-label="Edit bookmark"]');
  await expect(editorAside).toBeVisible();
  expect(await editorAside.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect
    .poll(async () => {
      const box = (await editorAside.locator("header kbd").boundingBox())!;
      return Math.round(box.x + box.width);
    })
    .toBeLessThanOrEqual(controlsBoxWide.x);
  await page.keyboard.press("Escape");
  await expect(editorAside).toHaveCount(0);

  // Triage at 800x550 keeps Finish Esc clear of integrated window controls.
  await page.setViewportSize({ width: 800, height: 550 });
  const sidebar = page.locator("aside[data-sidebar]");
  await sidebar.getByRole("button", { name: /^Inbox/ }).click();
  await page.locator(".inbox-pill").getByRole("button", { name: "Sort" }).click();
  const triageHeader = page.locator('section[aria-label="Sort inbox"] header[data-drop-head]');
  await expect(triageHeader).toBeVisible();
  const controlsBoxNarrow = (await controls.boundingBox())!;
  await expect
    .poll(async () => {
      const box = (await triageHeader.locator(".sort-btn").boundingBox())!;
      return Math.round(box.x + box.width);
    })
    .toBeLessThanOrEqual(controlsBoxNarrow.x);
  await triageHeader.locator(".sort-btn").click();
  await expect(page.locator('section[aria-label="Sort inbox"]')).toHaveCount(0);

  // Expanded Feeds article keeps expand-sidebar button visible & focused when sidebar collapses, marking list inert.
  await page.setViewportSize({ width: 1440, height: 900 });
  await sidebar.getByRole("tab", { name: /^Feeds/ }).click();
  await page.locator("[data-feed-item]").first().click();
  const feedArticle = page.locator("[data-feed-article]");
  await expect(feedArticle).toBeVisible();
  await feedArticle.getByRole("button", { name: "Expand" }).click();
  await expect(page.locator("[data-feed-slot]")).toHaveAttribute("inert", "");
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  const feedExpandToggle = feedArticle.locator('[data-sidebar-toggle="expand"]');
  await expect(feedExpandToggle).toBeVisible();
  await expect(feedExpandToggle).toBeFocused();
  await feedExpandToggle.click();
  await feedArticle.getByRole("button", { name: "Show the list" }).click();

  // Resizing ReadingMode from narrow to wide with collapsed sidebar still closes on Escape.
  await sidebar.getByRole("tab", { name: /^Bookmarks/ }).click();
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await page.setViewportSize({ width: 900, height: 700 });
  await page.locator("button[data-read-mode]").click();
  await expect(page.locator("[data-reading-mode]")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('[data-reading-mode] [data-reading-queue-toggle="expand"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-reading-mode]")).toHaveCount(0);
  await page.locator('[data-sidebar-toggle="expand"]').click();

  // Opening a trashed bookmark in ReadingSheet omits the Expand to Reading Mode button.
  await sidebar.getByRole("button", { name: /^All/ }).click();
  await firstCard.locator("h2").click();
  await page.keyboard.press("Delete");
  await sidebar.getByRole("button", { name: /^Trash/ }).click();
  const trashedCard = page.locator("article[data-bookmark-id]").first();
  await expect(trashedCard).toBeVisible();
  await trashedCard.dblclick();
  const readingSheet = page.locator("dialog[data-reading-sheet]");
  await expect(readingSheet).toBeVisible();
  await expect(readingSheet.locator("[data-reader-expand]")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("macOS native frame clears traffic lights cleanly on collapsed headers, expanded feed article, and pointer sidebar toggle", async ({ page }) => {
  await openApp(page, {
    viewport: { width: 1440, height: 900 },
    settings: {
      "demo.desktop": JSON.stringify({
        native_frame: true,
        linux: false,
        left: [],
        right: [],
        tray: true,
        appimage: false,
      }),
    },
  });
  await page.evaluate(() => {
    document.documentElement.dataset.macFrame = "";
  });

  // Pointer-clicking collapse moves focus to expand toggle without popping a stuck tooltip.
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  const expand = page.locator('[data-sidebar-toggle="expand"]');
  await expect(expand).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-input", "pointer");
  const expandTip = page.locator('[data-hint]:has([data-sidebar-toggle="expand"]) [data-hint-tip]');
  await expect(expandTip).toHaveCSS("opacity", "0");

  // Top toolbar row clears traffic lights (96 px), while secondary Inbox banner stays aligned at 32 px.
  await expect
    .poll(async () => Math.round(((await expand.boundingBox())?.x ?? 0)))
    .toBe(96);

  await expand.click();
  await page.locator("aside[data-sidebar]").getByRole("button", { name: /^Inbox/ }).click();
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect
    .poll(async () => Math.round(((await page.locator(".inbox-pill").boundingBox())?.x ?? 999)))
    .toBe(32);

  // In Feeds with collapsed sidebar, All feeds title row clears traffic lights while status stays at 32 px.
  await page.locator('[data-sidebar-toggle="expand"]').click();
  await page.locator("aside[data-sidebar]").getByRole("tab", { name: /^Feeds/ }).click();
  await page.locator('[data-sidebar-toggle="collapse"]').click();
  await expect
    .poll(async () => Math.round(((await page.locator('[data-feed-list] [data-sidebar-toggle="expand"]').boundingBox())?.x ?? 0)))
    .toBe(96);
  await expect
    .poll(async () => Math.round(((await page.locator("[data-feed-status]").boundingBox())?.x ?? 999)))
    .toBe(32);

  // Expanded feed article clears traffic lights vertically (margin-top 44 px) and keeps toolbar icons unindented.
  await page.locator("[data-feed-item]").first().click();
  const feedArticle = page.locator("[data-feed-article]");
  await feedArticle.getByRole("button", { name: "Expand" }).click();
  await expect(feedArticle).toHaveAttribute("data-mac-clear-lights", "true");
  await expect
    .poll(async () => Math.round(((await feedArticle.boundingBox())?.y ?? 0)))
    .toBe(44);
  await expect
    .poll(async () => Math.round(((await feedArticle.locator('[data-sidebar-toggle="expand"]').boundingBox())?.x ?? 999)))
    .toBeLessThan(60);
});

test("remembers the open Bookmarks section across reloads and mode switches, falling back safely", async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 } });
  const sidebar = page.locator("aside[data-sidebar]");
  const title = page.locator("main h1");
  const search = page.getByPlaceholder("Search…");

  // Built-in section (Reading) persists across reload.
  await sidebar.getByRole("button", { name: /^Reading/ }).click();
  await expect(title).toContainText("Reading");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("koonapin.bookmarks.last"))).toBe(
    JSON.stringify({ kind: "reading" }),
  );
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(title).toContainText("Reading");

  // Collection + transient search persists the collection while clearing search on reload.
  await sidebar.getByRole("treeitem", { name: /^Design/ }).click();
  await expect(title).toContainText("Design");
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("koonapin.bookmarks.last") ?? "null")?.kind))
    .toBe("collection");
  await search.fill("good");
  await expect(search).toHaveValue("good");

  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(title).toContainText("Design");
  await expect(search).toHaveValue("");

  // Switching to Feeds and opening "Saved from feeds" keeps Feeds active and does not overwrite bookmarks.last.
  await sidebar.getByRole("tab", { name: /^Feeds/ }).click();
  await expect(page.locator("[data-feed-item]").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("koonapin.mode"))).toBe("feeds");
  await sidebar.getByRole("button", { name: /^Saved from feeds/ }).click();
  await page.reload();
  await expect(page.locator("[data-feed-item]").first()).toBeVisible();

  // Switching back to Bookmarks restores Design; deleting Design falls back to All (Bookmarks).
  await sidebar.getByRole("tab", { name: /^Bookmarks/ }).click();
  await expect(title).toContainText("Design");
  await sidebar.locator('[data-collection-row]').filter({ hasText: "Design" }).hover();
  await sidebar.getByRole("button", { name: "Design: more" }).click({ force: true });
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page.getByRole("dialog", { name: "Delete collection?" }).getByRole("button", { name: "Delete" }).click();
  await expect(title).toContainText("Bookmarks");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("koonapin.bookmarks.last"))).toBe(
    JSON.stringify({ kind: "all" }),
  );

  // Starting in Feeds with a missing saved collection stays on Feeds (never hijacking to Bookmarks),
  // clears the stale collection on load, and switching to Bookmarks opens All.
  await openApp(page, {
    clear: true,
    cards: 0,
    viewport: { width: 1440, height: 900 },
    settings: {
      mode: "feeds",
      "bookmarks.last": JSON.stringify({ kind: "collection", id: 999999 }),
    },
  });
  await expect(page.locator("[data-feed-item]").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("koonapin.mode"))).toBe("feeds");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("koonapin.bookmarks.last"))).toBe(
    JSON.stringify({ kind: "all" }),
  );
  await sidebar.getByRole("tab", { name: /^Bookmarks/ }).click();
  await expect(title).toContainText("Bookmarks");

  // Malformed payload falls back safely to All (Bookmarks).
  await openApp(page, {
    clear: true,
    viewport: { width: 1440, height: 900 },
    settings: { "bookmarks.last": "{broken" },
  });
  await expect(title).toContainText("Bookmarks");
});
