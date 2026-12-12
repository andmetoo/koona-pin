import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { FOLD, longPress, navPill, openPhone, PHONE, systemBack, topScreen, waitForAnimations } from "./fixtures";
import { labelProblems } from "./labels";

const sheet = (page: Page, kind: string) => page.locator(`[data-sheet-kind="${kind}"]:not([data-leaving])`);

const pushOpenRequest = (page: Page, request: Record<string, string>) =>
  page.evaluate(async (req) => {
    const { openRequests } = await import("/src/services/openRequests.ts");
    return openRequests.push(req as never);
  }, request);

const KPIN_1_1_SAMPLE = JSON.stringify(
  {
    format: "koona",
    app: "pin",
    kind: "list",
    version: "1.1",
    id: "mobile-craft-2026",
    title: "Mobile craft & reading",
    description: "Long-form essays and tactile UI systems worth keeping nearby.",
    icon: "📚",
    author: {
      name: "Koona",
      url: "https://koona.app",
      bio: "Built for calm personal libraries.",
      links: [{ label: "Directory", url: "https://addme.dev/pin" }],
    },
    authors: [{ name: "Mila", url: "https://example.org/mila" }],
    homepage: "https://addme.dev/p/mobile-craft",
    origin: { title: "Studio index", url: "https://example.org/studio" },
    updated: "2026-10-18",
    license: "CC0-1.0",
    sections: [
      {
        name: "Typography",
        description: "Readable prose on small displays",
        icon: "✒️",
        items: [
          {
            type: "link",
            url: "https://example.org/phone-type-scale",
            title: "Optical sizing on phones",
            site_name: "Type Notes",
            note: "Read section 3 on line lengths.",
          },
          {
            type: "link",
            url: "https://example.org/calm-surfaces",
            title: "Opaque paper surfaces",
            site_name: "Craft Journal",
          },
        ],
      },
    ],
    items: [
      {
        type: "feed",
        url: "https://example.org/craft-rss.xml",
        title: "Craft Weekly",
        site: "https://example.org",
      },
    ],
  },
  null,
  2,
);

const noHorizontalOverflow = (page: Page, rootSelector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return false;
    return el.scrollWidth <= el.clientWidth + 1;
  }, rootSelector);

