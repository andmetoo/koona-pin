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
  await openPhone(page, { settings: { "demo.supporter": "free" }, system: { powerSave: false, lowRam: false, textScale: 2 } });
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  await expect(sl).toBeVisible();
  // Verify Phase 2 3-tier segmented control + calm Supporter info card (no red error).
  await sl.getByRole("radio", { name: "Author" }).click();
  await expect(sl.locator("[data-share-supporter-info]")).toBeVisible();
  await expect(sl.locator(".sl-error")).toHaveCount(0);
  await expect(sl.getByRole("button", { name: /Create addme\.dev link/ })).toBeDisabled();

  // Switch back to Link only BEFORE excluding all bookmarks so disabled checks genuinely prove itemCount === 0 gating.
  await sl.getByRole("radio", { name: "Link only" }).click();
  await expect(sl.getByRole("button", { name: /Create addme\.dev link/ })).toBeEnabled();

  await sl.getByRole("button", { name: "Customize links & comments" }).click();
  const customizer = sl.locator("[data-share-customize]");
  await expect(customizer).toBeVisible();
  // Excluding all bookmarks must NOT unmount the customizer (P0 regression) and disables all 3 footer actions.
  const toggles = customizer.locator("[role='switch']");
  const toggleCount = await toggles.count();
  for (let i = 0; i < toggleCount; i++) {
    await toggles.nth(i).click();
  }
  await expect(customizer).toBeVisible();
  await expect(sl).toContainText("Select at least one link to share.");
  await expect(sl.getByRole("button", { name: /Create addme\.dev link/ })).toBeDisabled();
  await expect(sl.getByRole("button", { name: /Send \.kpin file/ })).toBeDisabled();
  await expect(sl.getByRole("button", { name: /Copy as Markdown/ })).toBeDisabled();

  // Re-enable first bookmark, add curator comment & author link, and verify created card at textScale 2.0.
  await toggles.first().click();
  await customizer.getByLabel("Curator comment").first().fill("Great read on mobile.");
  await sl.getByRole("button", { name: "Description and author" }).click();
  await sl.getByRole("button", { name: "+ Add link" }).click();
  await sl.getByLabel("Label").fill("GitHub");
  await sl.getByLabel("Author link URL").fill("https://github.com/koona");
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await expect(sl.locator("[data-share-created]")).toBeVisible();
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

