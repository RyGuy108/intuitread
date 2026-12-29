/** How far the paper can be zoomed, as a multiple of the PDF's own size. */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

/** Where the zoom buttons and keys stop. A pinch can end anywhere between. */
const STEPS = [0.5, 0.6, 0.8, 1, 1.2, 1.4, 1.7, 2, 2.5, 3, 4];

export const clampZoom = (scale: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));

/** The next stop in or out from here. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const past = (step: number) => (step - scale) * direction > 0.01;
  return (direction > 0 ? STEPS.find(past) : STEPS.findLast(past)) ?? clampZoom(scale);
}

/** A mouse wheel sends big steps and a trackpad small ones; no single one may jump far. */
const MAX_DELTA = 20;
const LINE_PX = 16;

/** How much one wheel event of a pinch (or of Ctrl and the wheel) changes the zoom. */
export function wheelFactor({ deltaY, deltaMode }: Pick<WheelEvent, "deltaY" | "deltaMode">): number {
  const px = deltaMode ? deltaY * LINE_PX : deltaY;
  return Math.exp(-Math.max(-MAX_DELTA, Math.min(MAX_DELTA, px)) / 100);
}

/** Zoom keys as in a PDF viewer: Cmd or Ctrl with plus, minus or 0. */
export function zoomKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">): "in" | "out" | "fit" | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key === "+" || event.key === "=") return "in";
  if (event.key === "-" || event.key === "_") return "out";
  return event.key === "0" ? "fit" : null;
}

/** Browsers refuse or run out of memory on very large canvases: past this, draw a little less sharp. */
const MAX_CANVAS_PIXELS = 2 ** 24;

/** Canvas pixels per CSS pixel for a page of this size. */
export function canvasRatio(width: number, height: number, deviceRatio: number): number {
  return Math.min(deviceRatio, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
}
