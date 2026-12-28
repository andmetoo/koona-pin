import { test, expect, type Page } from "@playwright/test";
import { FOLD, longPress, navPill, openPhone, systemBack, topScreen } from "./fixtures";

// The phone's library, search and bookmark menu (NP-072b wave 1, frames L1, L2, Q1).

/**
 * Replaces the demo library with `rows` and reloads: each row over the first demo bookmark, or
 * `lean` with only its own fields (10,000 full ones do not fit in localStorage).
 */
async function seed(page: Page, rows: Record<string, unknown>[], { lean = false } = {}) {
  await page.evaluate(
    async ([rows, lean]) => {
      const { api } = await import("/src/services/api.ts");
      const [first] = (await api.getBookmarks()).items;
      const bookmarks = rows.map((row) => (lean ? row : { ...first, image_url: null, favicon_url: null, site_name: null, is_favorite: false, ...row }));
      localStorage.setItem("koonapin.demo.v4", JSON.stringify({ bookmarks, collections: await api.getCollections() }));
    },
    [rows, lean] as const,
  );
  await page.reload();
  await expect(page.locator("[data-phone]")).toBeVisible();
}

const rows = (page: Page) => topScreen(page).locator(".lib-row[data-bookmark-id]");
const menu = (page: Page) => page.locator('[data-sheet-kind="bookmarkMenu"]');

