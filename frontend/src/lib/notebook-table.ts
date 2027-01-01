import { TableView } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

const LEAST_CELL = 25;

/** A table with room for a caption above it, once the writer has asked for one. */
export class CaptionedTableView extends TableView {
  private field: HTMLTextAreaElement | null = null;
  private readonly view: EditorView;
  private readonly getPos: () => number | undefined;

  constructor(node: ProseMirrorNode, view: EditorView, getPos: () => number | undefined) {
    super(node, LEAST_CELL, view);
    this.view = view;
    this.getPos = getPos;
    this.showCaption();
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node; // only the caption can differ, and it is taken over here
    super.update(node);
    this.showCaption();
    return true;
  }

  stopEvent(event: Event): boolean {
    return event.target === this.field;
  }

  private showCaption(): void {
    const caption = this.node.attrs.caption as string | null;
    if (caption === null) {
      this.field?.remove();
      this.field = null;
      return;
    }
    if (!this.field) this.field = this.makeField();
    if (this.field.value.trim() !== caption) this.field.value = caption;
  }

  private makeField(): HTMLTextAreaElement {
    const field = document.createElement("textarea");
    field.className = "nbCaptionField nbTableCaption";
    field.rows = 1;
    field.readOnly = !this.view.editable;
    field.placeholder = "Caption";
    field.setAttribute("aria-label", "Caption of the table");
    field.addEventListener("input", () => {
      if (field.value.includes("\n")) field.value = field.value.replace(/\s*\n\s*/g, " ");
      this.write(field.value.trim());
    });
    // One that was left empty goes away again.
    field.addEventListener("blur", () => !field.value.trim() && this.node.attrs.caption !== null && this.write(null));
    field.addEventListener("keydown", (event) => {
      if ((event.key !== "Enter" && event.key !== "Escape") || event.isComposing) return;
      event.preventDefault();
      this.view.focus();
    });
    this.dom.prepend(field);
    return field;
  }

  private write(caption: string | null): void {
    const pos = this.getPos();
    if (pos === undefined || this.view.isDestroyed) return;
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, "caption", caption));
  }
}
