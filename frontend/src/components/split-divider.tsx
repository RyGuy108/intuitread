"use client";

import { useRef, useState } from "react";

/** Neither side gets narrower than this part of the window. */
const LEAST = 0.28;
const STEP = 0.02;
/** The part of the width that the first side has. A paper needs more of it than what is written about it. */
const EVEN = { notebooks: 0.5, papers: 0.5, paper: 0.62 };
export type Pair = keyof typeof EVEN;
const KEYS: Record<Pair, string> = { notebooks: "intuitread.notebooks.split", papers: "intuitread.papers.split", paper: "intuitread.paper.split" };

export const clampSplit = (split: number, even = EVEN.notebooks) => (Number.isFinite(split) ? Math.min(1 - LEAST, Math.max(LEAST, split)) : even);

function readSplit(pair: Pair): number {
  try {
    return clampSplit(Number(window.localStorage.getItem(KEYS[pair]) || EVEN[pair]), EVEN[pair]);
  } catch {
    return EVEN[pair]; // storage is blocked
  }
}

/**
 * How the width is shared, as it was left for this kind of pair. A paper keeps its part of it when
 * it and a notebook change sides, so `flipped` says that it is the second one.
 */
export function useSplit(pair: Pair, flipped: boolean): [split: number, change: (split: number | null) => void] {
  const [splits, setSplits] = useState(() => ({ notebooks: readSplit("notebooks"), papers: readSplit("papers"), paper: readSplit("paper") }));
  const turn = (split: number) => (flipped ? 1 - split : split);
  return [
    turn(splits[pair]),
    (wanted) => {
      const next = wanted === null ? EVEN[pair] : turn(clampSplit(wanted));
      setSplits({ ...splits, [pair]: next });
      try {
        window.localStorage.setItem(KEYS[pair], String(next));
      } catch {
        // storage is blocked: it is as at first next time
      }
    },
  ];
}

/** The line between two sides, to drag. A double click puts it back where it was at first. */
export function SplitDivider({ split, onSplit }: { split: number; onSplit: (split: number | null) => void }) {
  const line = useRef<HTMLDivElement>(null);
  function start(event: React.PointerEvent) {
    event.preventDefault();
    const box = line.current!.parentElement!.getBoundingClientRect();
    const onMove = (move: PointerEvent) => onSplit((move.clientX - box.left) / box.width);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("resizing");
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  return (
    <div ref={line} className="sideDivider">
      <div
        className="resizeHandle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Width of the two sides"
        aria-valuemin={LEAST * 100}
        aria-valuemax={(1 - LEAST) * 100}
        aria-valuenow={Math.round(split * 100)}
        tabIndex={0}
        title="Drag to resize, double-click to reset"
        onPointerDown={start}
        onDoubleClick={() => onSplit(null)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") onSplit(split - STEP);
          if (event.key === "ArrowRight") onSplit(split + STEP);
        }}
      />
    </div>
  );
}
