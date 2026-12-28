/** The answer being written now, and the queued request it belongs to. */
export interface LiveAnswer {
  id: string;
  text: string;
  /** What it is doing, when it was asked to change something in the library. */
  doing?: string;
  /** All of it is written, and it is being compared with the paper. */
  checking?: boolean;
}

/**
 * Holds the answer outside React's state, so that each new word redraws the answer alone and not
 * the paper's pages beside it.
 */
export class LiveAnswerStore {
  private current: LiveAnswer | null = null;
  private listeners = new Set<() => void>();

  get = (): LiveAnswer | null => this.current;

  set(answer: LiveAnswer): void {
    this.current = answer;
    for (const listener of this.listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/**
 * Markdown that stops part way, made fit to show: a formula or [[link]] is held back until it is
 * complete, since half of one shows as an error, and open bold text is closed.
 */
export function showable(markdown: string): string {
  let text = markdown;
  const fences = text.split("```").length - 1;
  if (fences % 2) return text; // inside a code block everything is literal

  const blocks = text.split("$$");
  if (blocks.length % 2 === 0) return blocks.slice(0, -1).join("$$").trimEnd();

  const from = Math.max(text.lastIndexOf("\n") + 1, text.lastIndexOf("$$") + 2);
  let line = text.slice(from);
  // "$" followed by a digit is as likely a price; a real formula is at most briefly unformatted.
  const dollars = [...line.matchAll(/(?<!\\)\$/g)].map((match) => match.index);
  if (dollars.length % 2 && !/^\$\d/.test(line.slice(dollars.at(-1)))) line = line.slice(0, dollars.at(-1));
  const link = line.lastIndexOf("[[");
  if (link >= 0 && !line.includes("]]", link)) line = line.slice(0, link);
  if ((line.split("**").length - 1) % 2) line = /\*\*\s*$/.test(line) ? line.replace(/\*\*\s*$/, "") : `${line.trimEnd()}**`;
  text = text.slice(0, from) + line;
  return text;
}
