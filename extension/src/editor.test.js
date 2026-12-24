// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as FileUrl, fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The editor's page against a fake app.
const talk = vi.hoisted(() => vi.fn());
vi.mock("./native.js", () => ({ talk }));

const URL_ = "https://sqlite.org/fts5.html";
const link = { url: URL_, domain: "sqlite.org", revision: 3, title: "FTS5", collection_id: 1, tags: ["sqlite"], notes: "" };
const reply = (bookmark = {}) => ({
  ok: true,
  saved: true,
  bookmark: { ...link, ...bookmark },
  collections: [{ id: 1, name: "Dev", color: "green", parent_id: null }],
  tags: ["sqlite", "database", "data-viz"],
});
const get = (id) => document.getElementById(id);
const settle = () => new Promise((resolve) => setTimeout(resolve));
const press = (node, key, more = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  node.dispatchEvent(event);
  return event;
};
const type = (node, text) => {
  node.value = text;
  node.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = async () => {
  get("form").dispatchEvent(new Event("submit", { cancelable: true }));
  await settle();
};
const chips = () => [...document.querySelectorAll(".tag span")].map((node) => node.textContent);

// Each test loads the page anew; what the one before put on the document goes with it.
let left = [];
const listen = document.addEventListener.bind(document);
document.addEventListener = (...args) => {
  left.push(args);
  listen(...args);
};

let again;
const sendMessage = vi.fn(async () => ({ url: URL_ }));
async function open(first, stored = async (key) => ({ [key]: { url: URL_ } })) {
  vi.resetModules();
  for (const args of left) document.removeEventListener(...args);
  left = [];
  talk.mockReset().mockResolvedValueOnce(first);
  globalThis.chrome = {
    tabs: { create: vi.fn(async () => {}) },
    runtime: { sendMessage, onMessage: { addListener: (listener) => (again = () => listener({ type: "editor-again", key: "editor-1" })) } },
    storage: { session: { get: vi.fn(stored) } },
  };
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.close = vi.fn();
  Element.prototype.scrollIntoView = () => {};
  history.replaceState(null, "", "?for=editor-1");
  const html = readFileSync(fileURLToPath(new FileUrl("./editor.html", import.meta.url)), "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  await import("./editor.js");
  await settle();
}

describe("the editor of a saved link", () => {
  beforeEach(() => open(reply()));

  it("asks for the address the worker left and shows the link", () => {
    expect(talk).toHaveBeenCalledExactlyOnceWith({ type: "get_bookmark", url: URL_ });
    expect([get("form").hidden, get("title").value, get("collection").value, get("address").textContent]).toEqual([false, "FTS5", "1", "sqlite.org/fts5.html"]);
    expect(chips()).toEqual(["sqlite"]);
    expect(document.activeElement).toBe(get("title"));
  });
  it("sends the changed fields with the revision shown, and closes", async () => {
    type(get("title"), "SQLite FTS5");
    type(get("tag"), "da");
    press(get("tag"), "ArrowDown");
    expect(get("tag").getAttribute("aria-activedescendant")).toBe("suggestion-0");
    press(get("tag"), "Enter");
    type(get("tag"), "Search,");
    type(get("tag"), "unfinished");
    talk.mockResolvedValueOnce({ ok: true, revision: 4 });
    await submit();
    expect(talk).toHaveBeenLastCalledWith({
      type: "update_bookmark", url: URL_, revision: 3, title: "SQLite FTS5", tags: ["sqlite", "database", "search", "unfinished"], tags_before: ["sqlite"],
    });
    expect(window.close).toHaveBeenCalledOnce();
  });
  it("closes without a word to the app when nothing changed, and on Esc", async () => {
    await submit();
    expect(talk).toHaveBeenCalledOnce();
    expect(window.close).toHaveBeenCalledOnce();
    window.close.mockClear();
    press(document.body, "Escape");
    expect(window.close).toHaveBeenCalled();
    expect(talk).toHaveBeenCalledOnce();
  });
  it("leaves Esc on the open list of collections to the list", () => {
    const supports = vi.fn(() => true);
    vi.stubGlobal("CSS", { supports });
    const matches = vi.spyOn(get("collection"), "matches").mockReturnValue(true);
    press(get("collection"), "Escape");
    expect(window.close).not.toHaveBeenCalled();
    matches.mockReturnValue(false);
    press(get("collection"), "Escape");
    expect(window.close).toHaveBeenCalled();
    // A browser without `:open`: the list keeps Esc, the other fields close the window.
    window.close.mockClear();
    supports.mockReturnValue(false);
    press(get("collection"), "Escape");
    expect(window.close).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("leaves Enter to the form in an empty tag field, and to an IME", () => {
    expect(press(get("tag"), "Enter").defaultPrevented).toBe(false);
    type(get("tag"), "データ");
    expect(press(get("tag"), "Enter", { isComposing: true }).defaultPrevented).toBe(false);
    expect(chips()).toEqual(["sqlite"]);
  });
  it("asks for a title instead of sending an empty one", async () => {
    type(get("title"), "  ");
    await submit();
    expect(talk).toHaveBeenCalledOnce();
    expect([get("title-error").hidden, get("title").getAttribute("aria-invalid")]).toEqual([false, "true"]);
  });
  it("sends again over a change of other fields, with the new revision", async () => {
    get("collection").value = "";
    talk.mockResolvedValueOnce({ ...reply({ title: "From the app", revision: 8 }), ok: false, code: "conflict" }).mockResolvedValueOnce({ ok: true });
    await submit();
    expect(talk).toHaveBeenLastCalledWith({ type: "update_bookmark", url: URL_, revision: 8, collection_id: null });
    expect(window.close).toHaveBeenCalledOnce();
  });
  it("shows the app's value when the same field changed there, and does not close", async () => {
    type(get("title"), "Mine");
    talk.mockResolvedValueOnce({ ...reply({ title: "From the app", revision: 8 }), ok: false, code: "conflict" });
    await submit();
    expect(talk).toHaveBeenCalledTimes(2);
    expect([get("title").value, get("note").hidden, window.close.mock.calls.length]).toEqual(["From the app", false, 0]);
  });
  it("keeps what was typed when the app does not answer", async () => {
    type(get("title"), "Mine");
    talk.mockResolvedValueOnce({ ok: false, code: "app_unavailable" });
    await submit();
    expect([get("title").value, get("failed").hidden, get("fields").inert]).toEqual(["Mine", false, false]);
  });
  it("reads the link again when «Edit» comes back, but never over something typed", async () => {
    talk.mockResolvedValueOnce(reply({ title: "Now", revision: 9 }));
    again();
    await settle();
    expect(get("title").value).toBe("Now");
    // Typed while the answer is on its way.
    let answer;
    talk.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    again();
    type(get("title"), "Mine");
    answer(reply({ title: "Later", revision: 10 }));
    await settle();
    expect(get("title").value).toBe("Mine");
    // Something typed: the app is not even asked.
    talk.mockClear();
    again();
    expect(talk).not.toHaveBeenCalled();
  });
  it("takes no typing while the app is saving", async () => {
    type(get("title"), "Mine");
    let answer;
    talk.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await submit();
    await submit();
    expect([talk.mock.calls.length, get("fields").inert]).toEqual([2, true]);
    answer({ ok: true });
    await settle();
    expect(window.close).toHaveBeenCalledOnce();
  });
  it("Esc in the tag field clears it first, and «Open Koona Pin» keeps unsaved edits", async () => {
    type(get("tag"), "da");
    press(get("tag"), "Escape");
    expect([get("tag").value, get("suggestions").children.length, window.close.mock.calls.length]).toEqual(["", 0, 0]);
    type(get("title"), "Mine");
    talk.mockResolvedValue({ ok: true });
    get("open").click();
    await settle();
    expect(talk).toHaveBeenLastCalledWith({ type: "show" });
    expect(window.close).not.toHaveBeenCalled();
  });
  it("removes a tag by its button and leaves the others' buttons in place", () => {
    type(get("tag"), "rust,");
    const stays = document.querySelector(".tag button");
    [...document.querySelectorAll(".tag button")][1].click();
    expect(chips()).toEqual(["sqlite"]);
    expect(document.querySelector(".tag button")).toBe(stays);
  });
  it("keeps what was typed when the link was deleted or got another address", async () => {
    type(get("title"), "Mine");
    talk.mockResolvedValueOnce({ ok: false, code: "conflict", saved: false });
    await submit();
    expect([get("form").hidden, get("title").value, get("failed").textContent]).toEqual([false, "Mine", "editorGone"]);
    expect(window.close).not.toHaveBeenCalled();
  });
  it("sends the tags added here among the ones there now", async () => {
    type(get("tag"), "rust,");
    talk.mockResolvedValueOnce({ ...reply({ tags: ["sqlite", "phone"], revision: 8 }), ok: false, code: "conflict" }).mockResolvedValueOnce({ ok: true });
    await submit();
    expect(talk).toHaveBeenLastCalledWith({
      type: "update_bookmark", url: URL_, revision: 8, tags: ["sqlite", "phone", "rust"], tags_before: ["sqlite", "phone"],
    });
    expect(window.close).toHaveBeenCalledOnce();
  });
});

describe("without a link to show", () => {
  it("shows the link when «Edit» comes back to a window that said it was not saved", async () => {
    await open({ ok: true, saved: false });
    expect(get("content").textContent).toContain("editorNotSaved");
    talk.mockResolvedValueOnce(reply());
    again();
    await settle();
    expect([get("form").hidden, get("content").hidden, get("title").value]).toEqual([false, true, "FTS5"]);
  });
  it("asks the worker for an address the browser did not store", async () => {
    await open(reply(), async () => ({}));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: "editor-address", key: "editor-1" });
    expect(get("title").value).toBe("FTS5");
  });
  it.each([
    [{ ok: false, code: "invalid_request" }, "editorUpdateApp"],
    [{ ok: true, saved: false }, "editorNotSaved"],
    [{ ok: false, code: "app_unavailable" }, "searchUnavailable"],
  ])("%j says why", async (first, text) => {
    await open(first);
    expect(get("form").hidden).toBe(true);
    expect(get("content").textContent).toContain(text);
  });
});
