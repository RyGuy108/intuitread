import type { JSONContent } from "@tiptap/core";

import { ApiError, client } from "./api";
import { forget, keep } from "./durable";
import { announceWriting } from "./notebook-windows";

/** Where the writing stands: "changed" means someone wrote in another window meanwhile, and
 * "deleted" that the notebook is no longer there. */
export type SaveStatus = "saved" | "unsaved" | "saving" | "failed" | "changed" | "deleted";

const WAIT_MS = 800;
/** Someone who never stops typing is saved this often. */
const MOST_MS = 5_000;
const AGAIN_MS = 5_000;

const draftKey = (id: string) => `intuitread.notebook.${id}`;

interface Draft {
  content: JSONContent;
  revision: number;
}

/** What was written in this browser and has not reached the server. */
export function unsavedWriting(id: string): Draft | null {
  try {
    const draft = JSON.parse(window.localStorage.getItem(draftKey(id)) ?? "null") as Draft | null;
    return draft?.content && typeof draft.revision === "number" ? draft : null;
  } catch {
    return null;
  }
}

export function forgetWriting(id: string): void {
  forget(draftKey(id));
}

function keepWriting(id: string, draft: Draft): void {
  keep(draftKey(id), { ...draft, at: Date.now() });
}

/** Saves still on their way when their page was left, for the next page to wait for. */
const leaving = new Map<string, Promise<unknown>>();
export const lastSave = (id: string): Promise<unknown> => leaving.get(id) ?? Promise.resolve();

/** Saves a notebook a moment after each change, one save at a time, and keeps trying. */
export class NotebookSaver {
  private read: (() => JSONContent) | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private stopped = false;
  /** When the oldest change that is not saved was made. */
  private since = 0;

  constructor(
    readonly id: string,
    private revision: number,
    private onStatus: (status: SaveStatus, words?: number) => void,
    private send = client.saveNotebook,
    private ask: (id: string) => Promise<{ content: unknown; revision: number }> = client.notebook,
  ) {}

  /** The version on screen, as the server knows it. */
  get at(): number {
    return this.revision;
  }

  /** Whether there is writing on screen that the server doesn't have. */
  get behind(): boolean {
    return this.read !== null || this.running !== null || this.stopped;
  }

  /** The writing on screen is now a later version, which another window saved. */
  follow(revision: number): void {
    this.revision = revision;
  }

  /** `read` gives the document when it is time to save, so that typing costs nothing. */
  change(read: () => JSONContent): void {
    if (this.stopped) return;
    if (!this.read) this.since = Date.now();
    this.read = read;
    if (!this.running) this.onStatus("unsaved");
    this.wait(Math.max(0, Math.min(WAIT_MS, this.since + MOST_MS - Date.now())));
  }

  private wait(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), ms);
  }

  /** Save now what has not been saved. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.running ??= this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** Keep the unsaved writing in this browser: the page is closing and may not get to save it. */
  keep(): void {
    if (this.read && !this.stopped) keepWriting(this.id, { content: this.read(), revision: this.revision });
  }

  /** The page is left: save what is left, and let the next page wait for that. */
  leave(): void {
    const done = this.flush();
    leaving.set(this.id, done);
    void done.finally(() => leaving.get(this.id) === done && leaving.delete(this.id));
    this.onStatus = () => undefined;
  }

  private async run(): Promise<void> {
    while (this.read && !this.stopped) {
      const read = this.read;
      const content = read();
      this.read = null;
      this.onStatus("saving");
      keepWriting(this.id, { content, revision: this.revision });
      try {
        const saved = await this.send(this.id, content, this.revision);
        this.revision = saved.revision;
        forgetWriting(this.id);
        announceWriting(this.id, saved.revision);
        this.onStatus(this.read ? "unsaved" : "saved", saved.words);
      } catch (caught) {
        this.read ??= read;
        if (caught instanceof ApiError && caught.status === 409) {
          // The same writing, saved by the window that this one was opened from, is no conflict.
          const saved = await this.ask(this.id).catch(() => null);
          if (saved && saved.revision > this.revision && JSON.stringify(saved.content) === JSON.stringify(content)) {
            this.revision = saved.revision;
            if (this.read === read) this.read = null;
            forgetWriting(this.id);
            this.onStatus(this.read ? "unsaved" : "saved");
            continue;
          }
          this.stopped = true;
          this.onStatus("changed");
          return;
        }
        if (caught instanceof ApiError && caught.status === 404) {
          this.stopped = true;
          this.onStatus("deleted");
          return;
        }
        this.onStatus("failed");
        // Too long, or signed out: trying again won't help until something changes.
        if (!(caught instanceof ApiError) || caught.status === 0 || caught.status >= 500) this.wait(AGAIN_MS);
        return;
      }
    }
  }
}
