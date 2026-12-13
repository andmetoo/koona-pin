import { expect, test, type Page } from "@playwright/test";
import { openApp } from "../fixtures/app";

// A Mac (`capabilities.menu_bar`): the menu bar icon is the person's choice, off in a new library;
// the words say «menu bar» and «Open at login»; a closed window leaves the app in the Dock.
const macBuild = {
  platform: "desktop",
  capabilities: { file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "self", browser_capture: true, mcp: true, quit: true, folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "paddle" },
};
const macWindow = JSON.stringify({ native_frame: true, linux: false, left: [], right: [], tray: false, appimage: false });

async function openMac(page: Page, settings: Record<string, string | null> = {}) {
  await page.addInitScript((info) => {
    (window as { __KOONA__?: unknown }).__KOONA__ = info;
  }, macBuild);
  await openApp(page, { settings: { "demo.desktop": macWindow, "demo.menuBarIcon": null, ...settings } });
}

test("Settings on a Mac: Open at login, the menu bar icon off until turned on, and “keep in the menu bar” only with it", async ({ page }) => {
  await openMac(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const general = page.locator('section[data-settings-group="general"]');
  // The Mac's own words, none of the other desktops'.
  await expect(general.getByRole("switch", { name: "Open at login" })).not.toBeChecked();
  await expect(general.getByRole("switch", { name: "Start with the system" })).toHaveCount(0);
  await expect(general).toContainText("Opens in the Dock, without a window");
  await expect(general).not.toContainText("tray");

  // Off in a new library, and nothing to keep the app in.
  const icon = general.getByRole("switch", { name: "Show Koona Pin in the menu bar" });
  await expect(icon).not.toBeChecked();
  const keep = general.getByRole("switch", { name: "Keep the app in the menu bar when the window is closed" });
  await expect(keep).toHaveCount(0);

  await icon.click();
  await expect(icon).toBeChecked();
  await expect(keep).toBeChecked();
  await expect(general).toContainText("Opens in the menu bar, without a window");
  await expect(general).toContainText("Quit completely from the Koona Pin menu bar icon");

  // Kept, as app_settings keeps it.
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(icon).toBeChecked();
  await icon.click();
  await expect(icon).not.toBeChecked();
  await expect(keep).toHaveCount(0);
});

test("the other desktops keep their tray words and get no menu bar switch", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const general = page.locator('section[data-settings-group="general"]');
  await expect(general.getByRole("switch", { name: "Start with the system" })).toBeVisible();
  await expect(general.getByRole("switch", { name: "Keep the app in the tray when the window is closed" })).toBeChecked();
  await expect(general.getByRole("switch", { name: "Show Koona Pin in the menu bar" })).toHaveCount(0);
  await expect(general.getByRole("switch", { name: "Open at login" })).toHaveCount(0);
});

test("the first close on a Mac explains that the app stays in the Dock, or in the menu bar with the icon", async ({ page }) => {
  await openMac(page);
  await page.evaluate(() => window.dispatchEvent(new Event("koonapin:demo-close")));
  const dialog = page.getByRole("dialog", { name: "Koona Pin keeps running" });
  await expect(dialog).toContainText("it stays in the Dock");
  await expect(dialog).toContainText("click Koona Pin in the Dock.");
  await expect(dialog).toContainText("or choose Quit in Settings.");
  // Linux's advice is not a Mac's.
  await expect(dialog).not.toContainText("AppIndicator");
  await expect(dialog).not.toContainText("tray");
  await expect(dialog.getByRole("button", { name: "Quit" })).toBeVisible();
  await dialog.getByRole("button", { name: "Hide window" }).click();
  await expect(dialog).toHaveCount(0);

  await openMac(page, { "demo.menuBarIcon": "true" });
  await page.evaluate(() => window.dispatchEvent(new Event("koonapin:demo-close")));
  await expect(dialog).toContainText("it stays in the menu bar");
  await expect(dialog).toContainText("use its menu bar icon");
});

test("Connect browser on a Mac without the menu bar icon says the closed app starts in the background", async ({ page }) => {
  await openMac(page);
  await page.getByRole("button", { name: "Connect browser" }).click();
  // The Mac's own wording of the step (the toolbar's button), without the menu bar.
  const dialog = page.getByRole("dialog", { name: "Connect browser" });
  await expect(dialog.getByText("Click the button on any page. If Koona Pin is closed, it starts in the background and saves the link.").first()).toBeVisible();
  await expect(dialog).not.toContainText("menu bar");
});
