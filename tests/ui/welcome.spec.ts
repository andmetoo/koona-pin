import { expect, test, type Page } from "@playwright/test";
import { openApp, settingsGroup } from "../fixtures/app";

// The first run's welcome: once on a new library, again from Settings; it only tells.
const build = (over: Record<string, unknown> = {}) => ({
  platform: "desktop",
  capabilities: {
    file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "self", browser_capture: true, mcp: true, quit: true,
    folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "paddle", in_app_notices: true, app_store: false, ...over,
  },
});
const macWindow = JSON.stringify({ native_frame: true, linux: false, left: [], right: [], tray: false, appimage: false });
const store = { updates: "store", mcp: false, folder_picker: false, purchase: "appstore", app_store: true };

/** A new library (`welcome_seen` is `0`) unless `seen`. */
async function open(page: Page, over: Record<string, unknown> = {}, seen = false) {
  await page.addInitScript((info) => {
    (window as { __KOONA__?: unknown }).__KOONA__ = info;
  }, build(over));
  await openApp(page, { settings: { "demo.desktop": macWindow, "demo.menuBarIcon": null, "demo.welcome": seen ? null : "new" } });
}
const welcome = (page: Page) => page.getByRole("dialog", { name: "Welcome to Koona Pin" });
const box = async (page: Page, name: string) => (await welcome(page).getByRole("button", { name, exact: true }).boundingBox())!;

test("a new library opens the welcome once: four steps, the buttons in place, nothing switched on", async ({ page }) => {
  await open(page);
  const dialog = welcome(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "A calm place for your links" })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Step 1 of 4" })).toBeVisible();
  const next = dialog.getByRole("button", { name: "Continue" });
  await expect(next).toBeFocused();
  // No way back from the first step, and its place is kept for the later ones.
  await expect(dialog.getByRole("button", { name: "Back" })).toHaveCount(0);
  // Measured once the dialog has finished opening.
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const [size, place] = [(await dialog.boundingBox())!, await box(page, "Continue")];

  await next.click();
  await expect(dialog.getByRole("heading", { name: "Getting links in, and finding them" })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Step 2 of 4" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading", { name: "Save from your browser" })).toBeVisible();
  await expect(dialog).toContainText("Install it from your browser’s extension store");
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByRole("img", { name: "Step 2 of 4" })).toBeVisible();
  await next.click();
  await next.click();

  // The last step tells what may be asked later, in a Mac's words, and asks for nothing.
  await expect(dialog.getByRole("heading", { name: "What Koona Pin may ask for later" })).toBeVisible();
  await expect(dialog).toContainText("Open at login");
  await expect(dialog).toContainText("check for updates");
  await expect(dialog.getByRole("button")).toHaveText(["", "Back", "Start"]);
  // Every step has the first one's size, and the main button never moved.
  expect((await dialog.boundingBox())!).toEqual(size);
  expect(await box(page, "Start")).toEqual(place);

  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog).toHaveCount(0);
  // Nothing was switched on along the way.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const general = page.locator('section[data-settings-group="general"]');
  await expect(general.getByRole("switch", { name: "Open at login" })).not.toBeChecked();
  await expect(general.getByRole("switch", { name: "Show Koona Pin in the menu bar" })).not.toBeChecked();

  // Once: the next start has no welcome.
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
});

test("Esc is the way to skip, and it counts as seen", async ({ page }) => {
  await open(page);
  await expect(welcome(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(welcome(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
});

test("a library that was there gets no welcome, and Settings shows it again", async ({ page }) => {
  await open(page, {}, true);
  await expect(welcome(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const support = await settingsGroup(page, "support");
  await support.getByRole("button", { name: "Show", exact: true }).click();
  await expect(welcome(page).getByRole("heading", { name: "A calm place for your links" })).toBeVisible();
});

test("the Mac App Store build: Safari alone, and no word of updates", async ({ page }) => {
  await open(page, store);
  const dialog = welcome(page);
  const next = dialog.getByRole("button", { name: "Continue" });
  await next.click();
  await next.click();
  await expect(dialog).toContainText("The Safari extension");
  await expect(dialog).not.toContainText("extension store");
  await next.click();
  await expect(dialog.getByRole("img", { name: "Step 4 of 4" })).toBeVisible();
  await expect(dialog).not.toContainText("updates");
});

test("a build without browser capture has three steps and no browser rows", async ({ page }) => {
  await open(page, { browser_capture: false, mcp: false });
  const dialog = welcome(page);
  await expect(dialog.getByRole("img", { name: "Step 1 of 3" })).toBeVisible();
  const next = dialog.getByRole("button", { name: "Continue" });
  await next.click();
  await next.click();
  await expect(dialog.getByRole("heading", { name: "What Koona Pin may ask for later" })).toBeVisible();
  await expect(dialog).not.toContainText("Your browser");
  await expect(dialog).not.toContainText("extension");
});

test("Back to the first step leaves the focus on the button that stays", async ({ page }) => {
  await open(page);
  const dialog = welcome(page);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("button", { name: "Back" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("img", { name: "Step 1 of 4" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("img", { name: "Step 2 of 4" })).toBeVisible();
});

test("a desktop without a tray reads “in the background”, as its Settings do", async ({ page }) => {
  await page.addInitScript((info) => {
    (window as { __KOONA__?: unknown }).__KOONA__ = info;
  }, build({ menu_bar: false }));
  const window = JSON.stringify({ native_frame: false, linux: true, left: [], right: [], tray: false, appimage: false });
  await openApp(page, { settings: { "demo.desktop": window, "demo.welcome": "new" } });
  const dialog = welcome(page);
  const next = dialog.getByRole("button", { name: "Continue" });
  await next.click();
  await next.click();
  await next.click();
  await expect(dialog).toContainText("keeps running in the background");
  await expect(dialog).not.toContainText("tray");
});

test("the Mac App Store build's Settings: what is new opens the store's page, and «How to connect…» for its one browser", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("koonapin.demo.capture", "connected"));
  await open(page, store, true);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const general = page.locator('section[data-settings-group="general"]');
  await expect(general).toContainText("Koona Pin");
  // The store's page, not the site's changelog (which speaks of the other systems' builds).
  await page.evaluate(() => {
    (window as { opened?: string[] }).opened = [];
    window.open = (url) => ((window as { opened?: string[] }).opened!.push(String(url)), null);
  });
  await expect(general.getByRole("button", { name: /Changelog/ })).toHaveCount(0);
  await general.getByRole("button", { name: /App Store/ }).click();
  await expect.poll(() => page.evaluate(() => (window as { opened?: string[] }).opened)).toEqual(["https://apps.apple.com/app/id6824566988"]);
  const connections = await settingsGroup(page, "connections");
  await expect(connections.getByRole("button", { name: "How to connect…" })).toBeVisible();
  await expect(connections.getByRole("button", { name: "Connect another browser" })).toHaveCount(0);
});
