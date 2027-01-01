/**
 * An evidence table: papers down the side, questions along the top, and in each cell a short answer
 * with the sentence of the paper it rests on. It is an ordinary table (`evidence` on the table says
 * that it is one), so it is edited, copied and exported as one. The paper of a row is what its first
 * cell cites, and the quote of an answer is the one its citation leads to.
 */
import { Extension, type Editor, type JSONContent } from "@tiptap/core";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import type { EvidenceCell } from "./api";
import type { CitationAttrs, Work } from "./notebook-schema";

export const MOST_QUESTIONS = 3;

/** What stands in a cell that got no answer, by the cell's `state`. */
export const UNANSWERED = { not_reported: "Not reported", not_found: "Not found in the text", failed: "Failed" } as const;
export type Unanswered = keyof typeof UNANSWERED;

const citation = (attrs: Partial<CitationAttrs>): JSONContent => ({ type: "citation", attrs });
const paragraph = (content: JSONContent[] = []): JSONContent => ({ type: "paragraph", ...(content.length ? { content } : {}) });

export function evidenceTable(papers: ReadonlyArray<{ id: string; work: Work | null }>, questions: string[]): JSONContent {
  const cell = (type: string, content?: JSONContent[]): JSONContent => ({ type, content: [paragraph(content)] });
  return {
    type: "table",
    attrs: { evidence: true },
    content: [
      { type: "tableRow", content: [cell("tableHeader", [{ type: "text", text: "Paper" }]), ...questions.map((text) => cell("tableHeader", [{ type: "text", text }]))] },
      ...papers.map(({ id, work }) => ({
        type: "tableRow",
        content: [cell("tableCell", [citation({ paperId: id, narrative: true, work })]), ...questions.map(() => cell("tableCell"))],
      })),
    ],
  };
}

// Reading a table --------------------------------------------------------------

export interface Answer {
  /** Where the cell is in the document. */
  pos: number;
  node: DocNode;
  table: number;
  paperId: string | null;
  question: string;
}

const isBlank = (cell: DocNode): boolean => {
  let leaves = 0;
  cell.descendants((node) => void (node.isLeaf && !(node.isText && !node.text?.trim()) && node.type.name !== "hardBreak" && leaves++));
  return !leaves;
};
/** Why a cell has no answer, while it still says so. Once the writer changes the words it is theirs. */
function unansweredIn(cell: DocNode): Unanswered | null {
  const state = cell.attrs.state as Unanswered | null;
  return state && UNANSWERED[state] === cell.textContent && cell.childCount === 1 && cell.firstChild!.childCount === 1 ? state : null;
}
/** Nothing of the writer's is in it, nor an answer. */
const isOpen = (cell: DocNode): boolean => isBlank(cell) || ["not_found", "failed"].includes(unansweredIn(cell) ?? "");

function paperOf(cell: DocNode): string | null {
  let found: string | null = null;
  cell.descendants((node) => void (found ??= node.type.name === "citation" ? (node.attrs.paperId as string | null) : null));
  return found;
}

/** The cells for answers, row by row. */
function answersIn(table: DocNode, at: number): Answer[] {
  const found: Answer[] = [];
  const questions: string[] = [];
  table.firstChild?.forEach((cell) => void questions.push(cell.textContent.replace(/\s+/g, " ").trim()));
  table.forEach((row, offset, index) => {
    if (!index) return;
    const paperId = row.firstChild && paperOf(row.firstChild);
    row.forEach((node, inside, column) => {
      if (column) found.push({ pos: at + 1 + offset + 1 + inside, node, table: at, paperId, question: questions[column] ?? "" });
    });
  });
  return found;
}

const isEvidence = (node: DocNode | null | undefined): node is DocNode => node?.type.name === "table" && !!node.attrs.evidence;

function eachTable(doc: DocNode, visit: (table: DocNode, at: number) => void): void {
  doc.descendants((node, at) => {
    if (isEvidence(node)) visit(node, at);
    return node.type.name !== "table" && !node.isTextblock;
  });
}

/** The evidence table around a place. */
export function evidenceAt(doc: DocNode, pos: number): { table: DocNode; at: number } | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  for (let depth = $pos.depth; depth > 0; depth--) if (isEvidence($pos.node(depth))) return { table: $pos.node(depth), at: $pos.before(depth) };
  return null;
}