test("Phone EditSheet description persistence, ShareListSheet curator notes export, and inline addme.dev OTP flow", async ({ page }) => {
  await openPhone(page);

  // 1. Edit a bookmark's Description in EditSheet and verify it persists on reopen.
  const firstRow = topScreen(page).locator(".lib-row").first();
  await expect(firstRow).toBeVisible();
  const bmMenu = sheet(page, "bookmarkMenu");
  await longPress(page, firstRow, bmMenu.getByRole("dialog"));
  await bmMenu.getByRole("button", { name: "Edit" }).click();
  const editSheet = sheet(page, "edit");
  await expect(editSheet).toBeVisible();
  await editSheet.getByLabel("Description").fill("Mobile edited description.");
  await editSheet.getByRole("button", { name: "Save" }).click();
  await expect(editSheet).toHaveCount(0);

  await longPress(page, firstRow, bmMenu.getByRole("dialog"));
  await bmMenu.getByRole("button", { name: "Edit" }).click();
  await expect(editSheet.getByLabel("Description")).toHaveValue("Mobile edited description.");
  await systemBack(page);
  await expect(editSheet).toHaveCount(0);

  // 2. ShareListSheet: exclude first link, add curator comment on second, verify exported .kpin JSON.
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  const sl = sheet(page, "shareList");
  await expect(sl).toBeVisible();
  await sl.getByRole("button", { name: "Customize links & comments" }).click();
  const customizer = sl.locator("[data-share-customize]");
  const firstTitle = (await customizer.locator(".sl-custom-title").first().textContent())?.trim() ?? "";
  await customizer.locator("[role='switch']").first().click();
  await customizer.getByLabel("Curator comment").first().fill("Phone curator highlight.");

  const downloadPromise = page.waitForEvent("download");
  await sl.getByRole("button", { name: /Send \.kpin file/ }).click();
  const download = await downloadPromise;
  const exported = JSON.parse(readFileSync((await download.path())!, "utf8")) as {
    items: { title?: string; note?: string }[];
  };
  expect(exported.items.some((i) => i.title === firstTitle)).toBe(false);
  expect(exported.items.some((i) => i.note === "Phone curator highlight.")).toBe(true);

  // 3. Inline addme.dev OTP flow on publish_auth_required, Back dismissal, auto-publish, and sign out.
  await page.evaluate(async () => {
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const { CommandError } = await import("/src/services/errors.ts");
    let authed = false;
    bundleApi.getAuthStatus = async () =>
      authed
        ? { signed_in: true, email: "mobile@example.com", source: "addme", is_supporter: false }
        : { signed_in: false, email: null, source: "none", is_supporter: false };
    bundleApi.publish = async (_text, visibility = "unlisted") => {
      if (visibility === "community" && !authed) {
        throw new CommandError("invalid_request", "Sign in required", "publish_auth_required");
      }
      return {
        id: "mob-comm-1",
        url: "https://addme.dev/p/mob-comm-1",
        kpin_url: "https://addme.dev/p/mob-comm-1.kpin",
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

  await sl.getByRole("radio", { name: "Public catalog" }).click();
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  const otpBox = sl.locator("[data-share-addme-auth]");
  await expect(otpBox).toBeVisible();

  // Back dismisses only the OTP box, keeping ShareListSheet open.
  await systemBack(page);
  await expect(otpBox).toHaveCount(0);
  await expect(sl).toBeVisible();

  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await expect(otpBox).toBeVisible();
  await otpBox.getByLabel("Email address").fill("mobile@example.com");
  await otpBox.getByRole("button", { name: "Send code" }).click();
  await expect(otpBox.getByLabel("6-digit code")).toBeVisible();
  await otpBox.getByLabel("6-digit code").fill("654321");
  await otpBox.getByRole("button", { name: "Verify & publish" }).click();

  await expect(otpBox).toHaveCount(0);
  await expect(sl.locator("[data-share-created]")).toContainText("https://addme.dev/p/mob-comm-1");
  await expect(sl).toContainText("mobile@example.com");
  await sl.getByRole("button", { name: "Sign out" }).click();
  await expect(sl).not.toContainText("mobile@example.com");
});

test("Phone Phase 3: 2-tab Share | My lists, local draft reopen/delete, published Edit + Update link, dark flat glass, and textScale 2.0", async ({ page }) => {
  await openPhone(page, { theme: "dark", system: { powerSave: true, lowRam: false, textScale: 1 } });

  // Seed one local draft (with personal note + custom curator note) and mock update tracking.
  await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    const { bundleApi } = await import("/src/services/bundleApi.ts");
    const items = (await api.getBookmarks({}, { limit: 10 })).items;
    await api.updateBookmark(items[0].id, { notes: "Private phone personal note." });
    await bundleApi.saveDraft({
      id: "phone-draft-1",
      title: "Saved Phone Draft",
      item_count: 1,
      model_json: JSON.stringify({
        v: 1,
        title: "Saved Phone Draft",
        titleEdited: true,
        description: "Draft description",
        icon: "",
        author: "",
        authorUrl: "",
        authorBio: "",
        authorLinks: [],
        homepage: "",
        license: "CC-BY-4.0",
        sections: [{ origin: { kind: "links" }, name: "Links", items: [{ kind: "bookmark", id: items[0].id, useNote: true, customNote: "Old curator note" }] }],
      }),
      editing_id: null,
      is_active: true,
      updated_at: "",
    });
    const updates: { id: string; title: string }[] = [];
    (window as unknown as { phoneP3Updates: typeof updates }).phoneP3Updates = updates;
    const origUpdate = bundleApi.update.bind(bundleApi);
    bundleApi.update = async (id, text, visibility) => {
      const parsed = JSON.parse(text) as { title?: string };
      updates.push({ id, title: parsed.title ?? "" });
      return origUpdate(id, text, visibility);
    };
  });

  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  const sl = sheet(page, "shareList");
  await expect(sl).toBeVisible();

  // Publish a Community list from Share tab.
  await sl.getByRole("radio", { name: "Public catalog" }).click();
  await sl.getByRole("button", { name: /Create addme\.dev link/ }).click();
  await expect(sl.locator("[data-share-created]")).toBeVisible();

  // Switch to My lists tab -> verify opaque paper cards (no backdrop-filter) for both draft and published list.
  await sl.getByRole("radio", { name: /^My lists/ }).click();
  const myLists = sl.locator("[data-share-my-lists]");
  await expect(myLists).toBeVisible();
  const draftCard = myLists.locator("[data-share-draft-id='phone-draft-1']");
  const pubCard = myLists.locator("[data-share-published-id='all-bookmarks']");
  await expect(draftCard).toBeVisible();
  await expect(pubCard).toBeVisible();
  expect(await pubCard.evaluate((el) => getComputedStyle(el).backdropFilter)).toBe("none");

  // Open local draft into Share tab, clear custom curator note AND toggle Include personal notes OFF -> verify no note leaks in export!
  await draftCard.getByRole("button", { name: "Open" }).click();
  await expect(sl.getByLabel("Title")).toHaveValue("Saved Phone Draft");
  await sl.getByRole("button", { name: "Customize links & comments" }).click();
  await sl.locator("[data-share-customize]").getByLabel("Curator comment").first().fill("");
  const notesSwitch = sl.getByRole("switch", { name: "Include my notes" });
  await expect(notesSwitch).toBeChecked();
  await notesSwitch.click();
  await expect(notesSwitch).not.toBeChecked();
  const downloadPromise = page.waitForEvent("download");
  await sl.getByRole("button", { name: /Send \.kpin file/ }).click();
  const exportedDraft = JSON.parse(readFileSync((await (await downloadPromise).path())!, "utf8")) as { items: { note?: string }[] };
  expect(exportedDraft.items[0]?.note).toBeUndefined();

  await sl.getByRole("radio", { name: /^My lists/ }).click();
  await draftCard.getByRole("button", { name: "Delete draft" }).click();
  await expect(draftCard).toHaveCount(0);

  // Reopen published list via Edit -> editing banner + Update link -> update in place -> delete published list.
  await pubCard.getByRole("button", { name: "Edit" }).click();
  await expect(sl.locator("[data-share-editing]")).toBeVisible();
  await sl.getByLabel("Title").fill("All bookmarks v2");
  await sl.getByRole("button", { name: "Update link" }).click();
  await expect(sl.locator("[data-share-created]")).toBeVisible();
  const updates = await page.evaluate(() => (window as unknown as { phoneP3Updates: { id: string; title: string }[] }).phoneP3Updates);
  expect(updates).toEqual([{ id: "all-bookmarks", title: "All bookmarks v2" }]);

  // Verify My lists + editing banner at textScale 2.0 (0 labelProblems, 0 horizontal overflow), then delete published list.
  await openPhone(page, { system: { powerSave: false, lowRam: false, textScale: 2 } });
  await topScreen(page).getByRole("button", { name: "Share as list" }).click();
  await expect(sl).toBeVisible();
  await sl.getByRole("radio", { name: /^My lists/ }).click();
  await expect(myLists).toBeVisible();
  await waitForAnimations(page, sl);
  expect(await labelProblems(page)).toEqual([]);
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='shareList'] .ph-sheet-body")).toBe(true);
  await pubCard.getByRole("button", { name: "Edit" }).click();
  await expect(sl.locator("[data-share-editing]")).toBeVisible();
  await waitForAnimations(page, sl);
  expect(await labelProblems(page)).toEqual([]);
  expect(await noHorizontalOverflow(page, "[data-sheet-kind='shareList'] .ph-sheet-body")).toBe(true);
  await sl.getByRole("radio", { name: /^My lists/ }).click();
  await pubCard.getByRole("button", { name: "Delete link" }).click();
  await expect(pubCard).toHaveCount(0);
});