test("L1: the header, the search field, the switch, the chips and the shelves", async ({ page }) => {
  await openPhone(page);
  const screen = topScreen(page);
  await expect(screen.getByRole("heading", { level: 1 })).toHaveText("Bookmarks");
  await expect(screen.locator(".ph-header .ph-meta")).toHaveText(/^\d+ links?$/);
  await expect(screen.getByRole("button", { name: /^Search \d+ links$/ })).toBeVisible();
  await expect(screen.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");
  await expect(screen.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(screen.locator(".lib-label").first()).toBeVisible();
  await expect(screen.locator(".lib-shelf").first()).toBeVisible();
  // Rows are 88 tall with a 64 picture (docs/mobile-design.md).
  const row = (await rows(page).first().boundingBox())!;
  expect(row.height).toBe(88);
  const thumb = (await rows(page).first().locator(".lib-thumb").boundingBox())!;
  expect([thumb.width, thumb.height]).toEqual([64, 64]);
  // The search row at 140 as on the frame (54 status bar, the title at 68).
  const search = (await screen.getByRole("button", { name: /^Search/ }).boundingBox())!;
  expect(Math.round(search.y)).toBe(140);
});

test("L2: the grid switch shows cards in two columns and is kept as the view preference", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).getByRole("radio", { name: "Grid" }).click();
  const cards = topScreen(page).locator(".lib-card[data-bookmark-id]");
  await expect(cards.first()).toBeVisible();
  const [a, b] = [(await cards.nth(0).boundingBox())!, (await cards.nth(1).boundingBox())!];
  expect(a.y).toBe(b.y);
  expect(Math.round(b.x - (a.x + a.width))).toBe(12);
  expect(Math.round(a.width)).toBe(175);
  // The site line shows above the title but is read after it: the card's name starts with the title.
  const card = cards.first();
  const title = (await card.locator(".lib-card-title").textContent())!;
  expect(await card.evaluate((node) => node.textContent)).toMatch(new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const [meta, heading] = [(await card.locator(".lib-meta").boundingBox())!, (await card.locator(".lib-card-title").boundingBox())!];
  expect(meta.y).toBeLessThan(heading.y);
  await page.reload();
  await expect(topScreen(page).getByRole("radio", { name: "Grid" })).toHaveAttribute("aria-checked", "true");
  await expect(cards.first()).toBeVisible();
  await topScreen(page).getByRole("radio", { name: "List" }).click();
  await expect(rows(page).first()).toBeVisible();
});

test("chips narrow the tab's section: Favorites, a collection, All", async ({ page }) => {
  await openPhone(page);
  const screen = topScreen(page);
  const all = await rows(page).count();
  await screen.getByRole("button", { name: "Favorites" }).click();
  await expect(screen.getByRole("button", { name: "Favorites" })).toHaveAttribute("aria-pressed", "true");
  await expect(rows(page).first()).toBeVisible();
  // Every row left is a favourite: its small filled heart.
  const favorites = await rows(page).count();
  expect(favorites).toBeLessThan(all);
  await expect(rows(page).locator(".lib-heart")).toHaveCount(favorites);

  const chip = screen.locator(".lib-chips .ph-chip").nth(2);
  const name = (await chip.textContent())!;
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(screen.locator(".ph-header .ph-meta")).toBeVisible();
  await screen.getByRole("button", { name: "All", exact: true }).click();
  await expect(rows(page)).toHaveCount(all);
  expect(name.length).toBeGreaterThan(0);
});

test("the Reading tab has no chips: To read and Read on a switch, with their counts", async ({ page }) => {
  await openPhone(page);
  await navPill(page).getByRole("button", { name: "Reading" }).click();
  const screen = topScreen(page);
  await expect(screen.getByRole("heading", { level: 1 })).toHaveText("Reading");
  await expect(screen.locator(".lib-chips")).toHaveCount(0);
  const pages = screen.getByRole("radiogroup", { name: "To read and Read" });
  const toRead = pages.getByRole("radio", { name: /^To read \d+$/ });
  const read = pages.getByRole("radio", { name: /^Read \d+$/ });
  await expect(toRead).toHaveAttribute("aria-checked", "true");
  await expect(rows(page).first()).toBeVisible();
  // The header counts the page shown, as the switch does.
  const count = async (radio: typeof read) => Number((await radio.textContent())!.match(/\d+/)![0]);
  const meta = screen.locator(".ph-header .ph-meta");
  await expect(meta).toHaveText(new RegExp(`^${await count(toRead)} links?$`));
  await read.click();
  await expect(read).toHaveAttribute("aria-checked", "true");
  await expect(screen.getByRole("heading", { level: 1 })).toHaveText("Reading");
  const done = await count(read);
  await expect(meta).toHaveText(new RegExp(`^${done} links?$`));
  if (done === 0) await expect(screen.getByText("Nothing finished yet")).toBeVisible();
  else await expect(rows(page).first()).toBeVisible();
});

test("a tap opens the reader; a long press opens the menu with the bookmark's title and site", async ({ page }) => {
  await openPhone(page);
  const first = rows(page).first();
  const title = (await first.locator(".ph-row").textContent())!;
  const id = await first.getAttribute("data-bookmark-id");
  await first.click();
  await expect(topScreen(page)).toHaveAttribute("data-route");
  expect(await systemBack(page)).toBe(true);

  const dialog = menu(page).getByRole("dialog");
  await longPress(page, rows(page).first(), dialog, { x: 40, y: 20 });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ph-title2")).toHaveText(title);
  // The long press did not open the reader as well.
  await expect(topScreen(page)).not.toHaveAttribute("data-route");
  for (const name of ["Open original", "Edit", "Move to collection", "Copy link", "Move to Trash"])
    await expect(dialog.getByRole("button", { name, exact: true })).toBeVisible();
  // Reading is the first row: the quick way in from the list (#414).
  await expect(dialog.locator(".lib-menu-shelf").first().getByRole("button").first()).toHaveAccessibleName(/^(Send to Reading|Remove from Reading)$/);
  // Move to collection: the menu gives way to the collection picker for this bookmark.
  await dialog.getByRole("button", { name: "Move to collection" }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('[data-sheet-kind="collectionPicker"]').getByRole("dialog")).toBeVisible();
  expect(id).not.toBeNull();
});

test("the menu's favourite and Reading change the bookmark; Reading says so with Undo", async ({ page }) => {
  await openPhone(page);
  const row = rows(page).filter({ hasNot: page.locator(".lib-heart") }).first();
  const id = (await row.getAttribute("data-bookmark-id"))!;
  const same = topScreen(page).locator(`.lib-row[data-bookmark-id="${id}"]`);
  const dialog = menu(page).getByRole("dialog");
  await longPress(page, row, dialog, { x: 40, y: 20 });
  await menu(page).getByRole("button", { name: "Add to Favorites" }).click();
  await expect(same.locator(".lib-heart")).toBeVisible();
  // The menu is gone first: while it leaves, its scrim still takes touches (reported to the lead).
  await expect(menu(page)).toHaveCount(0);

  await longPress(page, same, dialog, { x: 40, y: 20 });
  const reading = menu(page).getByRole("button", { name: /Send to Reading|Remove from Reading/ });
  const label = (await reading.textContent())!;
  await reading.click();
  const snackbar = page.locator("[data-snackbar]");
  await expect(snackbar).toContainText(label.startsWith("Send") ? "Sent to Reading" : "Removed from Reading");
  await snackbar.getByRole("button", { name: "Undo" }).click();
  await expect(menu(page)).toHaveCount(0);
  await longPress(page, same, dialog, { x: 40, y: 20 });
  await expect(menu(page).getByRole("button", { name: label })).toBeVisible();
});

test("Q1: Search opens over the tab without the pill, finds bookmarks and posts by scope; Cancel is Back", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).getByRole("button", { name: /^Search/ }).click();
  const search = topScreen(page);
  await expect(search).toHaveAttribute("data-route");
  await expect(navPill(page)).toHaveAttribute("data-hidden");
  const field = search.getByRole("searchbox", { name: "Search" });
  await expect(field).toBeFocused();
  await field.fill("design");
  await expect(search.locator(".lib-label").first()).toHaveText(/^\d+\+? results?$/);
  await expect(search.locator(".lib-row[data-bookmark-id]").first()).toBeVisible();

  await search.getByRole("radio", { name: "Feeds" }).click();
  await expect(search.locator(".lib-row[data-post-id]").first()).toBeVisible();
  await expect(search.locator(".lib-row[data-bookmark-id]")).toHaveCount(0);
  await search.getByRole("radio", { name: "Bookmarks" }).click();
  await expect(search.locator(".lib-row[data-bookmark-id]").first()).toBeVisible();
  await expect(search.locator(".lib-row[data-post-id]")).toHaveCount(0);

  // Nothing found says so.
  await field.fill("qqzzxx");
  await expect(search.locator("[data-empty]")).toContainText("Nothing matches “qqzzxx”");

  // The tab underneath kept its own list.
  await search.getByRole("button", { name: "Cancel" }).click();
  await expect(topScreen(page)).not.toHaveAttribute("data-route");
  await expect(navPill(page)).not.toHaveAttribute("data-hidden");
  await expect(rows(page).first()).toBeVisible();

  await topScreen(page).getByRole("button", { name: /^Search/ }).click();
  await expect(topScreen(page)).toHaveAttribute("data-route");
  expect(await systemBack(page)).toBe(true);
  await expect(topScreen(page)).not.toHaveAttribute("data-route");
});

