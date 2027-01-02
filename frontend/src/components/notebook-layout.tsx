"use client";

import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, useEditorState } from "@tiptap/react";
import { useMemo, useState } from "react";

import { insertBlocks } from "@/lib/notebook-edit";
import { FONTS, MARGINS, pageOf, PAPERS, SPACINGS, type PageSetup } from "@/lib/notebook-format";
import { PAPER_OUTLINES, SYMBOLS, wordsBySection } from "@/lib/notebook-writing-tools";

import { Dialog } from "./dialog";

export type LayoutKind = "page" | "count" | "symbols" | "outline";

const pageIn = (editor: Editor): PageSetup => pageOf(editor.state.doc.attrs.page);

/** The writing, in the font and with the spacing that were chosen for it. */
export function PagedWriting({ editor }: { editor: Editor }) {
  const { font, spacing, authors } = useEditorState({ editor, selector: ({ editor }) => pageIn(editor) });
  return (
    <>
      {authors.trim() && <p className="nbAuthors">{authors.trim()}</p>}
      <EditorContent editor={editor} className={spacing ? "nbSpaced" : undefined} style={{ ...(font === "app" ? {} : { fontFamily: FONTS[font].css }), ...(spacing ? { "--spacing": spacing * 1.2 } : {}) } as React.CSSProperties} />
    </>
  );
}

export function LayoutDialog({ kind, editor, onClose }: { kind: LayoutKind; editor: Editor; onClose: () => void }) {
  if (kind === "page") return <PageDialog editor={editor} onClose={onClose} />;
  if (kind === "count") return <CountDialog editor={editor} onClose={onClose} />;
  if (kind === "symbols") return <SymbolDialog editor={editor} onClose={onClose} />;
  return <OutlineDialog editor={editor} onClose={onClose} />;
}

function PageDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const page = useEditorState({ editor, selector: ({ editor }) => pageIn(editor) });
  const change = (next: Partial<PageSetup>) => void editor.commands.setPage(next);
  const choice = <K extends "font" | "paper" | "margins">(label: string, name: K, options: Array<[PageSetup[K], string]>) => (
    <label>
      <span>{label}</span>
      <select value={page[name]} onChange={(event) => change({ [name]: event.target.value } as Partial<PageSetup>)}>
        {options.map(([value, words]) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </select>
    </label>
  );
  const keys = <T extends string>(known: Record<T, unknown>) => Object.keys(known) as T[];
  return (
    <Dialog title="Page setup" className="nbLayoutDialog" onClose={onClose}>
      <p className="hint">The font, spacing and section numbers also show while you write. All of it goes along to PDF, Word and LaTeX.</p>
      <div className="nbPageFields">
        {choice("Font", "font", keys(FONTS).map((name) => [name, FONTS[name].label]))}
        <label>
          <span>Line spacing</span>
          <select value={page.spacing} onChange={(event) => change({ spacing: Number(event.target.value) as PageSetup["spacing"] })}>
            {SPACINGS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {choice("Paper", "paper", keys(PAPERS).map((name) => [name, PAPERS[name].label]))}
        {choice("Margins", "margins", keys(MARGINS).map((name) => [name, `${name[0].toUpperCase()}${name.slice(1)} (${(MARGINS[name] / 10).toFixed(1)} cm)`]))}
      </div>
      <label className="nbTick">
        <input type="checkbox" checked={page.sections} onChange={(event) => change({ sections: event.target.checked })} />
        <span>
          Number the sections
          <span className="hint">1, 1.1, 1.2. The abstract, acknowledgments and references stay without one.</span>
        </span>
      </label>
      <label className="nbTick">
        <input type="checkbox" checked={page.pageNumbers} onChange={(event) => change({ pageNumbers: event.target.checked })} />
        <span>
          Page numbers
          <span className="hint">At the foot of each page of a PDF or Word file. LaTeX always has them.</span>
        </span>
      </label>
      <label className="nbAuthorsField">
        <span>Authors, under the title</span>
        <textarea rows={2} maxLength={1000} value={page.authors} placeholder="Names on one line, affiliations on the next" onChange={(event) => change({ authors: event.target.value })} />
      </label>
      <div className="dialogActions">
        <button type="button" className="button primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function CountDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const { whole, selected } = useMemo(() => {
    const { selection } = editor.state;
    const part = selection.empty ? null : ({ type: "doc", content: selection.content().content.toJSON() as JSONContent[] } satisfies JSONContent);
    return { whole: wordsBySection(editor.getJSON()), selected: part && wordsBySection(part) };
  }, [editor]);
  const number = (count: number) => count.toLocaleString("en-US");
  const rows = (found: ReturnType<typeof wordsBySection>) => (
    <>
      <tr>
        <th scope="row">Words</th>
        <td>{number(found.words)}</td>
      </tr>
      <tr>
        <th scope="row">Characters</th>
        <td>{number(found.characters)}</td>
      </tr>
      <tr>
        <th scope="row">Characters without spaces</th>
        <td>{number(found.letters)}</td>
      </tr>
    </>
  );
  return (
    <Dialog title="Word count" className="nbLayoutDialog" onClose={onClose}>
      <p className="hint">Quoted passages and footnotes count. Captions, citations, equations and the reference list do not.</p>
      <table className="nbCounts">
        {selected && (
          <tbody>
            <tr>
              <th colSpan={2} scope="rowgroup">
                What you selected
              </th>
            </tr>
            {rows(selected)}
          </tbody>
        )}
        <tbody>
          <tr>
            <th colSpan={2} scope="rowgroup">
              The whole notebook
            </th>
          </tr>
          {rows(whole)}
        </tbody>
        {whole.sections.length > 1 && (
          <tbody>
            <tr>
              <th colSpan={2} scope="rowgroup">
                Words in each section
              </th>
            </tr>
            {whole.sections.map(({ title, depth, words }, index) => (
              <tr key={index}>
                <th scope="row" style={{ paddingLeft: depth * 16 }}>
                  {title ?? "Before the first heading"}
                </th>
                <td>{number(words)}</td>
              </tr>
            ))}
          </tbody>
        )}
      </table>
    </Dialog>
  );
}

function SymbolDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const groups = SYMBOLS.map(({ name, signs }) => ({ name, signs: signs.filter(([sign, called]) => !words || sign === query.trim() || called.includes(words) || name.toLowerCase().includes(words)) })).filter(({ signs }) => signs.length);
  return (
    <Dialog title="Special character" className="nbLayoutDialog" onClose={onClose}>
      <input type="search" value={query} autoFocus aria-label="Find a character" placeholder="Find one, such as alpha or arrow" onChange={(event) => setQuery(event.target.value)} />
      <div className="nbSymbols">
        {groups.map(({ name, signs }) => (
          <section key={name} aria-label={name}>
            <h3>{name}</h3>
            <div>
              {signs.map(([sign, called]) => (
                <button
                  key={sign}
                  type="button"
                  title={called}
                  aria-label={called}
                  onClick={() => {
                    onClose();
                    editor.chain().focus().insertContent({ type: "text", text: sign }).run();
                  }}
                >
                  {sign}
                </button>
              ))}
            </div>
          </section>
        ))}
        {!groups.length && <p className="hint">Nothing by that name. An equation has every sign of LaTeX: type $\name$.</p>}
      </div>
    </Dialog>
  );
}

function OutlineDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  return (
    <Dialog title="Paper outline" className="nbLayoutDialog" onClose={onClose}>
      <p className="hint">Puts these headings where you are writing. Nothing else is filled in.</p>
      <ul className="nbOutlines">
        {PAPER_OUTLINES.map(({ name, headings }) => (
          <li key={name}>
            <button
              type="button"
              onClick={() => {
                onClose();
                const nodes = headings.flatMap(([level, text]) => [{ type: "heading", attrs: { level }, content: [{ type: "text", text }] }, { type: "paragraph" }]);
                const at = insertBlocks(editor, nodes, editor.state.selection.to, { stay: true });
                // To write under the first one.
                editor.chain().setTextSelection(at + headings[0][1].length + 3).scrollIntoView().focus().run();
              }}
            >
              <strong>{name}</strong>
              <span className="hint">{headings.filter(([level]) => level === 1).map(([, text]) => text).join(", ")}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
