import { test, expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { catalog, failOnce, settingsGroup, text } from "../fixtures/app";

// iCloud sync in the Mac App Store build (`capabilities.icloud_sync`): the choice between iCloud
// and the relay, turning it on (a library of the account to join, or a new one), the overview with
// every pause and notice, turning it off with the iCloud copy kept or deleted, the Supporter
// panel's optional email and the note after a restore. Over the demo's iCloud
// (`koonapin.demo.icloud`, `koonapin.demo.icloudFail`, src/services/demo.ts). Each state is also
// kept as a picture, light and dark; `ICLOUD_SHOTS` names a folder to collect them in.

const MAC_STORE = {
  file_manager: true, tray: true, menu_bar: true, autostart: true, updates: "store", browser_capture: true, mcp: false, quit: true,
  folder_picker: true, share_intake: false, haptics: false, icon_service: true, purchase: "appstore", app_store: true, in_app_notices: true,
  icloud_sync: true,
};

type Open = { supporter?: string; theme?: string; language?: string; capabilities?: Record<string, unknown>; viewport?: { width: number; height: number } };

/** The demo as the Mac App Store build, with these `koonapin.demo.*` switches. */
async function openStore(page: Page, demo: Record<string, string> = {}, { supporter = "free", theme = "light", language, capabilities = {}, viewport }: Open = {}) {
  if (viewport) await page.setViewportSize(viewport);
  await page.addInitScript(
    ({ capabilities, demo, supporter, theme, language }) => {
      (window as { __KOONA__?: unknown }).__KOONA__ = { platform: "desktop", capabilities };
      if (sessionStorage.getItem("icloud-spec")) return;
      sessionStorage.setItem("icloud-spec", "1");
      localStorage.clear();
      localStorage.setItem("koonapin.theme", theme);
      if (language) localStorage.setItem("koonapin.language", language);
      localStorage.setItem("koonapin.demo.supporter", supporter);
      for (const [key, value] of Object.entries(demo)) localStorage.setItem(`koonapin.demo.${key}`, value);
    },
    { capabilities: { ...MAC_STORE, ...capabilities }, demo, supporter, theme, language },
  );
  await page.goto("/");
  await expect(page.locator("[data-bookmark-id]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** The App Store purchase alone: Supporter by StoreKit, no account, no plan here. */
const OWNER = { storeEntitled: "on" };

/** Settings → Sync and backups → the Sync row's button: the Sync dialog, as a person opens it. */
async function openSync(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Settings" }).first().click();
  const group = await settingsGroup(page, "backups");
  await group.locator("[data-sync-settings] button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("[data-icloud-view], [data-sync-view]").first()).toBeVisible();
  return dialog;
}

const view = (dialog: Locator) => dialog.locator("[data-icloud-view]");
const dialogHeight = async (page: Page) => Math.round((await page.locator("dialog[open]").last().boundingBox())!.height);

/** The state as a picture, light then dark, attached to the report. */
async function shoot(page: Page, info: TestInfo, name: string) {
  const folder = process.env.ICLOUD_SHOTS;
  if (folder) mkdirSync(folder, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    const file = folder ? path.join(folder, `desktop-${name}-${theme}.png`) : info.outputPath(`${name}-${theme}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    await info.attach(`${name}-${theme}`, { path: file, contentType: "image/png" });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
}

test("without the capability nothing changes: the relay's dialog, no iCloud anywhere", async ({ page }) => {
  await openStore(page, { sync: "on" }, { supporter: "supporter", capabilities: { icloud_sync: false } });
  const dialog = await openSync(page);
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "overview");
  await expect(dialog.locator("[data-icloud-view]")).toHaveCount(0);
  await expect(page.getByText("iCloud")).toHaveCount(0);
});

test("the choice: iCloud with no account, or the relay, which asks the App Store's owner for an email first", async ({ page }, info) => {
  await openStore(page, OWNER);
  // The App Store purchase alone has sync: the row offers to set it up.
  await page.getByRole("button", { name: "Settings" }).first().click();
  const group = await settingsGroup(page, "backups");
  await expect(group.locator('[data-sync-settings="supporter"]')).toContainText("Off · iCloud on your Apple devices, or Koona relay everywhere");
  await group.locator("[data-sync-settings]").getByRole("button", { name: "Set up…" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync" });
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "mode");
  const icloud = dialog.getByRole("radio", { name: /^iCloud/ });
  const relay = dialog.getByRole("radio", { name: /Koona relay/ });
  await expect(icloud).toHaveAttribute("aria-checked", "true");
  await expect(icloud).toContainText("Your Apple devices. No account needed.");
  await expect(relay).toContainText("Every platform Koona Pin runs on. Needs an email account.");
  const height = await dialogHeight(page);
  await shoot(page, info, "mode");

  // The relay needs the account: said under it, and the button leads to the optional email.
  await relay.click();
  await expect(relay).toContainText("Your purchase works without an account.");
  await expect(dialog.getByRole("button", { name: "Continue" })).toHaveCount(0);
  expect(await dialogHeight(page)).toBe(height);
  await shoot(page, info, "mode-relay");
  await dialog.getByRole("button", { name: "Add email…" }).click();
  // Signed out with no purchase waiting for its email here: the email is the sign-in's.
  await expect(page.getByRole("dialog", { name: "Sign in as a Supporter" })).toBeVisible();
});

test("the choice with an account: the relay's own set-up; iCloud then refuses beside the relay, and the relay beside iCloud", async ({ page }) => {
  await openStore(page, {}, { supporter: "supporter" });
  let dialog = await openSync(page);
  await dialog.getByRole("radio", { name: /Koona relay/ }).click();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "setup");
  await dialog.getByRole("button", { name: "Turn on sync" }).click();
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "overview");
  // One sync mode a library: asked for iCloud while the relay is on, the command is refused in words.
  const refused = await page.evaluate(async () => {
    const { api } = await import("/src/services/api.ts");
    return (await api.enableIcloudSync()).refused;
  });
  expect(refused).toBe("relay_sync_on");
  // Turned off, the choice is back.
  await dialog.getByRole("button", { name: "Turn off here" }).click();
  dialog = page.getByRole("dialog", { name: "Sync" });
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "mode");
});

test("the relay's Turn on sync while iCloud sync is on says why, in words", async ({ page }) => {
  await openStore(page, { icloud: "relay_sync_on" }, { supporter: "supporter" });
  const dialog = await openSync(page);
  // Both on (files moved by hand): iCloud waits and says so, with both ways out.
  const banner = dialog.locator('[data-icloud-banner="pause:relay_sync_on"]');
  await expect(banner).toContainText("Two ways of syncing are on");
  await expect(banner.getByRole("button", { name: "Turn off iCloud sync…" })).toBeVisible();
  await banner.getByRole("button", { name: "Manage relay sync" }).click();
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "setup");
  await dialog.getByRole("button", { name: "Turn on sync" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("iCloud sync is on for this library. Turn it off first: a library syncs one way at a time.");
});

test("turning on with nothing in iCloud: at once, with the first sync shown until it finishes", async ({ page }, info) => {
  await openStore(page, OWNER);
  const dialog = await openSync(page);
  const height = await dialogHeight(page);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "overview");
  const first = dialog.locator('[data-icloud-banner="first"]');
  await expect(first).toContainText("First sync with iCloud…");
  await expect(first).toContainText("Keep Koona Pin open until it finishes.");
  await expect(first.getByRole("progressbar")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sync now" })).toBeDisabled();
  expect(await dialogHeight(page)).toBe(height);
  await expect(dialog.locator('[data-icloud-banner="synced"]')).toContainText("Synced with iCloud just now");
  await expect(dialog.getByRole("button", { name: "Sync now" })).toBeEnabled();
  await shoot(page, info, "overview-synced");
  // Settings says which sync is on.
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.locator("[data-sync-settings]")).toContainText("iCloud · synced just now");
  await expect(page.locator("[data-sync-settings]").getByRole("button", { name: "Manage…" })).toBeVisible();
});

test("the first sync as a picture", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "first" });
  const dialog = await openSync(page);
  await expect(dialog.locator('[data-icloud-row="unsent"]')).toBeVisible();
  await shoot(page, info, "overview-first");
});

test("turning on with libraries in iCloud: join the oldest first by its date, or start new; a library gone meanwhile reloads the list", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "off_two" });
  const dialog = await openSync(page);
  const height = await dialogHeight(page);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "libraries");
  const options = dialog.getByRole("radio");
  await expect(options).toHaveCount(3);
  await expect(options.nth(0)).toContainText("Join the library from Oct 12, 2026");
  await expect(dialog.locator("[data-icloud-meaning]")).toContainText("Bookmarks from both are kept");
  await expect(options.nth(1)).toContainText("Join the library from Nov 3, 2026");
  await expect(options.nth(2)).toContainText("Start a new library in iCloud");
  // Several libraries: the choice is the person's, nothing is preselected.
  for (const n of [0, 1, 2]) await expect(options.nth(n)).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("button", { name: "Join", exact: true })).toBeDisabled();
  expect(await dialogHeight(page)).toBe(height);
  await options.nth(2).click();
  await expect(dialog.locator("[data-icloud-meaning]")).toHaveText("It stays separate from what’s in iCloud now.");
  await expect(dialog.getByRole("button", { name: "Start new" })).toBeEnabled();
  await options.nth(0).click();
  await shoot(page, info, "libraries");
  await dialog.getByRole("button", { name: "Join", exact: true }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "overview");
  await expect(dialog.locator('[data-icloud-banner="synced"]')).toBeVisible();

});

test("one library in iCloud is the usual second device: joining is preselected; gone meanwhile, the list is read again", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "off_one", icloudFail: "gone" });
  const again = await openSync(page);
  await again.getByRole("button", { name: "Continue" }).click();
  await expect(again.getByRole("radio").first()).toHaveAttribute("aria-checked", "true");
  await again.getByRole("button", { name: "Join", exact: true }).click();
  await expect(again.getByRole("alert")).toHaveText("That library is no longer in iCloud.");
  await expect(view(again)).toHaveAttribute("data-icloud-view", "libraries");
  // Nothing was turned on in its place.
  expect(await page.evaluate(async () => (await (await import("/src/services/api.ts")).api.getIcloudStatus()).enabled)).toBe(false);
});

const REFUSALS: { name: string; demo: Record<string, string>; text: string }[] = [
  { name: "iCloud out of reach", demo: { ...OWNER, icloudFail: "libraries" }, text: "Couldn’t reach iCloud. Check that this device is signed in to iCloud and online, then try again." },
  { name: "offline", demo: { ...OWNER, icloudFail: "enable" }, text: "This device is offline. Connect to the internet and try again." },
  { name: "the library still opening", demo: { ...OWNER, icloudFail: "opening" }, text: "The library is still opening. Try again in a moment." },
];
for (const { name, demo, text } of REFUSALS)
  test(`turning on refused (${name}): the reason stays in the dialog`, async ({ page }, info) => {
    await openStore(page, demo);
    const dialog = await openSync(page);
    const height = await dialogHeight(page);
    await dialog.getByRole("button", { name: "Continue" }).click();
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText(text);
    await expect(view(dialog)).toHaveAttribute("data-icloud-view", "mode");
    expect(await dialogHeight(page)).toBe(height);
    if (name === "iCloud out of reach") await shoot(page, info, "mode-refused");
  });

test("the overview: what waits each way, only when there is something to count", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "counts" });
  const dialog = await openSync(page);
  await expect(dialog.locator('[data-icloud-row="lastSync"]')).toBeVisible();
  await expect(dialog.locator('[data-icloud-row="unsent"]')).toContainText("To upload");
  await expect(dialog.locator('[data-icloud-row="unsent"] dd')).toHaveText("3");
  await expect(dialog.locator('[data-icloud-row="inbox"] dd')).toHaveText("2");
  await expect(dialog.locator('[data-icloud-row="kept"] dd')).toHaveText("1");
  await shoot(page, info, "overview-counts");
});

test("at rest only the last sync is listed, and Sync now answers in the status", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  const rest = await openSync(page);
  await expect(rest.locator("[data-icloud-row]")).toHaveCount(1);
  await rest.getByRole("button", { name: "Sync now" }).click();
  await expect(rest.locator('[data-icloud-banner="synced"]')).toContainText("just now");
});

const PAUSES: { state: string; title: string; body: string; actions: string[]; supporter?: string }[] = [
  { state: "signed_out", title: "Not signed in to iCloud", body: "Sign in to iCloud on this device and sync goes on by itself. Nothing was deleted.", actions: ["Try again"] },
  { state: "account_switched", title: "A different iCloud account", body: "Nothing was deleted.", actions: ["Turn off…", "Use this account…"] },
  { state: "zone_deleted", title: "The iCloud copy was deleted", body: "This library is untouched.", actions: ["Turn off…", "Turn on again…"] },
  { state: "zone_purged", title: "Koona Pin’s iCloud data was erased", body: "Your bookmarks on this device are safe.", actions: ["Turn off…", "Turn on again…"] },
  { state: "update_needed", title: "Update Koona Pin to keep syncing", body: "Nothing was deleted.", actions: ["Update"] },
  { state: "not_supporter", title: "Sync is paused", body: "Nothing was deleted, here or in iCloud.", actions: ["See Supporter"], supporter: "free" },
];
for (const { state, title, body, actions } of PAUSES)
  test(`paused (${state}): what happened, that nothing is lost, and the way on`, async ({ page }, info) => {
    await openStore(page, { ...OWNER, icloud: state });
    const dialog = await openSync(page);
    const banner = dialog.locator(`[data-icloud-banner="pause:${state}"]`);
    await expect(banner).toContainText(title);
    await expect(banner).toContainText(body);
    await expect(banner.getByRole("button")).toHaveText(actions);
    // One status at a time: a pause takes the place of «Synced», and says once what its notice would.
    await expect(dialog.locator("[data-icloud-banner]")).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "Sync now" })).toBeDisabled();
    await shoot(page, info, `pause-${state}`);
  });

test("another iCloud account: use it (join or new) or turn off; its copy can't be deleted from here", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "account_switched" });
  const dialog = await openSync(page);
  const banner = dialog.locator('[data-icloud-banner="pause:account_switched"]');
  await banner.getByRole("button", { name: "Turn off…" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "turnOff");
  const remove = dialog.getByRole("radio", { name: /delete the iCloud copy/ });
  await expect(remove).toBeDisabled();
  await expect(remove).toContainText("The copy is in the other iCloud account and can’t be deleted from here.");
  await shoot(page, info, "turn-off-other-account");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await banner.getByRole("button", { name: "Use this account…" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "libraries");
  await dialog.getByRole("radio", { name: "Start a new library in iCloud" }).click();
  await dialog.getByRole("button", { name: "Start new" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "overview");
  await expect(dialog.locator('[data-icloud-banner^="pause:"]')).toHaveCount(0);
});

for (const state of ["zone_deleted", "zone_purged"])
  test(`the copy gone (${state}): turn on again, or off with nothing left to keep or delete`, async ({ page }, info) => {
    await openStore(page, { ...OWNER, icloud: state });
    const dialog = await openSync(page);
    await dialog.locator(`[data-icloud-banner="pause:${state}"]`).getByRole("button", { name: "Turn off…" }).click();
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await expect(dialog).toContainText("The iCloud copy is already gone, so there’s nothing to delete.");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    if (state === "zone_purged") await shoot(page, info, "turn-off-copy-gone");
    await dialog.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(view(dialog)).toHaveAttribute("data-icloud-view", "mode");
  });

const NOTICES: { state: string; id: string; title: string; body: string; action?: string }[] = [
  { state: "too_large", id: "notice:too_large", title: "Notes too large to sync: 3", body: "Shorten the note and the bookmark syncs.", action: "Show" },
  { state: "newer_records", id: "notice:newer_records", title: "From a newer version of Koona Pin: 3", body: "kept safe as they came", action: "Update" },
  { state: "move_blocked", id: "notice:move_blocked", title: "Joining another library is waiting", body: "An update of Koona Pin may be needed. Sync goes on meanwhile.", action: "Update" },
  { state: "quota_full", id: "notice:quota_full", title: "iCloud storage is full", body: "Changes wait on this device until there’s room.", action: "Try again" },
  { state: "account", id: "notice:account", title: "iCloud isn’t available right now", body: "Sync goes on by itself.", action: "Try again" },
  { state: "failed", id: "notice:failed", title: "Couldn’t sync with iCloud", body: "Koona Pin tries again by itself.", action: "Try again" },
  { state: "offline", id: "notice:offline", title: "Offline", body: "Changes wait on this device and go out when it’s back online.", action: "Try again" },
];
for (const { state, id, title, body, action } of NOTICES)
  test(`a notice (${state}): plain words and the one thing to do`, async ({ page }, info) => {
    await openStore(page, { ...OWNER, icloud: state });
    const dialog = await openSync(page);
    const banner = dialog.locator(`[data-icloud-banner="${id}"]`);
    await expect(banner).toContainText(title);
    await expect(banner).toContainText(body);
    if (action) await expect(banner.getByRole("button", { name: action })).toBeVisible();
    // What needs the person leads alone; when it last synced stays in its row.
    await expect(dialog.locator('[data-icloud-banner="synced"]')).toHaveCount(0);
    await expect(dialog.locator('[data-icloud-row="lastSync"]')).toBeVisible();
    await shoot(page, info, `notice-${state}`);
  });

test("a note too large to sync names its bookmarks, and Show opens the first to edit", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "too_large" });
  const dialog = await openSync(page);
  const banner = dialog.locator('[data-icloud-banner="notice:too_large"]');
  await expect(banner).toContainText("1 more");
  const text = (await banner.textContent()) ?? "";
  const named = /“([^”]+)”/.exec(text)?.[1] ?? "";
  expect(named.length).toBeGreaterThan(0);
  await banner.getByRole("button", { name: "Show" }).click();
  await expect(page.getByRole("dialog", { name: "Sync" })).toHaveCount(0);
  await expect(page.locator("[data-editor] input, aside input").first()).toHaveValue(named);
});

test("several notices at once stack under the status and the footer stays in sight", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "many" });
  const dialog = await openSync(page);
  await expect(dialog.locator("[data-icloud-banner]")).toHaveCount(3);
  // The banners scroll inside the dialog, which stays within the window with its footer in sight.
  await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport();
  await shoot(page, info, "notice-many");
});

test("turning off: keep the iCloud copy by default; deleting it is asked once more, and a failure leaves sync on", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "on", icloudFail: "delete" });
  const dialog = await openSync(page);
  const height = await dialogHeight(page);
  await dialog.getByRole("button", { name: "Turn off…" }).click();
  const off = page.getByRole("dialog", { name: "Turn off iCloud sync?" });
  await expect(off).toContainText("This library stays on this device either way.");
  const keep = off.getByRole("radio", { name: /keep the iCloud copy/ });
  const remove = off.getByRole("radio", { name: /delete the iCloud copy/ });
  await expect(keep).toHaveAttribute("aria-checked", "true");
  await expect(keep).toContainText("Only this device stops syncing.");
  await expect(remove).toContainText("Sync stops on all your devices. Each of them keeps its bookmarks.");
  expect(await dialogHeight(page)).toBe(height);
  await shoot(page, info, "turn-off");
  await remove.click();
  await off.getByRole("button", { name: "Delete from iCloud…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete the iCloud copy?" });
  await expect(confirm).toContainText("This can’t be undone.");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await dialogHeight(page)).toBe(height);
  await shoot(page, info, "delete-confirm");
  await confirm.getByRole("button", { name: "Delete from iCloud", exact: true }).click();
  // The copy could not be deleted: sync is still on, and both answers are offered again.
  await expect(off.getByRole("alert")).toHaveText("Couldn’t delete the iCloud copy, so sync is still on. Check the connection and try again, or keep the copy and turn off.");
  await shoot(page, info, "delete-failed");
  const status = await page.evaluate(async () => (await (await import("/src/services/api.ts")).api.getIcloudStatus()).enabled);
  expect(status).toBe(true);
  await keep.click();
  await off.getByRole("button", { name: "Turn off", exact: true }).click();
  // Off: the choice of how to sync is back, and Settings says so.
  const choice = page.getByRole("dialog", { name: "Sync" });
  await expect(view(choice)).toHaveAttribute("data-icloud-view", "mode");
  await choice.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("[data-sync-settings]")).toContainText("Off · iCloud on your Apple devices");
});

test("deleting the iCloud copy goes through: sync is off", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  const dialog = await openSync(page);
  await dialog.getByRole("button", { name: "Turn off…" }).click();
  await page.getByRole("radio", { name: /delete the iCloud copy/ }).click();
  await page.getByRole("button", { name: "Delete from iCloud…" }).click();
  await page.getByRole("button", { name: "Delete from iCloud", exact: true }).click();
  await expect(view(page.getByRole("dialog", { name: "Sync" }))).toHaveAttribute("data-icloud-view", "mode");
});

for (const language of ["en", "de", "fr", "pl", "ru", "ja"]) {
  test(`${language}: a failure in the owner's Supporter panel is whole in the smallest window @languages`, { tag: "@languages" }, async ({ page }) => {
    await openStore(page, { ...OWNER, backupFolder: "many" }, { language, viewport: { width: 800, height: 550 } });
    await page.getByRole("button", { name: text(catalog(language), "supporter.badge"), exact: true }).click();
    const panel = page.locator("dialog[open]").last();
    await expect(panel.locator("[data-store-active]")).toBeVisible();
    // The longest one: a payment the server could not be asked about.
    await failOnce(page, "restoreAppStorePurchases", "network");
    await panel.getByRole("button", { name: text(catalog(language), "phone.supporter.appstore.restore"), exact: true }).click();
    await expect(panel.getByRole("alert")).toHaveText(text(catalog(language), "phone.supporter.play.unreachable"));
    await expect(panel.getByRole("alert")).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole("contentinfo").getByRole("button").last()).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `test-results/note-${language}.png`, animations: "disabled" });
  });
}

test("the Supporter panel of the App Store's owner: iCloud sync with no account, the email offered as optional", async ({ page }, info) => {
  await openStore(page, OWNER);
  await page.locator("[data-plan-row]").click();
  const panel = page.getByRole("dialog", { name: "Supporter" });
  await expect(panel.locator("[data-store-active]")).toHaveAttribute("data-store-active", "icloud");
  await expect(panel).toContainText("Paper, Sepia, the heart and iCloud sync are yours. No account needed.");
  const email = panel.locator("[data-add-email]");
  await expect(email).toContainText("Optional: add your email");
  await expect(email).toContainText("Only needed to sync through Koona relay on other platforms and to publish lists as a verified author. You can skip it.");
  const height = await dialogHeight(page);
  await shoot(page, info, "supporter-owner");
  // The primary action is iCloud sync, never the email.
  await panel.getByRole("button", { name: "Set up iCloud sync" }).click();
  await expect(view(page.getByRole("dialog", { name: "Sync" }))).toHaveAttribute("data-icloud-view", "mode");
  await page.getByRole("dialog", { name: "Sync" }).getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Escape");
  await page.locator("[data-plan-row]").click();
  // A purchase restored that waits for its email: the step says the email is optional, and what it is for.
  await page.evaluate(() => localStorage.setItem("koonapin.demo.restore", "email"));
  await panel.getByRole("button", { name: "Restore purchases" }).click();
  const step = page.getByRole("dialog", { name: "Optional: add your email" });
  await expect(step).toContainText("Supporter and iCloud sync work without this.");
  await expect(step.getByRole("button", { name: "Not now" })).toBeVisible();
  expect(await dialogHeight(page)).toBe(height);
  await shoot(page, info, "supporter-email-step");
});

test("after a restore iCloud sync is off: the result says so and offers to turn it on again", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  await page.getByRole("button", { name: "Settings" }).first().click();
  const group = await settingsGroup(page, "backups");
  await expect(group.locator("[data-sync-settings]")).toContainText("iCloud · synced");
  await group.getByRole("button", { name: "Restore…" }).first().click();
  const restore = page.getByRole("dialog");
  await restore.getByRole("radio").first().click();
  await restore.getByRole("button", { name: /^Restore/ }).last().click();
  await restore.getByRole("button", { name: /^Restore/ }).last().click();
  const note = restore.locator("[data-icloud-restore]");
  await expect(note).toContainText("iCloud sync is off after the restore. Your copy in iCloud wasn’t changed. Turn sync on to choose whether to join it.");
  await shoot(page, info, "restore-off");
  await note.getByRole("button", { name: "Turn on iCloud sync…" }).click();
  await expect(view(page.getByRole("dialog", { name: "Sync" }))).toHaveAttribute("data-icloud-view", "mode");
});

test("a narrow window: the choice, the overview with a pause and turning off fit 800 × 550", async ({ page }, info) => {
  await openStore(page, { ...OWNER, icloud: "account_switched" }, { viewport: { width: 800, height: 550 } });
  const dialog = await openSync(page);
  const box = (await page.locator("dialog[open]").last().boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(550);
  await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport();
  await shoot(page, info, "narrow-pause");
  await dialog.getByRole("button", { name: "Turn off…" }).first().click();
  await expect(page.getByRole("button", { name: "Turn off", exact: true })).toBeInViewport();
  await shoot(page, info, "narrow-turn-off");
});

test("from the keyboard: the choice, Continue and Escape", async ({ page }) => {
  await openStore(page, OWNER);
  const dialog = await openSync(page);
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
  // The group is one stop, on the chosen answer; the arrow moves to the other and chooses it.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("radio", { name: /iCloud/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("radio", { name: /Koona relay/ })).toBeFocused();
  await expect(dialog.getByRole("radio", { name: /Koona relay/ })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

/** Labels of the open dialog that are cut, run out of it or out of the window. */
const layoutProblems = (page: Page) =>
  page.locator("dialog[open]").last().evaluate((dialog) => {
    const out: string[] = [];
    const frame = dialog.getBoundingClientRect();
    if (frame.left < 0 || frame.top < 0 || frame.right > innerWidth || frame.bottom > innerHeight) out.push("the dialog leaves the window");
    for (const el of dialog.querySelectorAll<HTMLElement>("button, a, h2, h3, dt, dd")) {
      if (el.closest("[inert], [aria-hidden=true]") || !el.offsetParent) continue;
      const box = el.getBoundingClientRect();
      const name = el.textContent!.trim().slice(0, 40);
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") out.push(`cut: ${name}`);
      if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) out.push(`outside the dialog: ${name}`);
    }
    // The footer's buttons keep their words on one line.
    for (const el of dialog.querySelectorAll<HTMLElement>("footer button")) {
      if (el.closest("[inert], [aria-hidden=true]") || !el.offsetParent) continue;
      if (el.getBoundingClientRect().height > 44) out.push(`wrapped: ${el.textContent!.trim().slice(0, 40)}`);
    }
    return out;
  });

const LANGUAGES = readdirSync(new URL("../../src/locales", import.meta.url))
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.replace(".json", ""));
for (const language of LANGUAGES)
  for (const viewport of [
    { width: 800, height: 550 },
    { width: 1600, height: 800 },
  ])
    test(`${language} at ${viewport.width}×${viewport.height}: the iCloud dialog's labels fit`, { tag: "@languages" }, async ({ page }, info) => {
      await openStore(page, { ...OWNER, icloud: "account_switched" }, { language, viewport });
      await page.getByRole("button", { name: text(catalog(language), "nav.settings"), exact: true }).first().click();
      const head = page.locator('section[data-settings-group="backups"] h2 button');
      if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
      const row = page.locator("[data-sync-settings] button");
      await row.click();
      const dialog = page.locator("dialog[open]").last();
      await expect(dialog.locator('[data-icloud-banner="pause:account_switched"]')).toBeVisible();
      const problems: string[] = [];
      const check = async (state: string) => {
        for (const problem of await layoutProblems(page)) problems.push(`${state}: ${problem}`);
        if (viewport.width === 800 && ["de", "ru", "fr", "pl"].includes(language)) await shoot(page, info, `lang-${language}-${state}`);
      };
      await check("pause");
      await dialog.locator("[data-icloud-view] [data-icloud-turn-off]").click();
      await expect(dialog.locator('[data-icloud-view="turnOff"]')).toBeVisible();
      await check("turn-off");
      await dialog.locator('[data-icloud-view="turnOff"] footer button').first().click();
      await dialog.locator('[data-icloud-action="useAccount"]').click();
      await expect(dialog.locator('[data-icloud-view="libraries"]')).toBeVisible();
      await check("libraries");
      await dialog.locator('[data-icloud-view] [data-choice="new"]').click();
      await dialog.locator('[data-icloud-view="libraries"] footer button').last().click();
      await expect(dialog.locator('[data-icloud-view="overview"]')).toBeVisible();
      await dialog.locator("[data-icloud-view] [data-icloud-turn-off]").click();
      await dialog.locator('[data-icloud-view="turnOff"] footer button').last().click();
      await expect(dialog.locator('[data-icloud-view="mode"]')).toBeVisible();
      await dialog.locator('[data-icloud-view] [data-choice="relay"]').click();
      await check("mode");
      expect(problems).toEqual([]);
    });

test("the status that cannot be read is said, with a way to ask again", async ({ page }) => {
  // The owner's row leads to the dialog whatever iCloud answered at the start: never the offer to buy.
  await openStore(page, { ...OWNER, icloudFail: "status" });
  // Neither on nor off is said of a status nobody could read.
  await page.getByRole("button", { name: "Settings" }).first().click();
  const row = (await settingsGroup(page, "backups")).locator("[data-sync-settings]");
  await expect(row).not.toContainText("Off");
  await expect(row.getByRole("button", { name: "Manage…" })).toBeVisible();
  await row.getByRole("button").click();
  const dialog = page.getByRole("dialog");
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "unread");
  await expect(dialog.getByRole("alert")).toHaveText("Couldn’t reach iCloud. Check that this device is signed in to iCloud and online, then try again.");
  // iCloud answers again: «Try again» shows the dialog as it is.
  await page.evaluate(() => localStorage.removeItem("koonapin.demo.icloudFail"));
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "mode");
});

test("the answers are radios to the keyboard: one Tab stop, the arrows move and choose", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  const dialog = await openSync(page);
  await dialog.locator("[data-icloud-turn-off]").click();
  const keep = view(dialog).locator('[data-choice="keep"]');
  const remove = view(dialog).locator('[data-choice="delete"]');
  await expect(keep).toHaveAttribute("tabindex", "0");
  await expect(remove).toHaveAttribute("tabindex", "-1");
  await keep.focus();
  await page.keyboard.press("ArrowDown");
  await expect(remove).toBeFocused();
  await expect(remove).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowDown");
  await expect(keep).toBeFocused();
  await expect(keep).toHaveAttribute("aria-checked", "true");
});

