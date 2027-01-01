/** What is different between two versions of a notebook, and how that is shown over the later one. */
import { Extension } from "@tiptap/core";
import { ChangeSet, simplifyChanges, type TokenEncoder } from "@tiptap/pm/changeset";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface Difference {
  /** Where it is in the later version. */
  from: number;
  to: number;
  /** The words that were there before, or "" for none. */
  removed: string;
}

/** Longer notebooks are compared block by block alone, which stays quick. */
const MOST_PAIRS = 4_000_000;

/** The same blocks in both, in order, as [place in old, place in new]. */
function sameBlocks(old: string[], now: string[]): Array<[number, number]> {
  const width = now.length + 1;
  const longest = new Uint32Array((old.length + 1) * width);
  for (let a = old.length - 1; a >= 0; a--) {
    for (let b = now.length - 1; b >= 0; b--) {
      longest[a * width + b] = old[a] === now[b] ? longest[(a + 1) * width + b + 1] + 1 : Math.max(longest[(a + 1) * width + b], longest[a * width + b + 1]);
    }
  }
  const same: Array<[number, number]> = [];
  for (let a = 0, b = 0; a < old.length && b < now.length; ) {
    if (old[a] === now[b]) same.push([a++, b++]);
    else if (longest[(a + 1) * width + b] >= longest[a * width + b + 1]) a++;
    else b++;
  }
  return same;
}

/** The stretches of blocks that are not the same, as [start in old, its size, its new size], for a StepMap. */
function changedStretches(old: ProseMirrorNode, now: ProseMirrorNode): number[] {
  const read = (doc: ProseMirrorNode) => doc.children.map((block) => JSON.stringify(block.toJSON()));
  const [before, after] = [read(old), read(now)];
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const [a, b] = [before.slice(start, before.length - end), after.slice(start, after.length - end)];
  const same = a.length * b.length <= MOST_PAIRS ? sameBlocks(a, b) : [];

  const sizes = (doc: ProseMirrorNode) => {
    const at = [0];
    for (const block of doc.children) at.push(at.at(-1)! + block.nodeSize);
    return at;
  };
  const [oldAt, newAt] = [sizes(old), sizes(now)];
  const ranges: number[] = [];
  let [fromOld, fromNew] = [start, start];
  for (const [inA, inB] of [...same.map(([x, y]) => [x + start, y + start]), [before.length - end, after.length - end]]) {
    if (inA > fromOld || inB > fromNew) ranges.push(oldAt[fromOld], oldAt[inA] - oldAt[fromOld], newAt[inB] - newAt[fromNew]);
    [fromOld, fromNew] = [inA + 1, inB + 1];
  }
  return ranges;
}

/** Citations, figures and equations are the same only when they lead to the same thing. */
const encoder: TokenEncoder<string | number> = {
  encodeCharacter: (char) => char,
  encodeNodeStart: (node) => (node.isAtom && !node.isText ? `${node.type.name} ${JSON.stringify(node.attrs)}` : node.type.name),
  encodeNodeEnd: (node) => `/${node.type.name}`,
  compareTokens: (a, b) => a === b,
};

const wordsOf = (doc: ProseMirrorNode, from: number, to: number) =>
  doc.textBetween(from, to, "\n", (leaf) => leaf.type.spec.toText?.({ node: leaf, pos: 0, parent: doc, index: 0 }) || String(leaf.attrs.latex ?? leaf.attrs.caption ?? "")).trim();

const isLetter = (char: string) => /[\p{L}\p{N}]/u.test(char);
/** How far a stretch can be moved over the same letters, so that it starts where a word does. */
function toWordEdge(doc: ProseMirrorNode, from: number, to: number): number {
  const line = doc.resolve(from);
  if (!line.parent.isTextblock || to > line.end()) return 0;
  const char = (at: number) => (at < line.start() || at >= line.end() ? "" : doc.textBetween(at, at + 1, "", "\ufffc"));
  const inWord = (by: number) => isLetter(char(from + by - 1)) && isLetter(char(from + by));
  let [back, on] = [0, 0];
  while (inWord(back) && char(from + back - 1) === char(to + back - 1)) back--;
  while (inWord(on) && char(from + on) === char(to + on)) on++;
  // Only when it gets there: half the way is no better.
  return !inWord(on) ? on : !inWord(back) ? back : 0;
}

export function differences(old: ProseMirrorNode, now: ProseMirrorNode): Difference[] {
  const ranges = changedStretches(old, now);
  if (!ranges.length) return [];
  const found = ChangeSet.create(old, undefined, encoder).addSteps(now, [new StepMap(ranges)], null);
  return simplifyChanges(found.changes, now).map(({ fromA, toA, fromB, toB }) => {
    // "undo noise one step at a time." without " one step at a time" could also have lost "e one step at a tim".
    const by = fromB === toB ? toWordEdge(old, fromA, toA) : fromA === toA ? toWordEdge(now, fromB, toB) : 0;
    return { from: fromB + by, to: toB + by, removed: wordsOf(old, fromA + by, toA + by) };
  });
}

function removedWords(words: string, block: boolean): HTMLElement {
  const box = document.createElement(block ? "div" : "span");
  box.className = "nbRemoved";
  const text = document.createElement("del");
  text.textContent = words;
  box.append(text);
  return box;
}

export function differenceMarks(doc: ProseMirrorNode, changes: Difference[]): DecorationSet {
  const marks: Decoration[] = [];
  for (const { from, to, removed } of changes) {
    if (removed) {
      const block = !doc.resolve(from).parent.inlineContent;
      marks.push(Decoration.widget(from, () => removedWords(removed, block), { side: -1, ignoreSelection: true, key: `${from} ${removed}` }));
    }
    if (to <= from) continue;
    marks.push(Decoration.inline(from, to, { class: "nbAdded" }));
    doc.nodesBetween(from, to, (node, at) => {
      // A figure, passage or equation on lines of its own has no text to mark.
      if (node.isBlock && node.isAtom && at >= from && at + node.nodeSize <= to) marks.push(Decoration.node(at, at + node.nodeSize, { class: "nbAdded" }));
    });
  }
  return DecorationSet.create(doc, marks);
}

const key = new PluginKey<DecorationSet>("changes");

/** Shows them in an editor that is only for reading. They are set with `showDifferences`. */
export const Differences = Extension.create({
  name: "differences",
  addProseMirrorPlugins: () => [
    new Plugin<DecorationSet>({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (transaction, now) => (transaction.getMeta(key) as DecorationSet | undefined) ?? (transaction.docChanged ? DecorationSet.empty : now),
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  ],
});
export const differencesKey = key;