/** The cell for an answer around a place, or that stands there. */
export function answerAt(doc: DocNode, pos: number): Answer | null {
  const found = evidenceAt(doc, pos);
  return (found && answersIn(found.table, found.at).find((cell) => cell.pos <= pos && pos < cell.pos + cell.node.nodeSize)) ?? null;
}

export const quotesOf = (cell: DocNode): CitationAttrs[] => {
  const found: CitationAttrs[] = [];
  cell.descendants((node) => void (node.type.name === "citation" && node.attrs.quote && found.push(node.attrs as CitationAttrs)));
  return found;
};

export const isUnfilled = (answer: Answer): boolean => isOpen(answer.node) || unansweredIn(answer.node) !== null;

/** One question to one paper after another, for the cells that are still open. */
export interface EvidenceRow {
  paper_id: string;
  questions: string[];
}
export function openRows(doc: DocNode, at: number): EvidenceRow[] {
  const table = doc.nodeAt(at);
  if (!isEvidence(table)) return [];
  const rows = new Map<string, Set<string>>();
  for (const { paperId, question, node } of answersIn(table, at)) {
    if (paperId && question && isOpen(node)) rows.set(paperId, (rows.get(paperId) ?? new Set()).add(question));
  }
  return [...rows].map(([paper_id, questions]) => ({ paper_id, questions: [...questions] }));
}

// Filling it -------------------------------------------------------------------

/** "$p < 0.05$" as an equation; "$5 and $6" stays as it is. */
function answerWords(text: string): JSONContent[] {
  const nodes: JSONContent[] = [];
  const add = (words: string) => words && nodes.push({ type: "text", text: words });
  let last = 0;
  for (const match of text.matchAll(/\$([^\s$](?:[^$\n]*[^\s$\\])?)\$(?!\d)/g)) {
    add(text.slice(last, match.index));
    nodes.push({ type: "inlineMath", attrs: { latex: match[1] } });
    last = match.index + match[0].length;
  }
  add(text.slice(last));
  return nodes;
}

function write(editor: Editor, { pos, node }: Answer, content: JSONContent[], state: Unanswered | null): void {
  const { tr, schema } = editor.state;
  tr.replaceWith(pos + 1, pos + node.nodeSize - 1, schema.nodeFromJSON(paragraph(content)));
  tr.setNodeAttribute(pos, "state", state);
  editor.view.dispatch(tr);
}

/** Puts what was found in the cells that are still open: one the writer filled meanwhile stays. */
function put(editor: Editor, at: number, row: EvidenceRow, found: EvidenceCell[], work: Work | null): number {
  let filled = 0;
  row.questions.forEach((question, index) => {
    const cell = found[index];
    for (;;) {
      const table = editor.state.doc.nodeAt(at);
      const open = isEvidence(table) && answersIn(table, at).find((each) => each.paperId === row.paper_id && each.question === question && isOpen(each.node) && !(cell.state !== "found" && unansweredIn(each.node) === cell.state));
      if (!open) return;
      if (cell.state === "found") {
        const { answer, quote, page_number: page, page_end: pageEnd } = cell;
        write(editor, open, [...answerWords(answer), { type: "text", text: " " }, citation({ paperId: row.paper_id, quote, page, pageEnd, work })], null);
        filled++;
      } else {
        write(editor, open, [{ type: "text", text: UNANSWERED[cell.state] }], cell.state);
      }
    }
  });
  return filled;
}

export interface Filled {
  filled: number;
  /** What went wrong first, if anything did. */
  error: string | null;
}

/** Asks paper by paper, a few at a time, and fills the cells as the answers come. */
export async function fillEvidence(
  editor: Editor,
  table: number,
  rows: EvidenceRow[],
  { ask, workOf, onProgress, together = 3 }: { ask: (row: EvidenceRow) => Promise<EvidenceCell[]>; workOf: (paperId: string) => Work | null; onProgress: (done: number) => void; together?: number },
): Promise<Filled> {
  let at = table;
  const follow = ({ transaction }: { transaction: { mapping: { map: (pos: number, side: number) => number } } }) => void (at = transaction.mapping.map(at, 1));
  const waiting = [...rows];
  const result: Filled = { filled: 0, error: null };
  let done = 0;
  const work = async () => {
    for (let row = waiting.shift(); row; row = waiting.shift()) {
      // Closed, or the table was deleted: nothing more is asked.
      if (editor.isDestroyed || !isEvidence(editor.state.doc.nodeAt(at))) return;
      let found: EvidenceCell[];
      try {
        found = await ask(row);
      } catch (caught) {
        result.error ??= (caught as Error).message;
        found = row.questions.map(() => ({ state: "failed", answer: "", quote: null, page_number: null, page_end: null }));
      }
      if (editor.isDestroyed) return;
      result.filled += put(editor, at, row, found, workOf(row.paper_id));
      onProgress(++done);
    }
  };
  editor.on("transaction", follow);
  try {
    await Promise.all(Array.from({ length: together }, work));
  } finally {
    editor.off("transaction", follow);
  }
  return result;
}

