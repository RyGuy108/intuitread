import type { Box } from "./geometry";

/**
 * Find visual blocks (figures, equations, tables) on a rendered page from where the ink is.
 * The page is reduced to a grid of cells; a cell has ink if any pixel in it is dark. Cells within
 * a small distance are joined, and each joined group becomes one block.
 */

export interface InkGrid {
  cols: number;
  rows: number;
  /** Size of a cell in the same units the caller wants boxes in. */
  cell: number;
  ink: Uint8Array;
}

export function inkGrid(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  cellPx: number,
  unitsPerPx: number,
  erase: Box[] = [],
  /** Anything darker than this is ink. */
  darkness = 200,
): InkGrid {
  const cols = Math.ceil(width / cellPx);
  const rows = Math.ceil(height / cellPx);
  const ink = new Uint8Array(cols * rows);
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y / cellPx) * cols;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const luminance = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      if (pixels[i + 3] > 0 && luminance < darkness) ink[row + Math.floor(x / cellPx)] = 1;
    }
  }
  const cell = cellPx * unitsPerPx;
  for (const box of erase) {
    for (let r = Math.max(0, Math.floor(box.top / cell)); r <= Math.min(rows - 1, Math.floor(box.bottom / cell)); r += 1) {
      for (let c = Math.max(0, Math.floor(box.left / cell)); c <= Math.min(cols - 1, Math.floor(box.right / cell)); c += 1) {
        ink[r * cols + c] = 0;
      }
    }
  }
  return { cols, rows, cell, ink };
}

/** Thin horizontal lines at least `length` units long: the rules of a table, the edges of a frame. */
export function findRules(pixels: Uint8ClampedArray, width: number, height: number, unitsPerPx: number, length: number): Box[] {
  const shortest = length / unitsPerPx;
  const thickest = 3 / unitsPerPx;
  const dark = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return pixels[i + 3] > 0 && 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2] < 225;
  };
  // Runs that go on from the row above, by where they start and end.
  let open: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
  const done: typeof open = [];
  const step = Math.max(1, Math.floor(shortest / 4));
  for (let y = 0; y < height; y += 1) {
    const next: typeof open = [];
    // A run this long always covers one of these, so most rows are passed over quickly.
    for (let x = step; x < width; x += step) {
      if (!dark(x, y)) continue;
      let x0 = x;
      while (x0 > 0 && dark(x0 - 1, y)) x0 -= 1;
      let x1 = x;
      while (x1 < width - 1 && dark(x1 + 1, y)) x1 += 1;
      x = Math.max(x, x1);
      if (x1 - x0 < shortest) continue;
      const above = open.find((run) => Math.abs(run.x0 - x0) < 6 && Math.abs(run.x1 - x1) < 6);
      if (above) {
        above.y1 = y;
        next.push(above);
      } else next.push({ x0, x1, y0: y, y1: y });
    }
    done.push(...open.filter((run) => !next.includes(run)));
    open = next;
  }
  return [...done, ...open]
    .filter((run) => run.y1 - run.y0 <= thickest)
    .map((run) => ({ left: run.x0 * unitsPerPx, right: (run.x1 + 1) * unitsPerPx, top: run.y0 * unitsPerPx, bottom: (run.y1 + 1) * unitsPerPx }));
}

/** Connected groups of ink, joining cells up to `reachX`/`reachY` cells apart. */
export function inkBlocks(grid: InkGrid, reachX: number, reachY: number): Box[] {
  const { cols, rows, ink, cell } = grid;
  const seen = new Uint8Array(cols * rows);
  const blocks: Box[] = [];
  for (let start = 0; start < ink.length; start += 1) {
    if (!ink[start] || seen[start]) continue;
    let minC = cols, maxC = 0, minR = rows, maxR = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const index = stack.pop()!;
      const r = Math.floor(index / cols);
      const c = index % cols;
      minC = Math.min(minC, c); maxC = Math.max(maxC, c);
      minR = Math.min(minR, r); maxR = Math.max(maxR, r);
      for (let dr = -reachY; dr <= reachY; dr += 1) {
        const nr = r + dr;
        if (nr < 0 || nr >= rows) continue;
        for (let dc = -reachX; dc <= reachX; dc += 1) {
          const nc = c + dc;
          if (nc < 0 || nc >= cols) continue;
          const next = nr * cols + nc;
          if (ink[next] && !seen[next]) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
    blocks.push({ left: minC * cell, top: minR * cell, right: (maxC + 1) * cell, bottom: (maxR + 1) * cell });
  }
  return blocks;
}

/** The block under a point, or the nearest one within `slack` units. */
export function blockAt(blocks: Box[], x: number, y: number, slack: number): Box | null {
  let best: Box | null = null;
  let bestDistance = slack;
  for (const box of blocks) {
    const dx = Math.max(box.left - x, 0, x - box.right);
    const dy = Math.max(box.top - y, 0, y - box.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance <= bestDistance) {
      best = box;
      bestDistance = distance;
    }
  }
  return best;
}