test("a search result opens the reader, and its long press the menu", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).getByRole("button", { name: /^Search/ }).click();
  await topScreen(page).getByRole("searchbox", { name: "Search" }).fill("design");
  const result = topScreen(page).locator(".lib-row[data-bookmark-id]").first();
  const title = (await result.locator(".ph-row").textContent())!;
  await longPress(page, result, menu(page).getByRole("dialog"), { x: 40, y: 20 });
  await expect(menu(page).getByRole("dialog").locator(".ph-title2")).toHaveText(title);
  expect(await systemBack(page)).toBe(true);
  await result.click();
  await expect(topScreen(page)).toHaveAttribute("data-route");
  await expect(topScreen(page).locator("[data-bookmark-id]")).toHaveCount(0);
});

test("Back right as a menu appears closes the menu, not the screen under it", async ({ page }) => {
  await openPhone(page);
  await topScreen(page).getByRole("button", { name: /^Search/ }).click();
  await topScreen(page).getByRole("searchbox", { name: "Search" }).fill("design");
  const result = topScreen(page).locator(".lib-row[data-bookmark-id]").first();
  await expect(result).toBeVisible();
  // Back in the same moment the sheet enters the DOM, before the browser paints it.
  await page.evaluate(() => {
    const bridge = (window as unknown as { __KOONA_MOBILE__: { back: () => boolean } }).__KOONA_MOBILE__;
    new MutationObserver((_, observer) => {
      if (!document.querySelector("[data-sheet-id]")) return;
      observer.disconnect();
      document.documentElement.dataset.wentBack = String(bridge.back());
    }).observe(document.body, { childList: true, subtree: true });
  });
  await longPress(page, result, page.locator('html[data-went-back="true"]'), { x: 40, y: 20 });
  await expect(page.locator("[data-sheet-id]")).toHaveCount(0);
  await expect(topScreen(page)).toHaveAttribute("data-route");
  await expect(result).toBeVisible();
});

