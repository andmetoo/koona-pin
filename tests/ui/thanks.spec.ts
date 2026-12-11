import { expect, test } from "@playwright/test";
import { catalog, text } from "../fixtures/app";

const settled = (locator: ReturnType<import("@playwright/test").Page["locator"]>) =>
  locator.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => {}));

test("opens once when eligible, copies link without width shift, and routes actions", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript(() => {
    localStorage.removeItem("koonapin.demo.v4");
    localStorage.setItem("koonapin.language", "en");
    localStorage.setItem("koonapin.demo.supporter", "free");
    if (!localStorage.getItem("koonapin.demo.thanks")) localStorage.setItem("koonapin.demo.thanks", "on");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => ((window as unknown as { __copied?: string }).__copied = value) },
      configurable: true,
    });
  });

  await page.goto("/");
  const dialog = page.locator("dialog[data-thanks-dialog][open]");
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await settled(dialog);

  // Unsolicited open focuses the dialog container (not an external CTA or Close ring).
  await expect(dialog).toBeFocused();

  // Copy link swaps to Copied with zero layout jump on button or dialog.
  const copyBtn = dialog.getByRole("button", { name: "Copy link", exact: true });
  const beforeDialog = await dialog.boundingBox();
  const beforeBtn = await copyBtn.boundingBox();
  await copyBtn.click();
  await expect(dialog.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  const afterDialog = await dialog.boundingBox();
  const afterBtn = await dialog.getByRole("button", { name: "Copied", exact: true }).boundingBox();
  expect(Math.round(afterDialog!.height)).toBe(Math.round(beforeDialog!.height));
  expect(Math.round(afterBtn!.width)).toBe(Math.round(beforeBtn!.width));
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe("https://koona.app/pin/");

  // Support button is visible for free users and opens SupporterDialog.
  await dialog.getByRole("button", { name: "Support", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("dialog[open]").getByRole("heading", { level: 2 })).toHaveText("Support Koona Pin");
  await page.keyboard.press("Escape");

  // Reloading never shows the one-time dialog again.
  await page.reload();
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await page.waitForTimeout(1600);
  await expect(page.locator("dialog[data-thanks-dialog][open]")).toHaveCount(0);
});

test("hides Supporter button for active Supporters and routes Feedback to built-in dialog", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript(() => {
    localStorage.removeItem("koonapin.demo.v4");
    localStorage.setItem("koonapin.language", "en");
    localStorage.setItem("koonapin.demo.supporter", "lifetime");
    localStorage.setItem("koonapin.demo.thanks", "on");
  });

  await page.goto("/");
  const dialog = page.locator("dialog[data-thanks-dialog][open]");
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await expect(dialog.getByRole("button", { name: "Support", exact: true })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Feedback", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("dialog[open]").getByRole("heading", { level: 2 })).toHaveText("Send feedback");
});

test("waits while search input is focused and opens cleanly once idle in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript(() => {
    localStorage.removeItem("koonapin.demo.v4");
    localStorage.setItem("koonapin.language", "en");
    localStorage.setItem("koonapin.theme", "dark");
    localStorage.setItem("koonapin.demo.supporter", "free");
    if (!localStorage.getItem("koonapin.demo.thanks")) localStorage.setItem("koonapin.demo.thanks", "on");
  });

  await page.goto("/");
  const search = page.locator("input[placeholder]").first();
  await expect(search).toBeVisible();
  await search.focus();
  await page.waitForTimeout(1600);
  await expect(page.locator("dialog[data-thanks-dialog][open]")).toHaveCount(0);

  // Blur search so the idle retry fires and opens the dialog cleanly.
  await search.evaluate((el) => (el as HTMLElement).blur());
  const dialog = page.locator("dialog[data-thanks-dialog][open]");
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

for (const code of ["en", "de", "ru", "fr", "pl"]) {
  test(`${code}: thanks dialog fits 800×550 without clipping or overflow`, { tag: "@languages" }, async ({ page }) => {
    const t = (key: string) => text(catalog(code), key);
    await page.setViewportSize({ width: 800, height: 550 });
    await page.addInitScript((lang) => {
      localStorage.removeItem("koonapin.demo.v4");
      localStorage.setItem("koonapin.language", lang);
      localStorage.setItem("koonapin.demo.supporter", "free");
      localStorage.setItem("koonapin.demo.thanks", "on");
    }, code);

    await page.goto("/");
    const dialog = page.locator("dialog[data-thanks-dialog][open]");
    await expect(dialog).toBeVisible({ timeout: 5000 });
    await settled(dialog);
    await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(t("thanks.heading"));

    const overflow = await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const buttons = [...el.querySelectorAll<HTMLButtonElement>("button")];
      const bad = buttons
        .filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > rect.right + 1)
        .map((b) => b.textContent?.trim() || b.getAttribute("aria-label"));
      return {
        dialogOverflowsViewport: rect.width > window.innerWidth || rect.height > window.innerHeight,
        horizontalScroll: el.scrollWidth > el.clientWidth + 1,
        badButtons: bad,
      };
    });
    expect(overflow).toEqual({
      dialogOverflowsViewport: false,
      horizontalScroll: false,
      badButtons: [],
    });
  });
}
