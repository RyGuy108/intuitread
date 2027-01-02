/**
 * Theorems, definitions, hypotheses, proofs: a `statement` is a block with its kind before it, and a
 * number that follows from the order they stand in, each kind counted for itself.
 */
import { Node, type Editor, type JSONContent } from "@tiptap/core";

/** With the words by which each is found in the menu. */
export const STATEMENTS = {
  Theorem: "theorem",
  Lemma: "lemma",
  Proposition: "proposition",
  Corollary: "corollary",
  Definition: "definition",
  Assumption: "assumption axiom",
  Hypothesis: "hypothesis h1",
  Example: "example",
  Remark: "remark note",
  Proof: "proof qed",
} as const;
export type Statement = keyof typeof STATEMENTS;
export const STATEMENT_KINDS = Object.keys(STATEMENTS) as Statement[];
export const statementOf = (held: unknown): Statement => (STATEMENT_KINDS.includes(held as Statement) ? (held as Statement) : "Theorem");
/** A remark and a proof belong to what stands before them. */
export const isCounted = (kind: Statement) => kind !== "Proof" && kind !== "Remark";

/** "Theorem 2 (Central limit)." */
export const statementHead = (node: JSONContent, label: string | undefined): string => {
  const name = String(node.attrs?.title ?? "").trim();
  return `${label ?? statementOf(node.attrs?.kind)}${name ? ` (${name})` : ""}.`;
};

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    statement: {
      insertStatement: (kind: Statement) => ReturnType;
    };
  }
}

export const StatementNode = Node.create({
  name: "statement",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({
    kind: {
      default: "Theorem",
      parseHTML: (element: HTMLElement) => statementOf(element.dataset.statement),
      renderHTML: ({ kind }: Record<string, unknown>) => ({ "data-statement": statementOf(kind) }),
    },
    title: {
      default: "",
      parseHTML: (element: HTMLElement) => element.dataset.name ?? "",
      renderHTML: ({ title }: Record<string, unknown>) => (title ? { "data-name": title } : {}),
    },
  }),
  parseHTML: () => [{ tag: "section[data-statement]" }],
  renderHTML: ({ HTMLAttributes }) => ["section", HTMLAttributes, 0],
  addCommands: () => ({
    insertStatement:
      (kind) =>
      ({ chain }) =>
        chain()
          .insertContent({ type: "statement", attrs: { kind }, content: [{ type: "paragraph" }] })
          .run(),
  }),
  addKeyboardShortcuts() {
    return { Backspace: ({ editor }) => unwrapAtStart(editor) };
  },
  addNodeView() {
    return ({ node, editor, getPos, HTMLAttributes }) => {
      const dom = document.createElement("section");
      dom.className = "nbStatement";
      if (typeof HTMLAttributes.style === "string") dom.style.cssText = HTMLAttributes.style;
      const head = document.createElement("div");
      head.className = "nbStatementHead";
      head.contentEditable = "false";
      const choice = document.createElement("select");
      choice.setAttribute("aria-label", "Kind of statement");
      choice.append(...STATEMENT_KINDS.map((kind) => new Option(kind, kind)));
      const number = document.createElement("span");
      number.className = "nbStatementNumber";
      const name = document.createElement("input");
      name.placeholder = "Name, if it has one";
      name.setAttribute("aria-label", "Name of the statement");
      name.maxLength = 200;
      head.append(choice, number, name);
      const body = document.createElement("div");
      body.className = "nbStatementBody";
      dom.append(head, body);
      const set = (attr: string, value: string) => {
        const at = getPos();
        if (at !== undefined) editor.view.dispatch(editor.state.tr.setNodeAttribute(at, attr, value));
      };
      const show = (attrs: Record<string, unknown>) => {
        const kind = statementOf(attrs.kind);
        dom.dataset.statement = kind;
        choice.value = kind;
        if (name.value !== attrs.title) name.value = String(attrs.title ?? "");
        choice.disabled = name.disabled = !editor.isEditable;
        name.hidden = !editor.isEditable && !attrs.title;
      };
      show(node.attrs);
      choice.addEventListener("change", () => set("kind", choice.value));
      name.addEventListener("input", () => set("title", name.value));
      name.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        const at = getPos();
        if (at === undefined) return;
        editor.commands.setTextSelection(at + 2);
        editor.view.focus(); // at once: the next letter belongs in the statement
      });
      return {
        dom,
        contentDOM: body,
        update(next) {
          if (next.type !== node.type) return false;
          show(next.attrs);
          return true;
        },
        stopEvent: (event) => event.target instanceof HTMLElement && head.contains(event.target),
        ignoreMutation: (change) => change.type !== "selection" && !body.contains(change.target),
      };
    };
  },
});

/** At the start of a statement the key for deleting takes it off, and leaves the words. */
function unwrapAtStart(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  if (!empty || $from.parentOffset || $from.depth < 2 || $from.node(-1).type.name !== "statement" || $from.index(-1)) return false;
  return editor.commands.lift("statement");
}
