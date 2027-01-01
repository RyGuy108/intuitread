import { forget, keep } from "./durable";

/**
 * Where the writer was in a notebook, kept in this browser as it changes, so that leaving the app,
 * or a crash, never loses it. The scroll is kept as the block at the top of the view, which holds
 * whatever the width of the window is next time.
 */
export interface NotebookPlace {
  /** The caret or the selection, once the writer has put it somewhere. */
  selection?: { from: number; to: number };
  /** The block at the top, counted from 0, and how far into it the view starts; -1 is the title. */
  scroll?: { block: number; offset: number };
  /** What was open: the part of the panel beside a paper, and what stands beside the writing. */
  part?: "write" | "notes" | "find" | "references" | "figures" | "trail" | "ask";
  side?: "notes" | "find" | "references" | "figures" | "trail" | "ask";
  tab?: "all" | "pinned" | "relevant";
  search?: string;
  /** The notes listed are those of its own folder alone. */
  ownFolder?: boolean;
  /** Find looks in all folders. */
  findAll?: boolean;
  /** Whether the outline is shown, and the notes beside the writing are folded away. */
  outline?: boolean;
  folded?: boolean;
}

const key = (id: string) => `intuitread.notebook.place.${id}`;

export function readPlace(id: string): NotebookPlace {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key(id)) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

export function keepPlace(id: string, change: NotebookPlace): void {
  keep(key(id), { ...readPlace(id), ...change, at: Date.now() });
}

export const forgetPlace = (id: string) => forget(key(id));

const blocksIn = (view: HTMLElement) => [...(view.querySelector(".nbWriting")?.children ?? [])];

/** Null while the writing is not on screen. */
export function scrollPlace(view: HTMLElement): NotebookPlace["scroll"] | null {
  if (!view.clientHeight) return null;
  const top = view.getBoundingClientRect().top;
  const blocks = blocksIn(view);
  if (!blocks.length || blocks[0].getBoundingClientRect().top >= top) return { block: -1, offset: view.scrollTop };
  const block = blocks.findIndex((each) => each.getBoundingClientRect().bottom > top);
  const at = block < 0 ? blocks.length - 1 : block;
  return { block: at, offset: top - blocks[at].getBoundingClientRect().top };
}

/** Scrolls there, or to the end when the notebook has become shorter. False while off screen. */
export function scrollToPlace(view: HTMLElement, { block, offset }: NonNullable<NotebookPlace["scroll"]>): boolean {
  if (!view.clientHeight) return false;
  const blocks = blocksIn(view);
  const at = blocks[Math.min(block, blocks.length - 1)];
  if (block < 0 || !at) view.scrollTop = offset;
  else view.scrollTop += at.getBoundingClientRect().top - view.getBoundingClientRect().top + Math.min(offset, at.getBoundingClientRect().height);
  return true;
}
