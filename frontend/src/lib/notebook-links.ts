/**
 * Links from a notebook to another one, or to a heading. A link knows the notebook by its id and the
 * heading by an anchor, which a heading gets when it is first linked to, so that it follows both when
 * they are renamed. It keeps the names it was made with, to stay readable when they are deleted.
 */
import type { Editor, JSONContent } from "@tiptap/core";

import { client, type NotebookPlace, type NotebookSummary } from "./api";
import type { OpenCite } from "./notebook-edit";
import { fold } from "./notebook-notes";
import { lastSave, unsavedWriting } from "./notebook-saver";
import { linkWords, type NotebookLinkAttrs } from "./notebook-schema";
import { announceWriting } from "./notebook-windows";

type Titles = ReadonlyArray<Pick<NotebookSummary, "id" | "title">>;
type Heading = NotebookPlace["headings"][number];

export interface LinkedTo {
  /** What it is called now, or was last. */
  words: string;
  /** Whether it can be opened. In the "trash" it can still be recovered; of "gone" nothing is left. */
  state: "there" | "trash" | "gone";
  /** The heading it leads to is there too. */
  heading: boolean;
}

export function resolveLink(attrs: NotebookLinkAttrs, places: NotebookPlace[] | null, notebooks: Titles | null): LinkedTo {
  const place = places?.find((each) => each.notebook_id === attrs.notebookId);
  const notebook = notebooks?.find((each) => each.id === attrs.notebookId);
  const heading = attrs.heading === null ? undefined : (place && headingOf(attrs, place.headings));
  const title = notebook?.title ?? place?.title ?? attrs.title;
  return {
    words: linkWords({ title, heading: heading?.text || attrs.heading }),
    // Until the lists are there, nothing is said to be missing.
    state: notebook || !notebooks || !places ? "there" : place ? "trash" : "gone",
    heading: !!heading || !places,
  };
}

/** The heading a link leads to: the one that has its anchor, or else its words. */
export const headingOf = <T extends Pick<Heading, "anchor" | "text">>({ headingId, heading }: Pick<NotebookLinkAttrs, "headingId" | "heading">, headings: T[]): T | undefined =>
  headings.find(({ anchor }) => headingId && anchor === headingId) ?? headings.find(({ text }) => heading && text === heading);

/** The words of a line, as the server reads them (`plain_text`). */
export function wordsIn(node: JSONContent): string {
  const read = (each: JSONContent): string =>
    each.type === "text" ? (each.text ?? "") : each.type === "hardBreak" ? " " : each.type === "notebookLink" ? linkWords(each.attrs as NotebookLinkAttrs) : (each.content ?? []).map(read).join("");
  return read(node).split(/\s+/).filter(Boolean).join(" ");
}

/** Every heading of a document in order, the empty ones too. */
export function headingsIn(doc: JSONContent): Heading[] {
  if (doc.type === "heading") return [{ text: wordsIn(doc), level: Number(doc.attrs?.level ?? 1), anchor: (doc.attrs?.anchor as string | null) ?? null }];
  return (doc.content ?? []).flatMap(headingsIn);
}

export interface LinkChoice {
  notebookId: string;
  title: string;
  /** Which heading it is, counted from 0. */
  heading?: Heading & { at: number };
}

const MOST = 8;
/** Notebooks and headings whose names have every word. With none typed, the notebooks written in last. */
export function findLinks(places: NotebookPlace[], query: string, own: string): LinkChoice[] {
  const words = fold(query).split(/[\s#›]+/).filter(Boolean);
  const has = (text: string) => words.every((word) => fold(text).includes(word));
  const there = places.filter(({ deleted }) => !deleted);
  const books = there.filter(({ notebook_id, title }) => notebook_id !== own && has(title || "Untitled notebook"));
  // The headings of this notebook come first: those of another one take its name too.
  const headings = [...there]
    .sort((a, b) => Number(b.notebook_id === own) - Number(a.notebook_id === own))
    .flatMap(({ notebook_id, title, headings }) =>
      headings.flatMap((heading, at): Array<LinkChoice & { said: boolean }> =>
        heading.text && has(`${title} ${heading.text}`) ? [{ notebookId: notebook_id, title, heading: { ...heading, at }, said: words.some((word) => fold(heading.text).includes(word)) }] : [],
      ),
    )
    .sort((a, b) => Number(b.said) - Number(a.said))
    .map(({ notebookId, title, heading }) => ({ notebookId, title, heading }));
  return [...books.slice(0, MOST).map(({ notebook_id, title }) => ({ notebookId: notebook_id, title })), ...headings.slice(0, MOST)];
}

/** What is being typed after "[[" at the caret, if anything. */
export function openLink(editor: Editor): OpenCite | null {
  const { selection, doc } = editor.state;
  const { $from, empty, from } = selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.name === "codeBlock" || editor.isActive("code")) return null;
  const match = /\[\[([^[\]\n\ufffc]{0,80})$/.exec(doc.textBetween($from.start(), from, "\n", "\ufffc"));
  return match && { query: match[1], from: from - match[1].length - 2, to: from };
}

/** The same document with each link as the words it shows now, for what is read outside the app. */
export function withLinksAsText(doc: JSONContent, nameOf: (attrs: NotebookLinkAttrs) => string): JSONContent {
  if (doc.type === "notebookLink") return { type: "text", text: nameOf(doc.attrs as NotebookLinkAttrs), ...(doc.marks && { marks: doc.marks }) };
  return doc.content ? { ...doc, content: doc.content.map((each) => withLinksAsText(each, nameOf)) } : doc;
}

/** The notebooks whose writing is on this page, in view or not. */
const onPage = new Map<string, Editor>();
export function takeAnchors(id: string, editor: Editor): () => void {
  onPage.set(id, editor);
  return () => {
    if (onPage.get(id) === editor) onPage.delete(id);
  };
}

/** The document with an anchor on its heading at `at`, or null when another one is there by now. */
export function withAnchor(doc: JSONContent, { at, text }: Pick<Heading, "text"> & { at: number }, anchor: string): JSONContent | null {
  let seen = -1;
  let given = false;
  const walk = (node: JSONContent): JSONContent => {
    if (node.type === "heading") {
      seen += 1;
      if (seen !== at || wordsIn(node) !== text || node.attrs?.anchor) return node;
      given = true;
      return { ...node, attrs: { ...node.attrs, anchor } };
    }
    return node.content ? { ...node, content: node.content.map(walk) } : node;
  };
  const next = walk(doc);
  return given ? next : null;
}

/**
 * Gives a heading the anchor that a link to it was made with. Nothing that is read changes. When it
 * can't be done, the link goes by the words of the heading.
 */
export async function anchorHeading(notebookId: string, heading: Pick<Heading, "text"> & { at: number }, anchor: string): Promise<void> {
  const editor = onPage.get(notebookId);
  if (editor && !editor.isDestroyed) {
    let seen = -1;
    const { tr } = editor.state;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && ++seen === heading.at && !node.attrs.anchor && wordsIn(node.toJSON() as JSONContent) === heading.text) tr.setNodeAttribute(pos, "anchor", anchor);
      return !node.isTextblock;
    });
    if (tr.docChanged) editor.view.dispatch(tr.setMeta("addToHistory", false));
    return;
  }
  await lastSave(notebookId).catch(() => undefined);
  if (unsavedWriting(notebookId)) return;
  const { content, revision } = await client.notebook(notebookId);
  const next = withAnchor(content as JSONContent, heading, anchor);
  if (!next) return;
  const saved = await client.saveNotebook(notebookId, next, revision, true);
  announceWriting(notebookId, saved.revision);
}
