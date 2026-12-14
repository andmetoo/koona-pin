import { test, expect } from "@playwright/test";

// «Connect browser» in the Mac App Store build (`capabilities.app_store`): Safari is the one browser
// (`connectTabs`), so the dialog has no switcher of one option, and its «Help ↗» keeps the arrow on the
// line of its word. Each theme is also kept as a picture.

const MAC_STORE = {
  file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "store", browser_capture: true, mcp: false, quit: true,
  folder_picker: false, share_intake: false, haptics: false, icon_service: true, purchase: "appstore", app_store: true, in_app_notices: true,
};

for (const theme of ["light", "dark"]) {
  test(`the Mac App Store's Connect browser has Safari alone, ${theme}`, async ({ page }, info) => {
    await page.addInitScript(
      ({ capabilities, theme }) => {
        (window as { __KOONA__?: unknown }).__KOONA__ = { platform: "desktop", capabilities };
        if (sessionStorage.getItem("connect-store")) return;
        sessionStorage.setItem("connect-store", "1");
        localStorage.clear();
        localStorage.setItem("koonapin.theme", theme);
      },
      { capabilities: MAC_STORE, theme },
    );
    await page.goto("/");
    await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    await page.getByRole("button", { name: "Connect browser" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect browser" });
    await expect(dialog).toBeVisible();
    // Safari's steps, and no «Browser» switcher with one option in it.
    await expect(dialog).toContainText("In Safari, open Settings");
    await expect(dialog.getByRole("radiogroup")).toHaveCount(0);
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    // «Help ↗» on one line: one box, no taller than a line of its text.
    const help = dialog.getByRole("button", { name: "Help ↗" });
    const lines = await help.evaluate((el) => ({ boxes: el.getClientRects().length, height: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) }));
    expect(lines.boxes).toBe(1);
    expect(lines.height).toBeLessThanOrEqual(lines.line + 1);

    const file = info.outputPath(`connect-appstore-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await info.attach(`connect-appstore-${theme}`, { path: file, contentType: "image/png" });
  });
}
