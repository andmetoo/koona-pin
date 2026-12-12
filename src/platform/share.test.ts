// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, state } = vi.hoisted(() => ({
  invoke: vi.fn(),
  state: { tauri: true, mobile: true },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../services/api", () => ({ isTauri: () => state.tauri }));
vi.mock("./platform", () => ({
  get isMobile() {
    return state.mobile;
  },
}));

const share = await import("./share");

describe("platform share bridge", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    state.tauri = true;
    state.mobile = true;
  });

  it("invokes the koona-mobile share command for files and links on mobile Tauri", async () => {
    await expect(share.shareListFile("rust.kpin", "{\"title\":\"Rust\"}", "Rust")).resolves.toBe("shared");
    await expect(share.shareListLink("https://addme.dev/p/rust", "Rust")).resolves.toBe("shared");
    expect(invoke.mock.calls).toEqual([
      ["plugin:koona-mobile|share", { title: "Rust", fileName: "rust.kpin", fileContent: "{\"title\":\"Rust\"}" }],
      ["plugin:koona-mobile|share", { title: "Rust", url: "https://addme.dev/p/rust" }],
    ]);
  });

  it("falls back to Blob download and clipboard copy outside mobile Tauri", async () => {
    state.tauri = false;
    state.mobile = false;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    const createObjectURL = vi.fn(() => "blob:test");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    await expect(share.shareListFile("rust.kpin", "{}", "Rust")).resolves.toBe("downloaded");
    expect(click).toHaveBeenCalledOnce();
    await expect(share.shareListLink("https://addme.dev/p/rust", "Rust")).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://addme.dev/p/rust");
    click.mockRestore();
  });

  it("treats Web Share AbortError as cancelled, falls back on other share errors, and fails if clipboard is missing", async () => {
    state.tauri = false;
    state.mobile = false;
    const abort = Object.assign(new Error("User cancelled"), { name: "AbortError" });
    const shareFn = vi.fn(async () => {
      throw abort;
    });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", { value: shareFn, configurable: true });
    Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    Object.defineProperty(URL, "createObjectURL", { value: () => "blob:test", configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: () => {}, configurable: true });

    await expect(share.shareListFile("rust.kpin", "{}", "Rust")).resolves.toBe("cancelled");
    await expect(share.shareListLink("https://addme.dev/p/rust", "Rust")).resolves.toBe("cancelled");
    expect(click).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();

    shareFn.mockRejectedValue(new Error("Share not allowed"));
    await expect(share.shareListFile("rust.kpin", "{}", "Rust")).resolves.toBe("downloaded");
    await expect(share.shareListLink("https://addme.dev/p/rust", "Rust")).resolves.toBe("copied");
    expect(click).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("https://addme.dev/p/rust");

    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await expect(share.shareListLink("https://addme.dev/p/rust", "Rust")).rejects.toThrow("Clipboard unavailable");
    click.mockRestore();
  });
});
