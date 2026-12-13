import { test, expect, Page, Locator } from "@playwright/test";
import { openApp, opened, stubBrowser } from "../fixtures/app";

// NP-123 (Р-69, points 4–6): a click selects, the link lives in the title and thumbnail of a row
// and on the corner buttons of a card, Space reads the selection in a sheet over the list.

const TITLES = [
  "Ten principles for good design",
  "The architecture of silence",
  "Typography is a voice",
  "Interfaces that stay out of the way",
  "Noticing the everyday",
  "Notes on attention",
];

test.beforeEach(async ({ page }) => {
  await openApp(page, { viewport: { width: 1440, height: 900 }, settings: { openLinks: "browser", view: "grid" }, cards: 6 });
  await stubBrowser(page);
});

const urlOf = (card: Locator) => card.evaluate(async (el) => {
  const { api } = await import("/src/services/api.ts");
  return (await api.getBookmarks()).items.find((b) => b.id === Number((el as HTMLElement).dataset.bookmarkId))!.url;
});
const card = (page: Page, title: string) =>
  page.locator("article[data-bookmark-id]").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
/** A plain spot of a card or row: a card's title, a row's collection. */
const spot = (c: Locator) => c.locator("[data-collection], h2:not(:has(a))").first();
const bar = (page: Page) => page.getByRole("toolbar", { name: "Selected bookmarks" });
const sheet = (page: Page) => page.locator("dialog[data-reading-sheet]");
const announcer = (page: Page) => page.locator("[data-announcer]");
const toList = async (page: Page) => {
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.locator("[data-view=list]")).toBeVisible();
};

