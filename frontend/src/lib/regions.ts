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
): InkGrid {
  const cols = Math.ceil(width / cellPx);
  const rows = Math.ceil(height / cellPx);
  const ink = new Uint8Array(cols * rows);
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y / cellPx) * cols;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const luminance = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      if (pixels[i + 3] > 0 && luminance < 200) ink[row + Math.floor(x / cellPx)] = 1;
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

/** Large ink groups left after the text is erased: figures, plots, diagrams. */
export function figureBoxes(grid: InkGrid, pageWidth: number): Box[] {
  return inkBlocks(grid, 3, 3).filter((box) => {
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    return width >= Math.max(40, pageWidth * 0.12) && height >= 36;
  });
}
