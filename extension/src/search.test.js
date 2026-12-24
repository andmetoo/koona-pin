// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { URL as FileUrl, fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The search page against a fake app: every answer waits until the test gives it.
const answers = [];
vi.mock("./native.js", () => ({
  talk: vi.fn(
    (message) =>
      new Promise((resolve) => {
        answers.push({ message, resolve });
      }),
  ),
}));

const tabs = { create: vi.fn(async () => {}), update: vi.fn(async () => {}) };
const sendMessage = vi.fn(async () => ({ ok: true }));
const counts = { all: 3, inbox: 1, favorites: 0, collections: [] };
const item = (id) => ({ id, url: `https://example.com/${id}`, title: id, domain: "example.com", created_at: "2026-10-01T00:00:00Z" });
const results = (...ids) => ({ ok: true, items: ids.map(item), counts, more: false });
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const enter = () => document.getElementById("query").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

beforeAll(async () => {
  globalThis.chrome = { tabs, runtime: { sendMessage } };
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.close = vi.fn();
  Element.prototype.scrollIntoView = () => {};
  const html = readFileSync(fileURLToPath(new FileUrl("./search.html", import.meta.url)), "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  await import("./search.js");
  // The first answer: the recent links.
  answers.shift().resolve(results("old"));
  await wait();
});

describe("search page", () => {
  beforeEach(() => tabs.create.mockClear());
  it("Enter waits for the answer to the query already sent, not the list before it", async () => {
    vi.useFakeTimers();
    try {
      const query = document.getElementById("query");
      query.value = "new";
      query.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(150);
      expect(answers.map((a) => a.message.query)).toEqual(["new"]);
      enter();
      await vi.advanceTimersByTimeAsync(0);
      expect(tabs.create).not.toHaveBeenCalled();
      answers.shift().resolve(results("fresh"));
      await vi.advanceTimersByTimeAsync(0);
      expect(tabs.create).toHaveBeenCalledTimes(1);
      expect(tabs.create).toHaveBeenLastCalledWith({ url: "https://example.com/fresh" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("Enter right after a filter chip waits for that filter's answer", async () => {
    const inbox = [...document.querySelectorAll("#filters button")].find((chip) => chip.textContent.startsWith("searchInbox"));
    inbox.click();
    expect(answers.at(-1).message.filter).toEqual({ kind: "inbox" });
    enter();
    await wait();
    expect(tabs.create).not.toHaveBeenCalled();
    answers.shift().resolve(results("in-inbox"));
    await wait();
    expect(tabs.create).toHaveBeenCalledTimes(1);
    expect(tabs.create).toHaveBeenLastCalledWith({ url: "https://example.com/in-inbox" });
  });

  it("Enter gives up on an app that never answers instead of opening the list before", async () => {
    vi.useFakeTimers();
    try {
      const query = document.getElementById("query");
      query.value = "silence";
      query.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(150);
      expect(answers.at(-1).message.query).toBe("silence");
      enter();
      await vi.advanceTimersByTimeAsync(4000);
      expect(tabs.create).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      // The Enter is over: an answer arriving much later shows the list but opens nothing.
      answers.shift().resolve(results("late"));
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector("#results li")?.textContent).toContain("late");
      expect(tabs.create).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Ctrl E and «Edit» on the chosen result open its editor, not the page", async () => {
    const query = document.getElementById("query");
    query.value = "edit";
    query.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(160);
    answers.shift().resolve(results("first", "second"));
    await wait();
    const press = new KeyboardEvent("keydown", { key: "у", code: "KeyE", ctrlKey: true, bubbles: true, cancelable: true });
    query.dispatchEvent(press);
    await wait();
    expect(press.defaultPrevented).toBe(true);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "open-editor", url: "https://example.com/first" });
    document.querySelector("#results li[aria-selected=true] button").click();
    await wait();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(tabs.create).not.toHaveBeenCalled();
  });
});
