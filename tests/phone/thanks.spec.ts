import { expect, test } from "@playwright/test";
import { catalog, text } from "../fixtures/app";
import { DUO_INNER, DUO_OUTER, FOLD, openPhone, waitForAnimations } from "./fixtures";
import { labelProblems } from "./labels";

const thanksSheet = (page: import("@playwright/test").Page) =>
  page.locator('[data-sheet-kind="thanks"]:not([data-leaving])');

test("opens strictly once on phone, copies link cleanly, and routes Support", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => ((window as unknown as { __copied?: string }).__copied = value) },
      configurable: true,
    });
    if (!localStorage.getItem("koonapin.demo.thanks")) localStorage.setItem("koonapin.demo.thanks", "on");
  });
  await openPhone(page, {
    capabilities: { purchase: "play" },
    settings: { "demo.supporter": "free" },
  });

  const sheet = thanksSheet(page);
  await expect(sheet).toBeVisible({ timeout: 5000 });
  await waitForAnimations(page);
  expect(await labelProblems(page)).toEqual([]);

  await sheet.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe("https://koona.app/pin/");

  await sheet.getByRole("button", { name: "Support", exact: true }).click();
  await expect(page.locator('[data-sheet-kind="supporter"]:not([data-leaving])')).toBeVisible();

  // Reloading never shows the one-time sheet again.
  await page.reload();
  await page.waitForTimeout(1600);
  await expect(thanksSheet(page)).toHaveCount(0);
});

test("routes Feedback on phone and hides Support when build does not sell", async ({ page }) => {
  await openPhone(page, {
    capabilities: { purchase: "none" },
    settings: { "demo.supporter": "free", "demo.thanks": "on" },
  });

  const sheet = thanksSheet(page);
  await expect(sheet).toBeVisible({ timeout: 5000 });
  await waitForAnimations(page);
  await expect(sheet.getByRole("button", { name: "Support", exact: true })).toHaveCount(0);

  await sheet.getByRole("button", { name: "Feedback", exact: true }).click();
  await expect(page.locator("dialog[open]").getByRole("heading", { level: 2 })).toHaveText("Send feedback");
});

test("App Store build hides GitHub CTA/copy, promotes Feedback to primary, and shares App Store URL", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => ((window as unknown as { __copied?: string }).__copied = value) },
      configurable: true,
    });
  });
  await openPhone(page, {
    platform: "ios",
    capabilities: { purchase: "appstore", share_intake: false },
    settings: { "demo.supporter": "free", "demo.thanks": "on" },
  });

  const sheet = thanksSheet(page);
  await expect(sheet).toBeVisible({ timeout: 5000 });
  await waitForAnimations(page);
  await expect(sheet.getByRole("button", { name: "Star on GitHub", exact: true })).toHaveCount(0);
  await expect(sheet).not.toContainText("GitHub");
  await expect(sheet).toContainText("App Store");

  await sheet.getByRole("button", { name: "Copy link", exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe(
    "https://apps.apple.com/app/id6824566988",
  );

  const feedback = sheet.getByRole("button", { name: "Feedback", exact: true });
  await expect(feedback).toBeVisible();
  await expect(feedback).toHaveAttribute("data-kind", "primary");
});

test("fits Fold, iPhone Duo, dark flat glass, and 2.0× text scale without label clipping", async ({ page }) => {
  // 2.0× text scale + dark flat glass on compact phone
  await openPhone(page, {
    capabilities: { purchase: "play" },
    system: { powerSave: true, textScale: 2.0 },
    settings: { theme: "dark", "demo.supporter": "free", "demo.thanks": "on" },
  });
  await expect(thanksSheet(page)).toBeVisible({ timeout: 5000 });
  await waitForAnimations(page);
  expect(await labelProblems(page)).toEqual([]);

  // Fold unfolded
  await openPhone(page, {
    viewport: FOLD,
    capabilities: { purchase: "play" },
    settings: { "demo.supporter": "free", "demo.thanks": "on" },
  });
  await expect(thanksSheet(page)).toBeVisible({ timeout: 5000 });
  await waitForAnimations(page);
  expect(await labelProblems(page)).toEqual([]);

  // iPhone Duo Outer & Inner
  for (const duo of [DUO_OUTER, DUO_INNER]) {
    await openPhone(page, {
      platform: "ios",
      viewport: duo.viewport,
      insets: duo.insets,
      bar: duo.bar,
      capabilities: { purchase: "appstore", share_intake: false },
      settings: { "demo.supporter": "free", "demo.thanks": "on" },
    });
    await expect(thanksSheet(page)).toBeVisible({ timeout: 5000 });
    await waitForAnimations(page);
    expect(await labelProblems(page)).toEqual([]);
  }
});

for (const code of ["de", "ru", "fr", "pl"]) {
  test(`${code}: phone thanks sheet labels fit without clipping`, { tag: "@languages" }, async ({ page }) => {
    const t = (key: string) => text(catalog(code), key);
    await openPhone(page, {
      capabilities: { purchase: "play" },
      settings: { language: code, "demo.supporter": "free", "demo.thanks": "on" },
    });
    const sheet = thanksSheet(page);
    await expect(sheet).toBeVisible({ timeout: 5000 });
    await waitForAnimations(page);
    await expect(sheet.getByRole("heading", { level: 2 })).toHaveText(t("thanks.heading"));
    expect(await labelProblems(page)).toEqual([]);
  });
}
