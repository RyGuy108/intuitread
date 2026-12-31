"use client";

const SPLIT_KEY = "intuitread.notebooks.split";
const EVEN = 0.5;
/** Neither notebook gets narrower than this part of the window. */
const LEAST = 0.28;
const STEP = 0.02;

export const clampSplit = (split: number) => (Number.isFinite(split) ? Math.min(1 - LEAST, Math.max(LEAST, split)) : EVEN);

/** The first notebook's part of the width, as it was left. */
export function readSplit(): number {
  try {
    return clampSplit(Number(window.localStorage.getItem(SPLIT_KEY) || EVEN));
  } catch {
    return EVEN;
  }
}

function keepSplit(split: number): void {
  try {
    window.localStorage.setItem(SPLIT_KEY, String(split));
  } catch {
    // storage is blocked: it is even next time
  }
}

/** The line between two notebooks, to drag. A double click makes them even again. */
export function NotebookDivider({ pair, split, onSplit }: { pair: React.RefObject<HTMLElement | null>; split: number; onSplit: (split: number) => void }) {
  const change = (wanted: number) => {
    const next = clampSplit(wanted);
    onSplit(next);
    keepSplit(next);
  };
  function start(event: React.PointerEvent) {
    event.preventDefault();
    const box = pair.current!.getBoundingClientRect();
    const onMove = (move: PointerEvent) => change((move.clientX - box.left) / box.width);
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
    <div className="nbDivider">
      <div
        className="resizeHandle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Width of the two notebooks"
        aria-valuemin={LEAST * 100}
        aria-valuemax={(1 - LEAST) * 100}
        aria-valuenow={Math.round(split * 100)}
        tabIndex={0}
        title="Drag to resize, double-click to make them even"
        onPointerDown={start}
        onDoubleClick={() => change(EVEN)}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") change(split - STEP);
          if (event.key === "ArrowRight") change(split + STEP);
        }}
      />
    </div>
  );
}