test("a computer to approve on the relay is shown even while iCloud sync is on", async ({ page }) => {
  await openStore(page, { icloud: "on", sync: "pairing" }, { supporter: "supporter" });
  const dialog = page.getByRole("dialog");
  // The prompt opens the Sync dialog by itself, on the relay's own screen.
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "pairHub");
  await expect(dialog.locator("[data-icloud-view]")).toHaveCount(0);
});

test("both ways on at once: iCloud's dialog says so and leads to the relay's; a prompt takes the dialog once", async ({ page }) => {
  await openStore(page, { icloud: "on", sync: "pairing" }, { supporter: "supporter" });
  const prompt = page.getByRole("dialog");
  await expect(prompt.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "pairHub");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Opened by the person while the prompt still waits: iCloud's dialog, with the way to the relay's.
  const dialog = await openSync(page);
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "overview");
  // Not under «Synced»: one thing is said.
  await expect(dialog.locator("[data-icloud-banner]")).toHaveCount(1);
  await expect(dialog.locator('[data-icloud-banner="relay"]')).toContainText("A library syncs one way at a time.");
  await dialog.locator('[data-icloud-banner="relay"] [data-icloud-action="manageRelay"]').click();
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "pairHub");
});

/** The demo's iCloud changes state under the open app, announced as a status event is. */
const setIcloud = (page: Page, kind: string) =>
  page.evaluate(async (kind) => {
    localStorage.setItem("koonapin.demo.icloud", kind);
    await (await import("/src/services/api.ts")).api.getIcloudStatus();
  }, kind);

