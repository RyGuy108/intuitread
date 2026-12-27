// Pages are drawn one worker message at a time, so drawing the next pages together with the one
// being read makes the reader wait for all of them. The pages in view go first.

let drawing = 0;
let waiting: Array<() => void> = [];

/** Say that a page in view is being drawn. Call what it returns once it is done or given up. */
export function drawFirst(): () => void {
  drawing += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    drawing -= 1;
    if (drawing) return;
    const next = waiting;
    waiting = [];
    next.forEach((go) => go());
  };
}

/** Resolves when no page in view is being drawn. */
export function afterPagesInView(): Promise<void> {
  // A moment first, as the pages in view may only be about to start.
  return new Promise<void>((go) => setTimeout(go, 0)).then(() => (drawing ? new Promise<void>((go) => waiting.push(go)) : undefined));
}
