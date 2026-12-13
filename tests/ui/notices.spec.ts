import { expect, test } from "@playwright/test";

// «Licenses» on a Mac (capabilities.in_app_notices): the list the app carries, not the website.
test("Licenses lists what the app is built with, inside the app", async ({ page }) => {
  await page.addInitScript(() => {
    (window as { __KOONA__?: unknown }).__KOONA__ = {
      platform: "desktop",
      capabilities: { file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "store", browser_capture: true, mcp: true, quit: true, folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "paddle", in_app_notices: true },
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator('section[data-settings-group="support"] h2 button').click();
  await page.locator('section[data-settings-group="support"]').getByRole("button", { name: "Open", exact: true }).last().click();
  const dialog = page.getByRole("dialog", { name: "Licenses" });
  const height = async () => (await dialog.boundingBox())!.height;
  // An MPL-2.0 package: its text and where its source is.
  const row = dialog.getByRole("button", { name: /^cssparser / });
  await expect(row).toBeVisible();
  const before = await height();
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(dialog).toContainText("https://crates.io/api/v1/crates/cssparser/");
  await expect(dialog).toContainText("Mozilla Public License Version 2.0");
  expect(await height()).toBeCloseTo(before, 0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