test("deleting the copy is no longer offered once the account signs out under the open dialog, and does not come back by itself", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  const dialog = await openSync(page);
  await dialog.locator("[data-icloud-turn-off]").click();
  await view(dialog).locator('[data-choice="delete"]').click();
  await dialog.getByRole("button", { name: "Delete from iCloud…" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "delete");
  await setIcloud(page, "signed_out");
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "turnOff");
  await expect(view(dialog).locator('[data-choice="keep"]')).toHaveAttribute("aria-checked", "true");
  await expect(view(dialog).locator('[data-choice="delete"]')).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Delete from iCloud…" })).toHaveCount(0);
  // Signed in again: the choice is made again, the confirmation does not return unasked.
  await setIcloud(page, "on");
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "turnOff");
  await expect(view(dialog).locator('[data-choice="keep"]')).toHaveAttribute("aria-checked", "true");
});

test("the copy deleted elsewhere under the open turn-off step: the answers go, and the focus stays in the dialog", async ({ page }) => {
  await openStore(page, { ...OWNER, icloud: "on" });
  const dialog = await openSync(page);
  await dialog.locator("[data-icloud-turn-off]").click();
  await view(dialog).locator('[data-choice="keep"]').focus();
  await setIcloud(page, "zone_deleted");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog).toContainText("The iCloud copy is already gone, so there’s nothing to delete.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
});

test("a relay prompt that comes while iCloud's dialog is open does not take it over", async ({ page }) => {
  await openStore(page, { icloud: "on", sync: "on" }, { supporter: "supporter" });
  const dialog = await openSync(page);
  await dialog.locator("[data-icloud-turn-off]").click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "turnOff");
  // A computer asks to pair: the relay's status changes, announced as its event is.
  await page.evaluate(async () => {
    localStorage.setItem("koonapin.demo.sync", "pairing");
    await (await import("/src/services/api.ts")).api.getSyncStatus();
  });
  // Still iCloud's dialog: its own Cancel leads back to its overview, where the relay is named.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(view(dialog)).toHaveAttribute("data-icloud-view", "overview");
  await expect(dialog.locator('[data-icloud-banner="relay"]')).toBeVisible();
  // Closed, the prompt nobody saw yet comes instead of nothing, and stays the relay's dialog once answered.
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog.locator("[data-sync-view]")).toHaveAttribute("data-sync-view", "pairHub");
  await expect(dialog.locator("[data-icloud-view]")).toHaveCount(0);
});
