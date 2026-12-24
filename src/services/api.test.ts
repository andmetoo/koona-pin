import { afterEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => {
  const callbacks = new Map<string, (event: { payload: unknown }) => void>();
  const unlisten = vi.fn();
  const listen = vi.fn(async (event: string, cb: (event: { payload: unknown }) => void) => {
    callbacks.set(event, cb);
    return () => {
      callbacks.delete(event);
      unlisten();
    };
  });
  return { callbacks, unlisten, listen };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "1.0.0") }));

describe("api event multiplexer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    tauri.callbacks.clear();
    tauri.listen.mockClear();
    tauri.unlisten.mockClear();
  });

  it("shares one Tauri listener across multiple subscribers and refcounts unlisten", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { api } = await import("./api");

    const a = vi.fn();
    const b = vi.fn();
    const offA = api.onBookmarkChanged(a);
    const offB = api.onBookmarkChanged(b);
    await Promise.resolve();

    expect(tauri.listen).toHaveBeenCalledTimes(1);
    expect(tauri.listen).toHaveBeenCalledWith("bookmark-changed", expect.any(Function));

    const payload = { kind: "updated", id: 42, revision: 2, bookmark: null };
    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(a).toHaveBeenCalledWith(payload);
    expect(b).toHaveBeenCalledWith(payload);

    offA();
    await Promise.resolve();
    expect(tauri.unlisten).toHaveBeenCalledTimes(0);

    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);

    offB();
    await Promise.resolve();
    expect(tauri.unlisten).toHaveBeenCalledTimes(1);

    // Re-subscribing after zero listeners starts a fresh underlying listener.
    const offC = api.onBookmarkChanged(a);
    await Promise.resolve();
    expect(tauri.listen).toHaveBeenCalledTimes(2);
    offC();
    await Promise.resolve();
    expect(tauri.unlisten).toHaveBeenCalledTimes(2);
  });

  it("isolates throwing listeners, refcounts identical callbacks, and retries after rejected listen()", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const { api } = await import("./api");

    const shared = vi.fn();
    const throwing = vi.fn(() => {
      throw new Error("boom");
    });
    const after = vi.fn();

    const off1 = api.onBookmarkChanged(shared);
    const off2 = api.onBookmarkChanged(shared);
    const offThrow = api.onBookmarkChanged(throwing);
    const offAfter = api.onBookmarkChanged(after);
    await Promise.resolve();

    const payload = { kind: "updated", id: 9, revision: 1, bookmark: null };
    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(shared).toHaveBeenCalledTimes(2);
    expect(after).toHaveBeenCalledTimes(1);

    // Removing one registration of `shared` leaves the other active.
    off1();
    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(shared).toHaveBeenCalledTimes(3);

    off2();
    offThrow();
    offAfter();
    await Promise.resolve();

    // Rejected listen() does not permanently poison the channel.
    tauri.listen.mockRejectedValueOnce(new Error("init failed"));
    const retryCb = vi.fn();
    const offFail = api.onBookmarkChanged(retryCb);
    await Promise.resolve();
    offFail();

    const offRecovered = api.onBookmarkChanged(retryCb);
    await Promise.resolve();
    expect(tauri.listen).toHaveBeenCalledTimes(3);
    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(retryCb).toHaveBeenCalledTimes(1);
    offRecovered();

    // Unsubscribing before listen() resolves still calls unlisten once listen resolves.
    let resolvePending!: (fn: () => void) => void;
    tauri.listen.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolvePending = resolve;
        }),
    );
    const earlyOff = api.onBookmarksChanged(vi.fn());
    earlyOff();
    const unlistenEarly = vi.fn();
    resolvePending(unlistenEarly);
    await Promise.resolve();
    await Promise.resolve();
    expect(unlistenEarly).toHaveBeenCalledTimes(1);

    // Self-unsubscribing during dispatch does not skip sibling subscribers.
    const selfRemoving = vi.fn();
    let offSelf!: () => void;
    offSelf = api.onBookmarkChanged(() => {
      selfRemoving();
      offSelf();
    });
    const sibling = vi.fn();
    const offSibling = api.onBookmarkChanged(sibling);
    await Promise.resolve();
    tauri.callbacks.get("bookmark-changed")?.({ payload });
    expect(selfRemoving).toHaveBeenCalledTimes(1);
    expect(sibling).toHaveBeenCalledTimes(1);
    offSibling();
    consoleErr.mockRestore();
  });

  it("asks for the backup folders only once their event is heard, and at once with no listener", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { invoke } = await import("@tauri-apps/api/core");
    const asked = vi.mocked(invoke).mockReset().mockResolvedValue([]);
    const { api } = await import("./api");
    await api.getBackupFolders();
    expect(asked).toHaveBeenCalledTimes(1);

    let heard = () => {};
    tauri.listen.mockImplementationOnce((event, cb) => new Promise((resolve) => {
      heard = () => {
        tauri.callbacks.set(event, cb);
        resolve(() => tauri.unlisten());
      };
    }));
    const told = vi.fn();
    const off = api.onBackupFolders(told);
    // The answer to asking may be an event at once: it must find the listener there.
    asked.mockImplementation(async () => {
      tauri.callbacks.get("backup-folder")?.({ payload: ["looked"] });
      return [];
    });
    const list = api.getBackupFolders();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toHaveBeenCalledTimes(1);
    heard();
    await list;
    expect(asked).toHaveBeenCalledTimes(2);
    expect(told).toHaveBeenCalledWith(["looked"]);
    off();
  });
});