test("ShareListSheet exports from Library (All & collection) and FeedMenuSheet", async ({ page, context, browserName }) => {
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openPhone(page);

  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  const sl = sheet(page, "shareList");
  await expect(sl).toBeVisible();
  await expect(sl.getByLabel("Title")).toHaveValue("All bookmarks");
  await expect(sl.locator(".ph-sheet-head")).toContainText("CC-BY-4.0");
  const termsBtn = sl.getByRole("button", { name: "Terms & privacy (addme.dev)" });
  await expect(termsBtn).toBeVisible();
  expect((await termsBtn.boundingBox())!.height).toBeGreaterThanOrEqual(48);

  // Expand attribution fields and toggle visibility to Public catalog.
  const disclosure = sl.getByRole("button", { name: "Description and author" });
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await sl.getByLabel("Description").fill("Curated bookmarks from my phone");
  await sl.getByLabel("Author", { exact: true }).fill("Andme");
  const licenseSelect = sl.getByLabel("License");
  await licenseSelect.selectOption("CC0-1.0");
  await expect(sl.locator(".ph-sheet-head")).toContainText("CC0");
  await licenseSelect.selectOption("");
  await expect(sl.locator(".ph-sheet-head")).toContainText("All rights reserved");

  await sl.getByRole("radio", { name: "Public catalog" }).click();
  await expect(sl.locator(".sl-vis-hint")).toContainText("addme.dev");

  // Create addme.dev link, verify inline created card and Delete link action.
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  const created = sl.locator("[data-share-created]");
  await expect(created).toBeVisible();
  await expect(created).toContainText("https://addme.dev/p/all-bookmarks");
  await expect(created.locator(".sl-created-badge")).toHaveText("Public catalog");
  await created.getByRole("button", { name: "Delete link" }).click();
  await expect(created).toHaveCount(0);

  // Copy as Markdown copies structured list text.
  await sl.getByRole("button", { name: /Copy as Markdown/ }).click();
  if (browserName === "chromium") {
    const md = await page.evaluate(() => navigator.clipboard.readText());
    expect(md).toContain("# All bookmarks");
    expect(md).toContain("Curated bookmarks from my phone");
  }

  // Send .kpin file falls back to downloadable `.kpin` JSON in browser context, omitting `license` when None.
  const downloadPromise = page.waitForEvent("download");
  await sl.getByRole("button", { name: /Send \.kpin file/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.kpin$/);
  const downloadedPath = await download.path();
  expect(downloadedPath).toBeTruthy();
  const json = JSON.parse(readFileSync(downloadedPath!, "utf8")) as { format: string; app: string; kind: string; title: string; license?: string; author?: { name?: string } };
  expect(json.format).toBe("koona");
  expect(json.app).toBe("pin");
  expect(json.kind).toBe("list");
  expect(json.title).toBe("All bookmarks");
  expect(json.author?.name).toBe("Andme");
  expect(json.license).toBeUndefined();

  await systemBack(page);
  await expect(sl).toHaveCount(0);

  // Narrowing Library to a collection scopes ShareListSheet to that collection and preserves saved "" license.
  await topScreen(page).getByRole("button", { name: "Design", exact: true }).click();
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  await expect(sl).toBeVisible();
  await expect(sl.getByLabel("Title")).toHaveValue("Design");
  await expect(sl.locator(".ph-sheet-head")).toContainText("All rights reserved");
  await systemBack(page);

  // FeedMenuSheet can also share an individual feed as a `.kpin` list.
  await navPill(page).getByRole("button", { name: "Feeds" }).click();
  const feedChip = topScreen(page).locator(".fd-chip[data-feed-uid]").first();
  await expect(feedChip).toBeVisible();
  const feedMenu = sheet(page, "feedMenu");
  await longPress(page, feedChip, feedMenu.getByRole("dialog"));
  await feedMenu.getByRole("button", { name: "Share as list…" }).click();
  await expect(sl).toBeVisible();
  await expect(sl.locator(".ph-sheet-head")).toContainText("1 item");
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await expect(sl.locator("[data-share-created]")).toBeVisible();
});

test("NewLinkSheet detects a .kpin URL and hands off to ListImportSheet ask state", async ({ page }) => {
  await openPhone(page);
  await navPill(page).getByRole("button", { name: "New link" }).click();
  const nl = sheet(page, "newLink");
  await expect(nl).toBeVisible();

  await nl.locator("input").first().fill("https://addme.dev/p/ds-2026");
  const offer = nl.locator("[data-add-list-offer]");
  await expect(offer).toBeVisible();
  await expect(offer).toContainText("addme.dev/p/ds-2026.kpin");

  await offer.getByRole("button", { name: "Import list" }).click();
  await expect(nl).toHaveCount(0);

  const li = sheet(page, "listImport");
  await expect(li).toBeVisible();
  await expect(li.getByRole("status")).toContainText("Download a list from addme.dev?");
  await expect(li.locator("[data-list-address]")).toHaveText("https://addme.dev/p/ds-2026.kpin");

  await li.locator(".ph-sheet-footer").getByRole("button", { name: "Cancel" }).click();
  await expect(li).toHaveCount(0);
});

test("ListImportSheet previews .kpin 1.1 metadata, supports subcollections, imports and opens collection", async ({ page }) => {
  await openPhone(page);
  expect(await pushOpenRequest(page, { kind: "kpin", name: "mobile-craft.kpin", text: KPIN_1_1_SAMPLE })).toBe(true);

  const li = sheet(page, "listImport");
  await expect(li).toBeVisible();
  await expect(li.locator("[data-list-head]")).toContainText("Mobile craft & reading");
  await expect(li.locator("[data-list-attribution]")).toContainText("Built for calm personal libraries.");
  await expect(li.locator("[data-list-attribution]")).toContainText("Mila");
  await expect(li.locator("[data-list-attribution]")).toContainText("From Studio index");
  await expect(li.locator("[data-list-counts]")).toContainText("2 links");
  await expect(li.locator("[data-list-item-note]")).toContainText("Read section 3 on line lengths.");

  // Sections default to tags; turning on Sections as subcollections switches the preview badge off.
  await expect(li.locator("[data-list-tag]")).toContainText("→ tag typography");
  await li.locator("[data-list-subcollections] [role='switch']").click();
  await expect(li.locator("[data-list-tag]")).toHaveCount(0);

  // Unchecking one link updates the summary line.
  await expect(li.locator(".ph-sheet-footer")).toContainText("2 links and 1 feed will be added.");
  await li.getByRole("checkbox", { name: "Opaque paper surfaces" }).click();
  await expect(li.locator(".ph-sheet-footer")).toContainText("1 link and 1 feed will be added.");

  await li.locator(".ph-sheet-footer").getByRole("button", { name: "Accept" }).click();
  await expect(li.getByRole("status")).toHaveText("List imported");
  await expect(li.locator("[data-list-report]")).toContainText("Added");

  await li.getByRole("button", { name: "Show collection" }).click();
  await expect(li).toHaveCount(0);
  await expect(topScreen(page).getByRole("button", { name: "Mobile craft & reading", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(topScreen(page)).toContainText("Optical sizing on phones");
});

test("Dark theme, data-glass=flat, Fold viewport, and textScale 2.0 pass cleanly", async ({ page }) => {
  // 1. Dark theme + data-glass="flat" (powerSave: true)
  await openPhone(page, { theme: "dark", system: { powerSave: true, lowRam: false, textScale: 1 } });
  await expect(page.locator("[data-phone]")).toHaveAttribute("data-glass", "flat");
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  const sl = sheet(page, "shareList");
  await expect(sl).toBeVisible();
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await expect(sl.locator("[data-share-created]")).toBeVisible();
  const createdFilter = await sl.locator("[data-share-created]").evaluate((el) => getComputedStyle(el).backdropFilter);
  expect(createdFilter).toBe("none");
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='shareList'] .ph-sheet-body")).toBe(true);
  await systemBack(page);

  // 2. Fold viewport (1088x821): both ShareListSheet and ListImportSheet fit cleanly
  await page.setViewportSize(FOLD);
  await waitForAnimations(page);
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  await expect(sl).toBeVisible();
  await sl.getByRole("button", { name: "Description and author" }).click();
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='shareList'] .ph-sheet-body")).toBe(true);
  await systemBack(page);
  expect(await pushOpenRequest(page, { kind: "kpin", name: "mobile-craft.kpin", text: KPIN_1_1_SAMPLE })).toBe(true);
  const li = sheet(page, "listImport");
  await expect(li).toBeVisible();
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='listImport'] .ph-sheet-body")).toBe(true);
  await systemBack(page);
  await page.setViewportSize(PHONE);

  // 3. Large text scale 2.0: ShareListSheet + ListImportSheet have 0 labelProblems and 0 horizontal overflow
  await openPhone(page, { system: { powerSave: false, lowRam: false, textScale: 2 } });
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  await expect(sl).toBeVisible();
  await sl.getByRole("button", { name: "Description and author" }).click();
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await waitForAnimations(page, sl);
  expect(await labelProblems(page)).toEqual([]);
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='shareList'] .ph-sheet-body")).toBe(true);
  await systemBack(page);

  expect(await pushOpenRequest(page, { kind: "kpin", name: "mobile-craft.kpin", text: KPIN_1_1_SAMPLE })).toBe(true);
  await expect(li).toBeVisible();
  await waitForAnimations(page, li);
  expect(await labelProblems(page)).toEqual([]);
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='listImport'] .ph-sheet-body")).toBe(true);
});
