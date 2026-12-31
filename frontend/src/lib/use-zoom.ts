"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { clampZoom, stepZoom, wheelFactor, zoomKey } from "./zoom";

/** A place on a page, as fractions of it. */
interface Place {
  page: HTMLElement;
  x: number;
  y: number;
}

/** How long after the last pinch movement the pages are drawn again at their new size. */
const SETTLE_MS = 160;

/** Safari reports a trackpad pinch with events of its own. */
interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/**
 * The paper's zoom: a pinch on a trackpad or touch screen, Ctrl or Cmd with the wheel, plus, minus
 * or 0, and the toolbar. What is under the pointer stays there.
 *
 * While fingers move, only the `--zoom` CSS property changes, which stretches the pages already
 * drawn. `scale` follows once they rest, and the pages are then drawn sharp.
 */
export function useZoom(
  pagesRef: RefObject<HTMLElement | null>,
  {
    ready,
    chosen,
    starting,
    inUse,
    snug,
  }: {
    ready: boolean;
    /** The size that the reader likes, and the one to start at, which can be smaller so that it fits. */
    chosen: () => number;
    starting: () => number;
    /** The keys are only for a paper in use, as there can be another beside it. */
    inUse: boolean;
    /** With little room, all of a page's width stays in view, at the size the reader likes at most. */
    snug: boolean;
  },
) {
  const [scale, setScale] = useState(starting);
  const live = useRef(scale);
  /** The size that was made to fit, and what it was chosen to be. Any other size was chosen by hand. */
  const [own] = useState(() => ({ chosen: chosen(), fitted: scale }));
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (!ready) return;
    live.current = scale;
    pagesRef.current?.style.setProperty("--zoom", String(scale));
  }, [pagesRef, ready, scale]);

  /** The place on a page that is at this point of the window, or the nearest page's. */
  const placeAt = useCallback(
    (x: number, y: number): Place | null => {
      const pages = Array.from(pagesRef.current?.querySelectorAll<HTMLElement>(".pdfPage") ?? []);
      const page = pages.find((each) => each.getBoundingClientRect().bottom >= y) ?? pages.at(-1);
      if (!page) return null;
      const box = page.getBoundingClientRect();
      // Beside or between pages, the page's nearest edge is what stays put.
      const within = (value: number) => Math.min(1, Math.max(0, value));
      return { page, x: within((x - box.left) / box.width), y: within((y - box.top) / box.height) };
    },
    [pagesRef],
  );

  const show = useCallback(
    (next: number, place: Place | null, x: number, y: number) => {
      const element = pagesRef.current;
      if (!element) return;
      live.current = clampZoom(next);
      element.style.setProperty("--zoom", String(live.current));
      if (!place) return;
      const box = place.page.getBoundingClientRect();
      element.scrollBy({
        left: box.left + place.x * box.width - x,
        top: box.top + place.y * box.height - y,
        behavior: "instant",
      });
    },
    [pagesRef],
  );

  /** Zoom at once, from the toolbar or the keyboard, keeping the middle of the view. */
  const zoomTo = useCallback(
    (next: number) => {
      const box = pagesRef.current?.getBoundingClientRect();
      if (!box) return;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 3;
      const at = placeAt(x, y);
      // From where that place is, not from the point asked for, which may be beside the page.
      const page = at?.page.getBoundingClientRect();
      show(next, at, page && at ? page.left + at.x * page.width : x, page && at ? page.top + at.y * page.height : y);
      setScale(live.current);
    },
    [pagesRef, placeAt, show],
  );

  const step = useCallback((direction: 1 | -1) => zoomTo(stepZoom(live.current, direction)), [zoomTo]);

  /** The size that the reader chose, whether or not there is room for it now. */
  const choice = useCallback(() => (live.current === own.fitted ? own.chosen : live.current), [own]);

  /** As large as the page can be with all of its width in view, and its margin notes if asked. */
  const whole = useCallback((withMargin: boolean) => {
    const element = pagesRef.current;
    if (!element?.clientWidth) return null; // hidden
    const style = getComputedStyle(element);
    const room = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    let next = Infinity;
    for (const row of element.querySelectorAll<HTMLElement>(".pageRow")) {
      const page = row.querySelector<HTMLElement>(".pdfPage");
      const margin = row.querySelector<HTMLElement>(".marginColumn");
      if (!page) continue;
      const beside = withMargin && margin?.offsetWidth ? parseFloat(getComputedStyle(margin).width) + parseFloat(getComputedStyle(row).columnGap) : 0;
      next = Math.min(next, (room - beside) / (page.offsetWidth / live.current));
    }
    // Rounded down, so that a fraction of a pixel does not bring up a scroll bar.
    return Number.isFinite(next) ? Math.floor(next * 100) / 100 : null;
  }, [pagesRef]);
  const fit = useCallback(() => {
    const next = whole(true);
    if (next) zoomTo(next);
  }, [whole, zoomTo]);

  const resting = useCallback(() => {
    const element = pagesRef.current;
    if (settle.current) clearTimeout(settle.current);
    element?.classList.add("zooming");
    settle.current = setTimeout(() => {
      settle.current = null;
      element?.classList.remove("zooming");
      setScale(live.current);
    }, SETTLE_MS);
  }, [pagesRef]);

  useEffect(() => {
    const element = pagesRef.current;
    if (!ready || !snug || !element) return;
    let most = Infinity;
    const keepWhole = () => {
      const now = whole(false);
      if (now === null) return;
      // Made larger by hand, to look at a part of the page: it stays so.
      const partly = live.current > most && live.current !== own.fitted;
      most = now;
      if (partly) return;
      const chosen = choice();
      const next = clampZoom(Math.min(chosen, now));
      if (next !== live.current) {
        const box = element.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top];
        show(next, placeAt(x, y), x, y);
        resting();
      }
      Object.assign(own, { chosen, fitted: live.current });
    };
    const watch = new ResizeObserver(keepWhole);
    watch.observe(element);
    return () => {
      watch.disconnect();
      if (element.isConnected && choice() !== live.current) zoomTo(choice());
    };
  }, [pagesRef, ready, snug, own, choice, whole, show, placeAt, resting, zoomTo]);

  useEffect(() => {
    const element = pagesRef.current;
    if (!ready || !element) return;

    // Several events can come between two frames; the pages are laid out once for all of them.
    let frame = 0;
    let factor = 1;
    let pointer = { x: 0, y: 0 };
    const zoomBy = (by: number, x: number, y: number) => {
      factor *= by;
      pointer = { x, y };
      resting();
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const { x, y } = pointer;
        const place = placeAt(x, y);
        const box = place?.page.getBoundingClientRect();
        const by = factor;
        factor = 1;
        if (place && box) show(live.current * by, place, box.left + place.x * box.width, box.top + place.y * box.height);
      });
    };

    // Browsers send a trackpad pinch as a wheel event with Ctrl held.
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomBy(wheelFactor(event), event.clientX, event.clientY);
    };

    let before = 1;
    let touching = false;
    const onGesture = (raw: Event) => {
      const event = raw as GestureEvent;
      event.preventDefault();
      if (touching) return; // an iPad sends both kinds
      if (event.type === "gesturestart") before = 1;
      else zoomBy(event.scale / before, event.clientX, event.clientY);
      before = event.type === "gesturestart" ? 1 : event.scale;
    };

    let pinch: { distance: number; scale: number; place: Place | null } | null = null;
    const fingers = ({ touches: [a, b] }: TouchEvent) => ({
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
    });
    const onTouchStart = (event: TouchEvent) => {
      touching = true;
      if (event.touches.length !== 2) return;
      const { distance, x, y } = fingers(event);
      pinch = { distance, scale: live.current, place: placeAt(x, y) };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const { distance, x, y } = fingers(event);
      resting();
      show((pinch.scale * distance) / pinch.distance, pinch.place, x, y);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.touches.length < 2) pinch = null;
      touching = event.touches.length > 0;
    };

    const active = { passive: false };
    element.addEventListener("wheel", onWheel, active);
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, active);
    element.addEventListener("touchend", onTouchEnd);
    element.addEventListener("touchcancel", onTouchEnd);
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    for (const name of gestures) element.addEventListener(name, onGesture, active);
    return () => {
      cancelAnimationFrame(frame);
      if (settle.current) clearTimeout(settle.current);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("touchcancel", onTouchEnd);
      for (const name of gestures) element.removeEventListener(name, onGesture);
    };
  }, [pagesRef, ready, placeAt, show, resting]);

  useEffect(() => {
    if (!inUse) return;
    const onKey = (event: KeyboardEvent) => {
      const zoom = zoomKey(event);
      // In the side panel or a dialog the browser's own zoom still makes the text larger.
      if (!zoom || (event.target as HTMLElement).closest(".sidePanel, [role=dialog]") || !pagesRef.current?.offsetWidth) return;
      event.preventDefault();
      if (zoom === "fit") fit();
      else step(zoom === "in" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pagesRef, inUse, fit, step]);

  return { scale, choice, step, fit };
}
