import { describe, expect, it, vi } from "vitest";
import { cancelBackDrag, goBack, onBack, openPlace, swipeGoesBack, backDrag } from "./back";

describe("swipeGoesBack", () => {
  it("goes back past 40 % of the width, or on a flick to the right", () => {
    expect(swipeGoesBack(170, 0, 400)).toBe(true);
    expect(swipeGoesBack(150, 0, 400)).toBe(false);
    expect(swipeGoesBack(40, 600, 400)).toBe(true);
    // A flick that has hardly moved is a tap at the edge.
    expect(swipeGoesBack(10, 600, 400)).toBe(false);
  });

  it("stays on a flick back to the left, however far it went", () => {
    expect(swipeGoesBack(300, -400, 400)).toBe(false);
  });
});

describe("backDrag", () => {
  it("lets the layer on top follow the finger and decide on the lift", () => {
    const move = vi.fn();
    const end = vi.fn();
    const offBelow = onBack(() => true, openPlace(), () => ({ move: vi.fn(), end: vi.fn() }));
    const offTop = onBack(() => true, openPlace(), () => ({ move, end }));
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    expect(backDrag("move", 120, 0, 400)).toBe(true);
    expect(move).toHaveBeenCalledWith(120);
    expect(backDrag("end", 300, 0, 400)).toBe(true);
    expect(end).toHaveBeenCalledWith(true);
    offTop();
    offBelow();
  });

  it("leaves the swipe to the plugin when the layer on top cannot follow it", () => {
    const offStack = onBack(() => true, openPlace(), () => ({ move: vi.fn(), end: vi.fn() }));
    // A sheet over the stack: it closes on Back but does not move with the finger.
    const offSheet = onBack(() => true, openPlace());
    expect(backDrag("begin", 0, 0, 400)).toBe(false);
    expect(backDrag("move", 120, 0, 400)).toBe(false);
    expect(backDrag("end", 300, 0, 400)).toBe(false);
    offSheet();
    offStack();
  });

  it("brings the screen back when the system cancels the swipe", () => {
    const end = vi.fn();
    const off = onBack(() => true, openPlace(), () => ({ move: vi.fn(), end }));
    backDrag("begin", 0, 0, 400);
    expect(backDrag("cancel", 300, 0, 400)).toBe(true);
    expect(end).toHaveBeenCalledWith(false);
    off();
  });

  it("ignores closing layers (active=false) and cancels active drag when a higher layer opens or owner unmounts", () => {
    const stackEnd = vi.fn();
    const offStack = onBack(() => true, openPlace(), () => ({ move: vi.fn(), end: stackEnd }));
    let closingActive = false;
    const offClosing = onBack(() => true, openPlace(), undefined, () => closingActive);

    // Closing overlay is ignored so lower stack drag still runs.
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    expect(backDrag("move", 100, 0, 400)).toBe(true);

    // Higher active overlay cancels in-flight drag immediately and consumes its end so fallback back stays inert.
    const offOverlay = onBack(() => true, openPlace());
    expect(stackEnd).toHaveBeenCalledWith(false);
    expect(backDrag("move", 150, 0, 400)).toBe(false);
    expect(backDrag("end", 350, 0, 400)).toBe(true);
    offOverlay();

    // Drag committed via goBack completes cleanly; unmounting cancels an active drag.
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    expect(goBack()).toBe(true);
    expect(stackEnd).toHaveBeenLastCalledWith(true);

    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    offStack();
    expect(stackEnd).toHaveBeenLastCalledWith(false);
    // Unmounting mid-drag consumes the swipe lift ("end") instead of triggering fallback native back().
    expect(backDrag("end", 350, 0, 400)).toBe(true);
    offClosing();
  });

  it("cancels mid-drag when same-place layer supersedes or layer covers mid-gesture, and honors cancelBackDrag", () => {
    const place = openPlace();
    const firstEnd = vi.fn();
    const offFirst = onBack(() => true, place, () => ({ move: vi.fn(), end: firstEnd }));
    expect(backDrag("begin", 0, 0, 400)).toBe(true);

    // Same-place newer registration supersedes the active drag cleanly.
    const secondEnd = vi.fn();
    const secondDrag = { move: vi.fn(), end: secondEnd };
    const offSecond = onBack(() => true, place, () => secondDrag);
    expect(firstEnd).toHaveBeenCalledWith(false);
    expect(backDrag("end", 350, 0, 400)).toBe(true);
    expect(secondEnd).not.toHaveBeenCalled();

    // Higher overlay becoming active mid-drag cancels on next move and consumes lift.
    let overlayActive = false;
    const offOverlay = onBack(() => true, openPlace(), undefined, () => overlayActive);
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    overlayActive = true;
    expect(backDrag("move", 120, 0, 400)).toBe(true);
    expect(secondEnd).toHaveBeenLastCalledWith(false);
    expect(backDrag("end", 350, 0, 400)).toBe(true);
    offOverlay();

    // Explicit cancelBackDrag consumes lingering native end without re-invoking back.
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    cancelBackDrag(secondDrag);
    expect(secondEnd).toHaveBeenCalledTimes(2);
    expect(backDrag("end", 350, 0, 400)).toBe(true);

    offSecond();
    offFirst();
  });

  it("unregisters by entry identity when two handlers share a place", () => {
    const place = openPlace();
    const firstEnd = vi.fn();
    const secondEnd = vi.fn();
    const offFirst = onBack(() => true, place, () => ({ move: vi.fn(), end: firstEnd }));
    const offSecond = onBack(() => true, place, () => ({ move: vi.fn(), end: secondEnd }));
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    offFirst();
    expect(secondEnd).not.toHaveBeenCalled();
    expect(backDrag("end", 300, 0, 400)).toBe(true);
    expect(secondEnd).toHaveBeenCalledWith(true);
    offSecond();
  });

  it("consumes superseded or covered drags on Android goBack without closing covering layers or throwing on abort", () => {
    const coverHandler = vi.fn(() => true);
    const dragHandler = vi.fn(() => true);
    const firstEnd = vi.fn();
    const claim = vi.fn(() => true);

    const lowerHandler = vi.fn(() => true);
    const offLower = onBack(lowerHandler, openPlace());
    const offDrag = onBack(dragHandler, openPlace(), () => ({ move: vi.fn(), end: firstEnd }));
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    // Higher overlay opens mid-swipe -> dragSuperseded = true.
    const offCover = onBack(coverHandler, openPlace());
    expect(firstEnd).toHaveBeenCalledWith(false);
    // Android commits the superseded drag via goBack(claim): must claim Back, return true, and NOT close coverHandler.
    expect(goBack(claim)).toBe(true);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(coverHandler).not.toHaveBeenCalled();
    // Subsequent normal Back closes the covering overlay.
    expect(goBack(claim)).toBe(true);
    expect(coverHandler).toHaveBeenCalledTimes(1);
    offCover();

    // Unmount mid-swipe -> goBack consumes without falling through to lower handler.
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    offDrag();
    expect(goBack(claim)).toBe(true);
    expect(lowerHandler).not.toHaveBeenCalled();

    // Overlay active() turns true before commit (isDragCovered() in goBack) -> cancels drag and consumes commit.
    let activeOverlay = false;
    const lowerEnd = vi.fn();
    const offLowerDrag = onBack(lowerHandler, openPlace(), () => ({ move: vi.fn(), end: lowerEnd }));
    const offLateOverlay = onBack(coverHandler, openPlace(), undefined, () => activeOverlay);
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    activeOverlay = true;
    expect(goBack(claim)).toBe(true);
    expect(lowerEnd).toHaveBeenLastCalledWith(false);
    expect(coverHandler).toHaveBeenCalledTimes(1);
    offLateOverlay();

    // Throwing drag.end(false) must not prevent onBack() from registering the superseding layer.
    const throwingDrag = {
      move: vi.fn(),
      end: vi.fn(() => {
        throw new Error("boom");
      }),
    };
    const offThrow = onBack(dragHandler, openPlace(), () => throwingDrag);
    expect(backDrag("begin", 0, 0, 400)).toBe(true);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const registered = vi.fn(() => true);
    const offRegistered = onBack(registered, openPlace());
    expect(goBack(claim)).toBe(true);
    expect(registered).not.toHaveBeenCalled();
    expect(goBack(claim)).toBe(true);
    expect(registered).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();

    offRegistered();
    offThrow();
    offLowerDrag();
    offLower();
  });
});
