"use client";

import { useState } from "react";

import { setSideWidth, type Side, SIDES } from "@/lib/side-width";

const STEP = 20;
const LABELS: Record<Side, string> = { folders: "Width of the folders", notebook: "Width of the panel beside the notebook" };

/** The inner edge of a side, to drag. A double click puts it back where it was at first. */
export function SideHandle({ side }: { side: Side }) {
  const [now, setNow] = useState<number | undefined>(undefined);
  // The folders are at the left of the page and grow to the right; the notebook's panel the other way.
  const way = side === "folders" ? 1 : -1;
  const widthOf = (handle: HTMLElement) => handle.parentElement!.offsetWidth;

  function start(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const from = { x: event.clientX, width: widthOf(handle) };
    const onMove = (move: PointerEvent) => setSideWidth(side, from.width + (move.clientX - from.x) * way);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("resizing");
      setNow(widthOf(handle));
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  return (
    <div
      className="resizeHandle sideHandle"
      role="separator"
      aria-orientation="vertical"
      aria-label={LABELS[side]}
      aria-valuemin={SIDES[side].least}
      aria-valuemax={SIDES[side].most}
      aria-valuenow={now}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onFocus={(event) => setNow(widthOf(event.currentTarget))}
      onPointerDown={start}
      onDoubleClick={() => setSideWidth(side, null)}
      onKeyDown={(event) => {
        const step = event.key === "ArrowRight" ? STEP : event.key === "ArrowLeft" ? -STEP : 0;
        if (!step) return;
        event.preventDefault();
        setSideWidth(side, widthOf(event.currentTarget) + step * way);
        setNow(widthOf(event.currentTarget));
      }}
    />
  );
}