test("on a Mac ⌫ and ⌘⌫ trash the selection and, in the trash, delete it forever; fields, dialogs and the sheet keep ⌫ (#297)", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" }));
  await page.reload();
  const cards = page.locator("[data-bookmark-id]");
  await expect(cards).toHaveCount(6);
  await spot(card(page, TITLES[0])).click();
  const trash = bar(page).getByRole("button", { name: "Trash" });
  await expect(trash).toHaveAttribute("aria-keyshortcuts", "Backspace Meta+Backspace Delete");
  await trash.hover();
  await expect(bar(page).getByRole("tooltip").filter({ hasText: "Trash" })).toHaveText("Trash⌫");
  await page.mouse.move(5, 895);

  // A field's ⌫ is the field's.
  const search = page.getByRole("textbox", { name: "Search the library" });
  await search.focus();
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Meta+Backspace");
  await expect(search).toHaveValue("");
  await search.blur();
  await expect(cards).toHaveCount(6);
  // The sheet is a layer: ⌫ there leaves the selection alone.
  await page.keyboard.press(" ");
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(cards).toHaveCount(6);

  // ⌫ and Finder's ⌘⌫: to the trash.
  await page.keyboard.press("Backspace");
  await expect(card(page, TITLES[0])).toHaveCount(0);
  await spot(card(page, TITLES[1])).click();
  await page.keyboard.press("Meta+Backspace");
  await expect(card(page, TITLES[1])).toHaveCount(0);
  await expect(cards).toHaveCount(4);

  // In the trash, the dialog to delete for good; ⌫ in the dialog doesn't open another.
  await page.getByRole("button", { name: /^Trash/ }).click();
  await expect(cards).toHaveCount(2);
  await spot(card(page, TITLES[0])).click();
  await page.keyboard.press("Backspace");
  const dialog = page.getByRole("dialog", { name: "Delete forever?" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(page.getByRole("dialog", { name: "Delete forever?" })).toHaveCount(1);
  await dialog.getByRole("button", { name: "Delete forever" }).click();
  await expect(cards).toHaveCount(1);
});

test("a click selects and never opens; focus and selection look different and are announced (NP-123)", async ({ page }) => {
  const popups: unknown[] = [];
  page.on("popup", (popup) => popups.push(popup));
  const silence = card(page, TITLES[1]);
  const voice = card(page, TITLES[2]);

  // The title, the cover below the shutter, the empty part of the domain line: each selects.
  await spot(silence).click();
  await expect(silence).toHaveAttribute("data-selected", "true");
  await expect(bar(page).getByRole("status")).toHaveText("1 selected");
  // The selection bar is icon-only with accessible names and shortcut hints (#319).
  const buttons = bar(page).getByRole("button");
  const names = ["Read", "Move to…", "Tag", "Favorite", "Send to Reading", "Refresh previews", "Export", "Trash", "Clear selection"];
  await expect(buttons).toHaveCount(names.length);
  for (const [i, name] of names.entries()) {
    await expect(buttons.nth(i)).toHaveAccessibleName(name);
    await expect(buttons.nth(i)).toHaveText("");
  }
  await expect(buttons.nth(0)).toHaveAttribute("aria-keyshortcuts", "Space");
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  await expect(buttons.nth(7)).toHaveAttribute("aria-keyshortcuts", mac ? "Backspace Meta+Backspace Delete" : "Delete");
  await expect(buttons.nth(8)).toHaveAttribute("aria-keyshortcuts", "Escape");
  await expect(bar(page).getByRole("tooltip").filter({ hasText: "Trash" })).toHaveText(mac ? "Trash⌫" : "TrashDel");
  await expect(page.getByText(/click — add/)).toHaveCount(0);
  await voice.locator("[data-preview]").click({ position: { x: 30, y: 140 } });
  await expect(voice).toHaveAttribute("data-selected", "true");
  await expect(silence).not.toHaveAttribute("data-selected");
  expect(await opened(page)).toEqual([]);
  expect(popups).toHaveLength(0);
  // No checkbox any more.
  await expect(page.getByRole("checkbox")).toHaveCount(0);

  // Said to a screen reader: the card's description, and the live region on every click.
  await expect(voice).toHaveAccessibleName(TITLES[2]);
  await expect(voice).toHaveAccessibleDescription("Selected");
  await expect(silence).not.toHaveAccessibleDescription("Selected");
  await expect(announcer(page)).toHaveAttribute("aria-live", "polite");
  await expect(announcer(page)).toHaveText(`${TITLES[2]}: selected`);
  await spot(silence).click({ modifiers: ["ControlOrMeta"] });
  await expect(announcer(page)).toHaveText(`${TITLES[1]}: selected`);
  await spot(silence).click({ modifiers: ["ControlOrMeta"] });
  await expect(announcer(page)).toHaveText(`${TITLES[1]}: not selected`);

  // Focus from the keyboard: an ink ring around the whole card; the selection: an accent border and a glass check;
  // hover: the preview sinks into frosted glass.
  const third = card(page, TITLES[3]);
  await third.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(third).toBeFocused();
  await expect(third).toHaveCSS("outline-style", "solid");
  await expect(third).toHaveCSS("outline-color", "rgb(46, 48, 43)");
  await expect(third).toHaveCSS("outline-offset", "4px");
  const ring = voice.locator("[data-ring]");
  await expect(ring).toHaveCSS("outline-style", "none");
  // Move pointer off cards so hover does not overlap the resting selected check.
  await page.mouse.move(5, 5);
  await expect(voice.locator("[data-preview]")).toHaveCSS("transform", "none");
  await expect(voice.locator(".card-check")).toHaveCSS("opacity", "1");
  await expect(voice).toHaveCSS("outline-style", "none");
  await expect(page.locator(".card-halo")).toHaveCount(0);
  // Hovering an unselected card sinks its preview into frosted glass; only the hovered card mounts a blur halo.
  await third.locator("[data-ring]").hover();
  await expect(third.locator("[data-preview]")).toHaveCSS("transform", "matrix(0.9, 0, 0, 0.9, 0, 0)");
  await expect(third.locator(".card-halo")).toHaveCSS("opacity", "1");
  await expect(page.locator(".card-halo")).toHaveCount(1);
  await expect(third).not.toHaveAttribute("data-selected");
  await page.mouse.move(5, 5);
  await expect(third.locator("[data-preview]")).toHaveCSS("transform", "none");
  await expect(page.locator(".card-halo")).toHaveCount(0);

  // The list: selected — accent border and soft fill; focused — the ink ring.
  await toList(page);
  const row = card(page, TITLES[2]);
  await expect(row).toHaveAttribute("data-selected", "true");
  await expect(row).toHaveCSS("border-top-color", "rgb(47, 107, 79)");
  await expect(row).toHaveCSS("background-color", "rgb(226, 238, 230)");
  const other = card(page, TITLES[4]);
  await other.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(other).toBeFocused();
  await expect(other).toHaveCSS("outline-color", "rgb(46, 48, 43)");
  await expect(other).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");

  // Several selected: a press on one without moving selects it alone; the drag needs more than 4 px.
  await spot(card(page, TITLES[0])).click({ modifiers: ["ControlOrMeta"] });
  await spot(card(page, TITLES[5])).click({ modifiers: ["ControlOrMeta"] });
  await expect(bar(page).getByRole("status")).toHaveText("3 selected");
  const box = (await spot(card(page, TITLES[0])).boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 12, box.y + 6);
  await page.mouse.up();
  await expect(bar(page).getByRole("status")).toHaveText("1 selected");
  await expect(card(page, TITLES[0])).toHaveAttribute("data-selected", "true");
  expect(await opened(page)).toEqual([]);
  await expect(page.locator("[data-drag-stack]")).toHaveCount(0);
});

test("arrows move the selection between cards and rows; a focused selected card has one ring (#319)", async ({ page }) => {
  const cards = page.locator("article[data-bookmark-id]");
  const selected = page.locator("article[data-bookmark-id][data-selected]");
  const columns = await page.locator("[data-view=grid] .grid").first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  expect(columns).toBeGreaterThan(1);
  expect(columns).toBeLessThan(6);

  await spot(cards.nth(0)).click();
  // Esc after a pointer click leaves no keyboard focus ring and hides hover actions; an arrow brings the ring back.
  await page.keyboard.press("Escape");
  await expect(cards.nth(0)).not.toHaveAttribute("data-selected");
  await expect(cards.nth(0)).toBeFocused();
  await expect(cards.nth(0)).toHaveCSS("outline-style", "none");
  await page.mouse.move(5, 5);
  await expect(cards.nth(0).locator(".card-action").first()).toHaveCSS("opacity", "0");

  await page.keyboard.press("ArrowRight");
  await expect(selected).toHaveCount(1);
  await expect(cards.nth(1)).toHaveAttribute("data-selected", "true");
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toHaveCSS("outline-style", "solid");
  // One ring: the ink one of focus around the whole card, none around its cover; the glass says selected.
  await expect(cards.nth(1)).toHaveCSS("outline-color", "rgb(46, 48, 43)");
  await expect(cards.nth(1).locator("[data-ring]")).toHaveCSS("outline-style", "none");
  await expect(announcer(page)).toHaveText(/: selected$/);
  await page.keyboard.press("ArrowLeft");
  await expect(cards.nth(0)).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(cards.nth(0)).toHaveAttribute("data-selected", "true");
  // ↓ a row down, ↑ back.
  await page.keyboard.press("ArrowDown");
  await expect(cards.nth(columns)).toHaveAttribute("data-selected", "true");
  await expect(selected).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(cards.nth(0)).toHaveAttribute("data-selected", "true");
  // Shift adds the range, as Shift+click does.
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(selected).toHaveCount(3);
  await expect(bar(page).getByRole("status")).toHaveText("3 selected");
  // Space still reads, Esc still clears.
  await page.keyboard.press(" ");
  await expect(sheet(page)).toBeVisible();
  // The sheet keeps its arrows: the selection under it does not move.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(selected).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(selected).toHaveCount(0);

  // The list: ↓ ↑ by a row; ← → do nothing there.
  await toList(page);
  const rows = page.locator("article[data-bookmark-id]");
  await spot(rows.nth(0)).click();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("data-selected", "true");
  await expect(rows.nth(1)).toBeFocused();
  // The selected border thickened in place, no ink ring beside it.
  await expect(rows.nth(1)).toHaveCSS("outline-color", "rgb(47, 107, 79)");
  await expect(rows.nth(1)).toHaveCSS("outline-offset", "-1px");
  await page.keyboard.press("ArrowRight");
  await expect(rows.nth(1)).toHaveAttribute("data-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toHaveAttribute("data-selected", "true");

  // A text field keeps its arrows.
  const search = page.getByRole("textbox", { name: "Search the library" });
  await search.focus();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(0)).toHaveAttribute("data-selected", "true");
});

test("the corner buttons of a card: hover fades them in, keyboard focus shows them, Tab walks Open and Read (NP-123)", async ({ page }) => {
  const voice = card(page, TITLES[2]);
  const shutter = voice.locator("[data-shutter]");
  const openButton = shutter.getByRole("button", { name: `Open in browser: ${TITLES[2]}` });
  // Three round glass buttons in the top-right corner of the cover, hidden until the card is hovered.
  await expect(shutter.locator(".card-action")).toHaveCount(3);
  await expect(openButton).toHaveCSS("opacity", "0");
  await expect(openButton).toHaveCSS("pointer-events", "none");
  await expect(openButton).toHaveCSS("width", "32px");
  await expect(openButton).toHaveCSS("border-radius", "9999px");
  const cover = (await voice.locator("[data-preview]").boundingBox())!;
  await voice.locator("[data-preview]").hover();
  await expect(openButton).toHaveCSS("opacity", "1");
  await expect(openButton).toHaveCSS("cursor", "pointer");
  const more = (await shutter.getByRole("button", { name: `Actions: ${TITLES[2]}` }).boundingBox())!;
  expect(Math.round(cover.x + cover.width - (more.x + more.width))).toBe(9);
  expect(Math.round(more.y - cover.y)).toBe(9);
  // Words live in hints: «Read» with its key.
  await shutter.getByRole("button", { name: `Read here: ${TITLES[2]}` }).hover();
  await expect(shutter.getByRole("tooltip").filter({ hasText: "Read" })).toHaveCSS("opacity", "1");
  await expect(shutter.getByRole("button", { name: `Read here: ${TITLES[2]}` })).toHaveAttribute("aria-keyshortcuts", "Space");

  // «↗ Open» goes to the browser and selects nothing.
  await shutter.getByRole("button", { name: `Open in browser: ${TITLES[2]}` }).click();
  expect(await opened(page)).toEqual([await urlOf(voice)]);
  await expect(page.locator("[data-selected]")).toHaveCount(0);

  // «Read» opens the sheet over the list.
  await shutter.getByRole("button", { name: `Read here: ${TITLES[2]}` }).click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("heading", { level: 1 })).toHaveText(TITLES[2]);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);

  // From the keyboard: the focused card shows its shutter, Tab walks its two buttons, then its menu.
  await page.mouse.move(5, 895);
  const notes = card(page, TITLES[5]);
  const notesShutter = notes.locator("[data-shutter]");
  await card(page, TITLES[4]).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const notesOpen = notesShutter.getByRole("button", { name: `Open in browser: ${TITLES[5]}` });
  await expect(notesOpen).toHaveCSS("opacity", "0");
  await card(page, TITLES[4]).locator("button").last().focus();
  await page.keyboard.press("Tab");
  await expect(notes).toBeFocused();
  await expect(notesOpen).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(notesOpen).toBeFocused();
  await expect(notesOpen).toHaveCSS("opacity", "1");
  await page.keyboard.press("Tab");
  await expect(notesShutter.getByRole("button", { name: `Read here: ${TITLES[5]}` })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(notesShutter.getByRole("button", { name: `Actions: ${TITLES[5]}` })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByRole("heading", { level: 1 })).toHaveText(TITLES[5]);
  await page.keyboard.press("Escape");
  await expect(notesShutter.getByRole("button", { name: `Read here: ${TITLES[5]}` })).toBeFocused();

  // In the trash the shutter offers the browser and «Restore», no reading.
  await spot(notes).click();
  await page.keyboard.press("Delete");
  await page.getByRole("button", { name: /^Trash/ }).click();
  const trashed = card(page, TITLES[5]);
  await expect(trashed.locator("[data-shutter]").getByRole("button", { name: "Restore" })).toHaveCount(1);
  await expect(trashed.locator("[data-shutter]").getByRole("button", { name: /^Read here/ })).toHaveCount(0);
  await trashed.focus();
  await page.keyboard.press(" ");
  await expect(sheet(page)).toHaveCount(0);
});

