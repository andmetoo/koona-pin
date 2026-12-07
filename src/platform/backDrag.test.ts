import { describe, expect, it, vi } from "vitest";
import { backDrag, onBack, openPlace, swipeGoesBack } from "./back";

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
});
