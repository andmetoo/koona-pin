import { ext, t } from "./ext.js";

// Why the app gave no answer, for the search popup and the editor. Saving keeps working in every case.

// The site in the browser's language (NP-107).
const DOWNLOAD = t("siteUrl");
const download = () => void ext.tabs.create({ url: DOWNLOAD }).then(() => window.close());

export function button(text, onClick, className = "") {
  const node = document.createElement("button");
  if (className) node.className = className;
  node.textContent = text;
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

/** A card with a title, a text and at most one button. */
export function card(title, text, action = null, danger = false) {
  const notice = document.createElement("div");
  notice.className = danger ? "notice danger" : "notice";
  notice.setAttribute("role", "alert");
  for (const [name, value] of [["title", title], ["text", text]]) {
    const line = document.createElement("p");
    line.className = name;
    line.textContent = value;
    notice.append(line);
  }
  if (action) notice.append(action);
  return notice;
}

/** `kind` is answerState's; `words` are the page's own for a missing and an old app. */
export function problemCard(kind, { linux, again, showApp, words }) {
  const args = {
    // On Linux the browser may be a sandbox that keeps an installed app out (sheet 40).
    missing: linux
      ? [t("statusSandbox"), t("statusSandboxText"), button(t("download"), download)]
      : [t("statusMissing"), words.missing, button(t("download"), download), true],
    // The app is there but does not list this extension (NP-113): downloading it again does not help.
    forbidden: [t("statusForbidden"), t("statusForbiddenText"), button(t("checkAgain"), again), true],
    "update-app": [...words.updateApp, button(t("searchUpdateButton"), download, "primary")],
    "update-extension": [t("statusUpdate"), t("searchUpdateExtensionText")],
    library: [t("searchLibrary"), t("searchLibraryText"), button(t("searchOpenApp"), showApp)],
    unavailable: [t("searchUnavailable"), t("searchUnavailableText"), button(t("checkAgain"), again)],
  }[kind];
  return card(...args);
}