test("an empty library says so and offers New link", async ({ page }) => {
  await openPhone(page);
  await seed(page, []);
  const empty = topScreen(page).locator("[data-empty]");
  await expect(empty).toContainText("Bookmarks you save show up here");
  await empty.getByRole("button", { name: "New link" }).click();
  await expect(page.locator('[data-sheet-kind="newLink"]').getByRole("dialog")).toBeVisible();
});

test("10,000 bookmarks: a few rows in the DOM, pages load while scrolling, the day shelves hold", async ({ page }) => {
  await openPhone(page);
  const now = Date.now();
  await seed(
    page,
    Array.from({ length: 10_000 }, (_, i) => ({
      id: i + 1,
      url: `https://e.test/${i + 1}`,
      domain: "e.test",
      title: `Entry ${i + 1}`,
      collection_id: null,
      deleted_at: null,
      triaged_at: new Date(now - i * 60_000).toISOString(),
      tags: [],
      created_at: new Date(now - i * 60_000).toISOString(),
      revision: 2,
    })),
    { lean: true },
  );
  const screen = topScreen(page);
  await expect(screen.locator(".ph-header .ph-meta")).toHaveText("10,000 links");
  await expect(screen.locator(".lib-list")).toBeVisible();
  expect(await rows(page).count()).toBeLessThan(30);
  await expect(screen.locator(".lib-label").first()).toHaveText("Today");
  // Down to the end of the loaded pages: the next ones come.
  const loaded = async () => Number(await screen.locator(".lib-list").getAttribute("data-entries"));
  const before = await loaded();
  await expect
    .poll(async () => {
      await screen.evaluate((el) => el.scrollBy(0, el.scrollHeight));
      return loaded();
    })
    .toBeGreaterThan(before);
  expect(await rows(page).count()).toBeLessThan(40);
});

test("pull to refresh arms past its threshold and spins while the list is read again", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  await openPhone(page);
  const screen = topScreen(page);
  await expect(rows(page).first()).toBeVisible();
  const disc = screen.locator(".lib-pull-disc");
  const touch = (type: string, y: number) =>
    screen.evaluate(
      (el, [type, y]) => {
        const point = new Touch({ identifier: 1, target: el, clientX: 200, clientY: y as number });
        el.dispatchEvent(new TouchEvent(type as string, { touches: type === "touchend" ? [] : [point], changedTouches: [point], bubbles: true, cancelable: true }));
      },
      [type, y] as const,
    );
  await touch("touchstart", 300);
  await touch("touchmove", 340);
  await expect(disc).toHaveAttribute("data-pull", "pulling");
  await touch("touchmove", 460);
  await expect(disc).toHaveAttribute("data-pull", "armed");
  await touch("touchend", 460);
  await expect(disc).toHaveAttribute("data-pull", "refreshing");
  await expect(disc).not.toHaveAttribute("data-pull");
  await expect(rows(page).first()).toBeVisible();

  // A short pull springs back without refreshing.
  await touch("touchstart", 300);
  await touch("touchmove", 360);
  await touch("touchend", 360);
  await expect(disc).not.toHaveAttribute("data-pull");
  await context.close();
});