test("the links of a row: title and thumbnail with ↗; double-click and Enter open the browser (NP-123)", async ({ page }) => {
  await toList(page);
  const row = card(page, TITLES[1]);
  const url = await urlOf(row);
  const title = row.getByRole("link", { name: TITLES[1], exact: true });
  const thumbnail = row.getByRole("link", { name: `Open: ${TITLES[1]}` });
  const arrow = title.locator("svg");

  // Pointer, underline and ↗ under the pointer.
  await expect(arrow).toHaveCSS("opacity", "0");
  await title.hover();
  await expect(title).toHaveCSS("cursor", "pointer");
  await expect(title).toHaveCSS("text-decoration-line", "underline");
  await expect(arrow).toHaveCSS("opacity", "1");
  await expect(thumbnail).toHaveCSS("cursor", "pointer");

  // The title and the thumbnail open; they do not select.
  await title.click();
  await thumbnail.click();
  expect(await opened(page)).toEqual([url, url]);
  await expect(page.locator("[data-selected]")).toHaveCount(0);
  // Ctrl+click on the title selects instead of opening.
  await title.click({ modifiers: ["ControlOrMeta"] });
  await expect(row).toHaveAttribute("data-selected", "true");
  expect(await opened(page)).toHaveLength(2);

  // A double-click on the rest of the row opens it in the browser; so does Enter on the focused row.
  await spot(row).dblclick();
  expect(await opened(page)).toEqual([url, url, url]);
  await expect(row).toHaveAttribute("data-selected", "true");
  await row.focus();
  await page.keyboard.press("Enter");
  expect(await opened(page)).toHaveLength(4);
  // A double-click on the title opens the page once, not twice.
  await title.dblclick();
  expect(await opened(page)).toHaveLength(5);
  // In the grid as well.
  await page.getByRole("button", { name: "Grid", exact: true }).click();
  await spot(card(page, TITLES[3])).dblclick();
  expect((await opened(page)).at(-1)).toBe(await urlOf(card(page, TITLES[3])));

});

