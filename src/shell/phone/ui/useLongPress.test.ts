// @vitest-environment jsdom
import { act, createElement, type PointerEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS, longPressFired, useLongPress } from "./useLongPress";

type Press = ReturnType<typeof useLongPress>;
let root: Root | null = null;
let press: Press;
const onLongPress = vi.fn();
const onEnd = vi.fn();

const Pressable = () => {
  press = useLongPress(onLongPress, onEnd);
  return null;
};
/** A pointer event as the handlers read it. */
const at = (pointerId: number, isPrimary = true, x = 100, y = 100) => ({ pointerId, isPrimary, clientX: x, clientY: y }) as unknown as PointerEvent;
/** The finger lifting, as the window hears it. */
const liftOnWindow = (pointerId: number) => window.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId }));

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
  act(() => root!.render(createElement(Pressable)));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
  onLongPress.mockReset();
  onEnd.mockReset();
});

describe("a long press", () => {
  it("fires once the first finger stays, and is known as fired until that finger lifts", () => {
    press.onPointerDown(at(1));
    expect(longPressFired(1)).toBe(false);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(longPressFired(1)).toBe(true);
    press.onPointerUp(at(1));
    expect(onEnd).toHaveBeenCalledTimes(1);
    liftOnWindow(1);
    expect(longPressFired(1)).toBe(false);
  });

  it("forgets the fired press when the finger lifts elsewhere (another element took it)", () => {
    press.onPointerDown(at(2));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    press.onLostPointerCapture(at(2));
    expect(longPressFired(2)).toBe(true);
    liftOnWindow(2);
    expect(longPressFired(2)).toBe(false);
  });

  it("ignores a second finger: it starts no timer, and its lift ends nothing", () => {
    press.onPointerDown(at(3));
    press.onPointerDown(at(4, false));
    press.onPointerUp(at(4, false));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(longPressFired(4)).toBe(false);
    press.onPointerUp(at(4, false));
    expect(onEnd).not.toHaveBeenCalled();
    press.onPointerUp(at(3));
    expect(onEnd).toHaveBeenCalledTimes(1);
    liftOnWindow(3);
  });

  it("leaves no timer behind when a new press starts before the last one lifted here", () => {
    press.onPointerDown(at(5));
    press.onPointerDown(at(6));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(longPressFired(5)).toBe(false);
    expect(longPressFired(6)).toBe(true);
    liftOnWindow(6);
  });

  it("is not a press once the finger moves past the slop, nor when another finger moves", () => {
    press.onPointerDown(at(7));
    press.onPointerMove(at(8, false, 200, 200));
    press.onPointerMove(at(7, true, 130, 100));
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
  });
});
