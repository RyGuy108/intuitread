/** One step of something the AI is working on, and about how long it takes. */
export interface WorkStep {
  key: string;
  label: string;
  seconds: number;
}

/** The step reached after so many seconds, for work that does not say how far it is. The last one
 * lasts until the work ends. */
export function stepAt(steps: WorkStep[], elapsed: number): { index: number; since: number } {
  let since = elapsed;
  for (let index = 0; index < steps.length - 1; index++) {
    if (since < steps[index].seconds) return { index, since };
    since -= steps[index].seconds;
  }
  return { index: steps.length - 1, since };
}

/**
 * An estimate of how much is done, in whole percent. Each step has a share of the bar as large as
 * its share of the usual time. Within a step the bar slows down as it nears the end of that share,
 * so it keeps moving when a step takes longer than usual, and never goes back or claims to be done.
 */
export function percentDone(steps: WorkStep[], index: number, since: number): number {
  const total = steps.reduce((sum, step) => sum + step.seconds, 0);
  const before = steps.slice(0, index).reduce((sum, step) => sum + step.seconds, 0);
  const { seconds } = steps[index];
  const within = seconds * (1 - Math.exp((-1.6 * Math.max(0, since)) / seconds));
  return Math.min(99, Math.floor((100 * (before + within)) / total));
}
