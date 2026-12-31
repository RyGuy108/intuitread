import type { JSONContent } from "@tiptap/core";

import { client } from "./api";
import { clipNodes, type Clip } from "./notebook-clips";
import { lastSave, unsavedWriting } from "./notebook-saver";
import { announceWriting } from "./notebook-windows";

type Papers = ReadonlyArray<{ id: string; title: string }>;

/** The notebooks whose writing is on this page, in view or not. */
const onPage = new Map<string, (clip: Clip) => void>();

/** What is added to this notebook goes through its editor, until the returned stop. */
export function takeAdditions(id: string, add: (clip: Clip) => void): () => void {
  onPage.set(id, add);
  return () => {
    if (onPage.get(id) === add) onPage.delete(id);
  };
}

/** The writing with the clips after it, and an empty line to go on from. */
export function withAtEnd(doc: JSONContent, clips: Clip[], papers: Papers = []): JSONContent {
  const blocks = [...(doc.content ?? [])];
  const last = blocks.at(-1);
  if (last?.type === "paragraph" && !last.content?.length) blocks.pop();
  const added = clips.flatMap((clip) => (clip.type === "citation" ? [{ type: "paragraph", content: clipNodes(clip, papers) }] : clipNodes(clip, papers)));
  return { ...doc, content: [...blocks, ...added, { type: "paragraph" }] };
}

/**
 * Adds to the end of a notebook that is not in view, so that the reader stays with the paper. Null
 * when that can't be done unseen: writing in this browser has yet to reach the server. `undo` is
 * there unless the notebook's own editor took them.
 */
export async function addToEnd(id: string, clips: Clip[], papers: Papers): Promise<{ undo?: () => Promise<void> } | null> {
  const add = onPage.get(id);
  if (add) {
    clips.forEach((clip) => add(clip));
    return {};
  }
  await lastSave(id).catch(() => undefined);
  if (unsavedWriting(id)) return null;
  const { content, revision } = await client.notebook(id);
  const before = content as JSONContent;
  const saved = await client.saveNotebook(id, withAtEnd(before, clips, papers), revision);
  announceWriting(id, saved.revision);
  return {
    undo: async () => {
      if (onPage.has(id)) throw new Error("The notebook is open now. Undo it there.");
      const undone = await client.saveNotebook(id, before, saved.revision);
      announceWriting(id, undone.revision);
    },
  };
}