test.describe("on the Fold's inner screen", () => {
  test("the list fills the list pane beside the rail, and the grid fits it", async ({ page }) => {
    await openPhone(page, { viewport: FOLD, insets: { top: 32, right: 0, bottom: 24, left: 0 } });
    const rail = (await page.locator("[data-rail]").boundingBox())!;
    const row = (await rows(page).first().boundingBox())!;
    expect(row.x + row.width).toBeLessThan(rail.x);
    await topScreen(page).getByRole("radio", { name: "Grid" }).click();
    const cards = topScreen(page).locator(".lib-card[data-bookmark-id]");
    await expect(cards.first()).toBeVisible();
    const tops = await cards.evaluateAll((all) => all.map((c) => c.getBoundingClientRect().top));
    // Two panes (wave 2): the list pane holds two columns, all inside it.
    expect(tops.filter((top) => Math.abs(top - tops[0]) < 1).length).toBe(2);
    const pane = (await page.locator('[data-pane="list"]').boundingBox())!;
    const rights = await cards.evaluateAll((all) => all.map((c) => c.getBoundingClientRect().right));
    expect(Math.max(...rights)).toBeLessThanOrEqual(pane.x + pane.width);
  });
});

// Nested collections on the phone (2.19.0, frames N8 and N9): the Library's second chip row and the
// picker's tree, on the demo backend with a small tree seeded over its sample collections.
test.describe("nested collections", () => {
  /** Design, Development > Inspiration > To read: the sample's four collections, two nested. */
  async function nest(page: Page) {
    await page.evaluate(async () => {
      const { api } = await import("/src/services/api.ts");
      const collections = (await api.getCollections()).map((c) => ({ ...c, parent_id: c.name === "Inspiration" ? 2 : c.name === "To read" ? 3 : null }));
      localStorage.setItem("koonapin.demo.v4", JSON.stringify({ bookmarks: (await api.getBookmarks()).items, collections }));
    });
    await page.reload();
    await expect(page.locator("[data-phone]")).toBeVisible();
  }

  const chips = (page: Page) => topScreen(page).locator(".lib-chips:not(.lib-chips-sub)");
  const subChips = (page: Page) => topScreen(page).locator(".lib-chips-sub");

  test("N8: a collection with children opens a second row of chips, a level at a time, and counts descendants", async ({ page }) => {
    await openPhone(page);
    await nest(page);
    // Row 1: All, Favorites and the top level only; nothing under it for All.
    await expect(chips(page).getByRole("button")).toHaveText([/^All$/, /^Favorites$/, /^Design$/, /^Development$/]);
    await expect(subChips(page)).toHaveCount(0);

    // A top-level collection without children has no second row.
    await chips(page).getByRole("button", { name: "Design" }).click();
    await expect(subChips(page)).toHaveCount(0);

    // A parent: "All" of it (active) and its children, and the header counts everything inside it.
    await chips(page).getByRole("button", { name: "Development" }).click();
    const sub = subChips(page);
    await expect(sub.getByRole("button")).toHaveText([/^All \d+$/, /^Inspiration \d+$/]);
    await expect(sub.getByRole("button", { name: "All in Development" })).toHaveAttribute("aria-pressed", "true");
    await expect(chips(page).getByRole("button", { name: "Development" })).toHaveAttribute("aria-pressed", "true");
    const total = Number((await sub.getByRole("button", { name: "All in Development" }).textContent())!.match(/\d+/)![0]);
    await expect(topScreen(page).locator(".ph-header .ph-meta")).toHaveText(new RegExp(`^${total} links?$`));

    // Deeper: the row is that collection's children, with "All" of the current one.
    await sub.getByRole("button", { name: /^Inspiration/ }).click();
    await expect(sub.getByRole("button")).toHaveText([/^All \d+$/, /^To read \d+$/]);
    await expect(sub.getByRole("button", { name: "All in Inspiration" })).toHaveAttribute("aria-pressed", "true");
    // The top-level chip keeps marking the branch.
    await expect(chips(page).getByRole("button", { name: "Development" })).toHaveAttribute("aria-pressed", "true");

    // A collection without children stays among its siblings; "All" steps back up to the parent.
    await sub.getByRole("button", { name: /^To read/ }).click();
    await expect(sub.getByRole("button", { name: /^To read/ })).toHaveAttribute("aria-pressed", "true");
    await expect(sub.getByRole("button", { name: "All in Inspiration" })).toHaveAttribute("aria-pressed", "false");
    await sub.getByRole("button", { name: "All in Inspiration" }).click();
    await expect(sub.getByRole("button", { name: "All in Inspiration" })).toHaveAttribute("aria-pressed", "true");

    // The top-level chip goes back to the branch's root, and All clears the row.
    await chips(page).getByRole("button", { name: "Development" }).click();
    await expect(sub.getByRole("button", { name: "All in Development" })).toHaveAttribute("aria-pressed", "true");
    await chips(page).getByRole("button", { name: "All", exact: true }).click();
    await expect(subChips(page)).toHaveCount(0);
  });

  test("N9: the picker is a tree: parents fold, the chosen one's ancestors stay open, a search lists paths", async ({ page }) => {
    await openPhone(page);
    await nest(page);
    const sheet = page.locator('[data-sheet-kind="collectionPicker"]');
    const row = (name: string) => sheet.getByRole("radio", { name: new RegExp(`^${name}(?= |$)`) });
    const first = topScreen(page).locator("[data-bookmark-id]").first();
    await longPress(page, first, menu(page).getByRole("dialog"), { x: 40, y: 20 });
    await menu(page).getByRole("button", { name: "Move to collection" }).click();
    await expect(sheet.getByRole("dialog", { name: "File into collection" })).toBeVisible();

    // Everything open: children indented under their parent, in the tree's order.
    const names = sheet.locator(".cp-line .cp-name");
    await expect(names).toHaveText(["Design", "Development", "Inspiration", "To read"]);
    const indent = async (name: string) => Math.round((await row(name).locator(".cp-name").boundingBox())!.x);
    const [design, inspiration, toRead] = [await indent("Design"), await indent("Inspiration"), await indent("To read")];
    expect(inspiration - design).toBe(20);
    expect(toRead - inspiration).toBe(20);

    // Folding Development hides what is inside it; its chevron says so.
    const fold = sheet.getByRole("button", { name: "Inside Development" });
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await fold.click();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(names).toHaveText(["Design", "Development"]);
    await fold.click();
    await expect(names).toHaveText(["Design", "Development", "Inspiration", "To read"]);

    // A choice deep in the tree keeps its ancestors open.
    await row("To read").click();
    await expect(row("To read")).toHaveAttribute("aria-checked", "true");
    await sheet.getByRole("button", { name: "Inside Development" }).click({ force: true });
    await expect(names).toHaveText(["Design", "Development", "Inspiration", "To read"]);

    // A search shows the matches flat, with the path in front.
    await sheet.getByRole("searchbox", { name: "Find or create" }).fill("read");
    await expect(names).toHaveText(["Development › Inspiration › To read"]);
    await expect(sheet.locator(".cp-path")).toHaveText("Development › Inspiration › ");
  });
});
