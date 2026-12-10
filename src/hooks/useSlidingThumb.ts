import { DependencyList, useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Measures the active option inside a segmented control via bounding rects (supporting wrapped
 * children such as `<Hint>`) and drives an `aria-hidden` gliding pill thumb (`translateX` +
 * `width`). Snaps immediately on initial mount and container resizes; glides smoothly across
 * selection changes.
 */
export function useSlidingThumb<T extends HTMLElement = HTMLDivElement>(
  activeSelector: string,
  animateDeps: DependencyList,
  snapDeps: DependencyList = [],
) {
  const containerRef = useRef<T>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const selectorRef = useRef(activeSelector);
  selectorRef.current = activeSelector;
  const lastContainerRef = useRef<T | null>(null);
  const lastSnapRef = useRef<DependencyList>(snapDeps);
  const [measured, setMeasured] = useState(false);

  const place = useCallback((instant: boolean) => {
    const container = containerRef.current;
    const thumb = thumbRef.current;
    if (!container || !thumb) return false;
    const active = container.querySelector<HTMLElement>(selectorRef.current);
    if (!active) {
      thumb.removeAttribute("data-ready");
      return false;
    }
    const cBox = container.getBoundingClientRect();
    const aBox = active.getBoundingClientRect();
    if (cBox.width <= 0 || aBox.width <= 0) {
      thumb.removeAttribute("data-ready");
      return false;
    }

    const left = aBox.left - cBox.left;
    const width = aBox.width;
    if (instant) {
      thumb.setAttribute("data-measuring", "");
      thumb.style.transform = `translateX(${left}px)`;
      thumb.style.width = `${width}px`;
      thumb.setAttribute("data-ready", "");
      void thumb.offsetWidth;
      thumb.removeAttribute("data-measuring");
    } else {
      thumb.style.transform = `translateX(${left}px)`;
      thumb.style.width = `${width}px`;
      thumb.setAttribute("data-ready", "");
    }
    return true;
  }, []);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const mountedNew = container !== lastContainerRef.current;
    const prevSnap = lastSnapRef.current;
    const snapChanged =
      prevSnap.length !== snapDeps.length || snapDeps.some((value, index) => !Object.is(value, prevSnap[index]));
    lastContainerRef.current = container;
    lastSnapRef.current = snapDeps;
    if (!container) {
      setMeasured(false);
      return;
    }
    const ok = place(mountedNew || snapChanged);
    setMeasured(ok);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, ...animateDeps, ...snapDeps]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let alive = true;
    const sync = () => {
      if (!alive) return;
      setMeasured(place(true));
    };
    const fontsReady = (document as Document & { fonts?: FontFaceSet }).fonts?.ready;
    void fontsReady?.then(sync).catch(() => {});

    if (typeof ResizeObserver === "undefined") return () => {
      alive = false;
    };
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    for (const item of container.querySelectorAll<HTMLElement>('[role="tab"], button')) observer.observe(item);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [place, ...snapDeps]);

  return { containerRef, thumbRef, measured };
}