test("Space reads the selection in a sheet over the list; ↑/↓ go through it, Esc closes and keeps it (NP-123)", async ({ page }) => {
  await toList(page);
  // Selected in this order; the last clicked is the second in the list.
  await spot(card(page, TITLES[0])).click();
  await spot(card(page, TITLES[3])).click({ modifiers: ["ControlOrMeta"] });
  await spot(card(page, TITLES[1])).click({ modifiers: ["ControlOrMeta"] });
  await expect(bar(page).getByRole("status")).toHaveText("3 selected");

  await page.mouse.move(5, 895);
  await page.keyboard.press(" ");
  const s = sheet(page);
  const heading = s.getByRole("heading", { level: 1 });
  await expect(s).toBeVisible();
  await expect(heading).toHaveText(TITLES[1]);
  await expect(s.locator("[data-reader-position]")).toHaveText("↑ ↓2 of 3");
  await expect(s.getByRole("button", { name: /Back to Bookmarks$/ })).toBeVisible();
  // Over the list: the sheet is 760 px wide, the list stays under the scrim.
  const panel = (await s.locator(":scope > div").first().boundingBox())!;
  expect(Math.round(panel.width)).toBe(760);
  await expect(s.locator(".reader-body")).toContainText("is the page this bookmark was saved from");

  await page.keyboard.press("ArrowDown");
  await expect(heading).toHaveText(TITLES[3]);
  await expect(s.locator("[data-reader-position]")).toHaveText("↑ ↓3 of 3");
  await page.keyboard.press("ArrowDown");
  await expect(heading).toHaveText(TITLES[3]);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(heading).toHaveText(TITLES[0]);
  await expect(s.locator("[data-reader-position]")).toHaveText("↑ ↓1 of 3");

  // «Open in browser» and the heart act on the bookmark shown.
  await s.getByRole("button", { name: "Open in browser" }).click();
  expect(await opened(page)).toEqual([await urlOf(card(page, TITLES[0]))]);
  const heart = s.getByRole("button", { name: /Favorites$/ });
  const pressed = await heart.getAttribute("aria-pressed");
  await heart.click();
  await expect(heart).toHaveAttribute("aria-pressed", pressed === "true" ? "false" : "true");

  // Esc closes the sheet only: the selection stays, and Space opens the one read last.
  await page.keyboard.press("Escape");
  await expect(s).toHaveCount(0);
  await expect(bar(page).getByRole("status")).toHaveText("3 selected");
  await page.keyboard.press(" ");
  await expect(heading).toHaveText(TITLES[0]);
  // A click beside the sheet closes it too.
  await page.mouse.click(60, 450);
  await expect(s).toHaveCount(0);
  // «Read» of the bar does what Space does.
  await bar(page).getByRole("button", { name: /^Read/ }).first().click();
  await expect(heading).toHaveText(TITLES[0]);
  await page.keyboard.press("Escape");

  // One selected: no position, ↓ scrolls the article instead of moving.
  await spot(card(page, TITLES[4])).click();
  await page.keyboard.press(" ");
  await expect(heading).toHaveText(TITLES[4]);
  await expect(s.locator("[data-reader-position]")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(heading).toHaveText(TITLES[4]);
  await page.keyboard.press("Escape");

  // A focused button keeps Space for itself; a text field too.
  await page.getByRole("textbox", { name: "Search the library" }).focus();
  await page.keyboard.press(" ");
  await expect(s).toHaveCount(0);
});

test("the sheet falls away: it stays a moment, takes no click, a second Esc does not cut it, focus goes back; closed mid-rise it falls from there", async ({ page }) => {
  const first = card(page, TITLES[0]);
  await spot(first).click();
  await page.keyboard.press(" ");
  const s = sheet(page);
  await expect(s).toBeVisible();
  await expect(s.locator(".reader-body")).toContainText("is the page this bookmark was saved from");
  // The backdrop fades in with the rise.
  expect(await s.evaluate((el) => getComputedStyle(el, "::backdrop").animationName)).toBe("add-fade");

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // Falling: still there, out of reach of clicks and keys, the scrim fading with it.
  const state = await s.evaluate((el) => ({
    open: (el as HTMLDialogElement).open,
    leaving: el.hasAttribute("data-leaving"),
    clicks: getComputedStyle(el.firstElementChild!).pointerEvents,
    // The fall reaches past the dialog's bottom: no scrollbar for it, so the sheet does not move sideways.
    scrollbar: el.clientWidth !== (el as HTMLElement).offsetWidth,
    focusInside: el.contains(document.activeElement),
    fall: getComputedStyle(el.firstElementChild!).animationName,
    scrim: getComputedStyle(el, "::backdrop").animationName,
  }));
  expect(state).toEqual({ open: true, leaving: true, clicks: "none", scrollbar: false, focusInside: true, fall: "reading-sheet-out", scrim: "reading-sheet-scrim-out" });
  await expect(s).toHaveCount(0);
  await expect(first).toBeFocused();

  // Esc while it still rises: the fall starts where the rise was, not from the top.
  await page.keyboard.press(" ");
  await expect(s).toBeVisible();
  const from = await s.evaluate(
    (el) =>
      new Promise<{ opacity: number; y: number }>((resolve) =>
        setTimeout(() => {
          el.querySelector("[data-reader-scroll]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          const d = el as HTMLElement;
          resolve({ opacity: Number(d.style.getPropertyValue("--sheet-from-opacity")), y: parseFloat(d.style.getPropertyValue("--sheet-from-y")) });
        }, 40),
      ),
  );
  expect(from.opacity).toBeLessThan(1);
  expect(from.y).toBeGreaterThan(0);
  await expect(s).toHaveCount(0);
});

test("selecting in a short list moves nothing sideways: the grid keeps the scrollbar's place", async ({ page }) => {
  // Six cards fit this window; the selection bar's room under them makes it scroll.
  await page.setViewportSize({ width: 1000, height: 660 });
  const first = card(page, TITLES[0]);
  const scroller = page.locator("[data-scroll=main]");
  expect(await scroller.evaluate((el) => getComputedStyle(el).scrollbarGutter)).toBe("stable");
  const before = (await first.boundingBox())!;
  await spot(first).click();
  await expect(bar(page).getByRole("status")).toHaveText("1 selected");
  expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  const selected = (await first.boundingBox())!;
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  const after = (await first.boundingBox())!;
  expect([selected.x, selected.width]).toEqual([before.x, before.width]);
  expect([after.x, after.width]).toEqual([before.x, before.width]);
});

test("↑/↓ through pages that cannot be read keep the steady 760 px sheet with quiet checking and webpage card; an article reveals in place", async ({ page }) => {
  // Linear answers 403 at once; Are.na waits on a manual gate so we can assert the quiet checking state deterministically.
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const fetch = api.fetchReaderPage;
    api.fetchReaderPage = async (url: string) => {
      if (url.includes("are.na")) {
        await new Promise<void>((resolve) => {
          (window as unknown as { release?: () => void }).release = resolve;
        });
      }
      return url.includes("linear") || url.includes("are.na") ? { kind: "status", url, status: 403 } : fetch(url);
    };
  });
  await spot(card(page, TITLES[3])).click();
  await spot(card(page, TITLES[5])).click({ modifiers: ["ControlOrMeta"] });
  await spot(card(page, TITLES[0])).click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press(" ");
  const s = sheet(page);
  const panel = s.locator(".reading-sheet-panel");
  await expect(s.locator(".reader-body")).toBeVisible();
  await expect(panel).not.toHaveAttribute("data-compact");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(760);

  // ↓: Linear cannot be read — stays 760 px and shows the calm webpage card instead of a shrinking error card.
  await page.keyboard.press("ArrowDown");
  await expect(s.locator("[data-bookmark-webpage]")).toBeVisible();
  await expect(s.locator("[data-bookmark-webpage]")).toContainText("Opens best in your browser");
  await expect(panel).not.toHaveAttribute("data-compact");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(760);

  // ↓: Are.na shows quiet inline checking under the instant bookmark card, then settles to the webpage card.
  await page.keyboard.press("ArrowDown");
  await expect(s.locator(".reader-title")).toHaveText(TITLES[5]);
  await expect(s.locator("[data-reader-checking]")).toBeVisible();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(760);
  await page.evaluate(() => (window as unknown as { release?: () => void }).release?.());
  await expect(s.locator("[data-bookmark-webpage]")).toContainText("Opens best in your browser");

  // ↑ ↑: back to the article, with its own «Open in browser» in the header.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(s.locator(".reader-body")).toBeVisible();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(760);
  await expect(s.getByRole("button", { name: "Open in browser" })).toHaveCount(1);
  await expect(s.locator("header").getByRole("button", { name: "Open in browser" })).toBeVisible();
});