const SHORT = 140;
/** The paper's own words, as a short answer. */
function shortQuote(quote: string): string {
  const words = quote.replace(/\s+/g, " ").trim();
  return `“${words.length <= SHORT ? words : `${words.slice(0, SHORT).replace(/\s+\S*$/, "").replace(/[\s,;:.]+$/, "")}…`}”`;
}

/** Fills a cell with a passage of a paper. To an answer that is there already it adds the source. */
export function fillWith(editor: Editor, answer: Answer, source: Partial<CitationAttrs>, words?: string): void {
  if (isUnfilled(answer)) return write(editor, answer, [{ type: "text", text: `${words?.trim() || shortQuote(source.quote ?? "")} ` }, citation(source)], null);
  const { tr, schema } = editor.state;
  const last = answer.node.lastChild!;
  const end = answer.pos + answer.node.nodeSize - 1;
  const cited = schema.nodeFromJSON(citation(source));
  if (!last.isTextblock) tr.insert(end, schema.nodes.paragraph.create(null, cited));
  else tr.insert(end - 1, last.content.size && !/\s$/.test(last.textContent) ? [schema.text(" "), cited] : [cited]);
  editor.view.dispatch(tr);
}

/** Puts the caret in the first cell for an answer of the table that was just put in before `pos`. */
export function enterTable(editor: Editor, pos: number): void {
  let first: number | null = null;
  eachTable(editor.state.doc, (table, at) => {
    if (at < pos) first = answersIn(table, at)[0]?.pos ?? first;
  });
  if (first !== null) editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(first + 1))).scrollIntoView());
}

// In the editor ----------------------------------------------------------------

const key = new PluginKey<DecorationSet>("evidence");

/** Marks the cells for the stylesheet, and the citations that need only their page, as the row names
 * the paper. */
function shownIn(doc: DocNode): DecorationSet {
  const shown: Decoration[] = [];
  eachTable(doc, (table, at) => {
    shown.push(Decoration.node(at, at + table.nodeSize, { class: "nbEvidence" }));
    for (const { pos, node, paperId } of answersIn(table, at)) {
      shown.push(Decoration.node(pos, pos + node.nodeSize, { class: unansweredIn(node) ? "nbAnswer nbUnanswered" : "nbAnswer" }));
      node.descendants((each, inside) => {
        if (each.type.name !== "citation" || !each.attrs.page || each.attrs.paperId !== paperId) return;
        shown.push(Decoration.node(pos + 1 + inside, pos + 1 + inside + each.nodeSize, {}, { pageOnly: true }));
      });
    }
  });
  return DecorationSet.create(doc, shown);
}

export const Evidence = Extension.create<{ onAnswer: (pos: number, byKey: boolean) => void }>({
  name: "evidence",
  // Before the line break that Ctrl+Enter makes elsewhere.
  priority: 200,
  addOptions: () => ({ onAnswer: () => undefined }),
  addKeyboardShortcuts() {
    return {
      "Mod-Enter": ({ editor }) => {
        const answer = answerAt(editor.state.doc, editor.state.selection.from);
        if (answer) this.options.onAnswer(answer.pos, true);
        return !!answer;
      },
    };
  },
  addProseMirrorPlugins() {
    const { onAnswer } = this.options;
    return [
      new Plugin({
        key,
        state: { init: (_, { doc }) => shownIn(doc), apply: (tr, now) => (tr.docChanged ? shownIn(tr.doc) : now) },
        props: {
          decorations: (state: EditorState) => key.getState(state),
          handleClick(view, pos, event) {
            if (event.shiftKey || event.metaKey || event.ctrlKey || (event.target as Element).closest(".nbCitation")) return false;
            const answer = answerAt(view.state.doc, pos);
            if (answer) onAnswer(answer.pos, false);
            return false;
          },
        },
      }),
    ];
  },
});