test("the sheet: a page that cannot be read offers the browser in the calm webpage card; progress is saved at most every 2 s and on close (NP-123)", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 550 });
  await page.clock.install();
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const w = window as unknown as { saved: number[] };
    w.saved = [];
    const original = api.setReadingProgress;
    api.setReadingProgress = async (id: number, progress: number) => {
      w.saved.push(Math.round(progress * 100) / 100);
      return original(id, progress);
    };
    const fetch = api.fetchReaderPage;
    api.fetchReaderPage = async (url: string) => (url.includes("linear") ? { kind: "status", url, status: 403 } : fetch(url));
  });
  const saved = () => page.evaluate(() => (window as unknown as { saved: number[] }).saved);

  // A 403: the instant bookmark header stays visible with a calm webpage card while the header action stays steady.
  await card(page, TITLES[3]).locator("[data-preview]").hover();
  await card(page, TITLES[3]).getByRole("button", { name: /^Read here/ }).click();
  const s = sheet(page);
  await expect(s.locator(".reader-title")).toHaveText(TITLES[3]);
  await expect(s.locator("[data-bookmark-webpage]")).toContainText("Opens best in your browser");
  const panel = s.locator(".reading-sheet-panel");
  await expect(panel).not.toHaveAttribute("data-compact");
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(760);
  await expect(s.locator("header").getByRole("button", { name: "Open in browser" })).toBeVisible();
  await expect(s.locator("[data-bookmark-webpage]").getByRole("button", { name: "Open in browser" })).toBeVisible();
  await expect(s.getByRole("button", { name: "Open in browser" })).toHaveCount(2);
  await s.locator("[data-bookmark-webpage]").getByRole("button", { name: "Open in browser" }).click();
  expect(await opened(page)).toEqual([await urlOf(card(page, TITLES[3]))]);
  await page.keyboard.press("Escape");
  expect(await saved()).toEqual([]);

  // Scrolling writes at once, then waits two seconds between writes; closing writes the last.
  // The clock stands still between steps: only runFor moves it.
  await page.clock.pauseAt(Date.now() + 60_000);
  await card(page, TITLES[1]).locator("[data-preview]").hover();
  await card(page, TITLES[1]).getByRole("button", { name: /^Read here/ }).click();
  const scroller = s.locator("[data-reader-scroll]");
  await expect(s.locator(".reader-body")).toBeVisible();
  const scrollTo = (share: number) => scroller.evaluate((el, share) => el.scrollTo({ top: share * (el.scrollHeight - el.clientHeight) }), share);
  await scrollTo(0.3);
  await expect.poll(saved).toEqual([0.3]);
  await scrollTo(0.5);
  await scrollTo(0.6);
  // The scroll is handled (the bar shows it) before the clock moves.
  await expect(s.locator("[data-reading-progress]")).toHaveAttribute("style", "width: 60%;");
  expect(await saved()).toEqual([0.3]);
  await page.clock.runFor(2100);
  await expect.poll(saved).toEqual([0.3, 0.6]);
  // Back up: not unread.
  await scrollTo(0.2);
  await expect(s.locator("[data-reading-progress]")).toHaveAttribute("style", "width: 20%;");
  expect(await saved()).toEqual([0.3, 0.6]);
  // The end, within two seconds of the last write: it waits for the close.
  await scrollTo(1);
  expect(await saved()).toEqual([0.3, 0.6]);
  await expect(s.locator("[data-reading-progress]")).toHaveAttribute("style", "width: 100%;");
  await page.keyboard.press("Escape");
  await expect.poll(saved).toEqual([0.3, 0.6, 1]);
  // Read to the end: the card menu now offers «Mark as unread».
  await card(page, TITLES[1]).click({ button: "right", position: { x: 40, y: 150 } });
  await expect(page.getByRole("menuitem", { name: "Mark as unread" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Read to 40 % before (the sample library): the sheet opens where reading stopped.
  await card(page, TITLES[2]).locator("[data-preview]").hover();
  await card(page, TITLES[2]).getByRole("button", { name: /^Read here/ }).click();
  await expect(s.locator(".reader-body")).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => Math.round((el.scrollTop / (el.scrollHeight - el.clientHeight)) * 10) / 10)).toBe(0.4);
});

/** Cards in the first row of the grid: the same top as the first card. */
async function firstRow(page: Page) {
  const tops = await page.locator("[data-bookmark-id]").evaluateAll((cards) => cards.map((c) => Math.round(c.getBoundingClientRect().top)));
  return tops.filter((top) => top === tops[0]).length;
}

test("the compact grid: smaller cards, more of them in a row, two even in a narrow window; the choice is kept", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect.poll(() => firstRow(page)).toBe(3);
  await page.getByRole("button", { name: "Compact grid", exact: true }).click();
  await expect(page.getByRole("button", { name: "Compact grid", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => firstRow(page)).toBe(4);
  // Two lines of 13 px for the title, the corner buttons a size smaller.
  const card = page.locator("[data-bookmark-id]").first();
  await expect(card.locator("h2")).toHaveCSS("font-size", "13px");
  await card.locator("[data-ring]").hover();
  await expect(card.locator(".card-action").first()).toHaveCSS("width", "28px");

  await page.setViewportSize({ width: 420, height: 800 });
  await expect.poll(() => firstRow(page)).toBe(2);
  await page.reload();
  await expect(page.getByRole("button", { name: "Compact grid", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("wide viewport: opening Edit from ReadingSheet opens an interactive drawer above the sheet", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await card(page, TITLES[0]).locator("[data-preview]").hover();
  await card(page, TITLES[0]).getByRole("button", { name: /^Read here/ }).click();
  const s = sheet(page);
  await expect(s).toBeVisible();

  await s.getByRole("button", { name: "Edit…" }).click();
  const drawer = page.locator("dialog[data-drawer][open]");
  await expect(drawer).toBeVisible();
  const titleField = drawer.getByLabel("Title");
  await expect(titleField).toBeVisible();
  await titleField.click();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(s).toBeVisible();
});
