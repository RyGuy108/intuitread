"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { authorsAndYear } from "@/lib/format";
import { workKey, type CitedWork } from "@/lib/notebook-citations";
import { citationNode, workOf } from "@/lib/notebook-clips";
import { insertClip, insertInline, openCite } from "@/lib/notebook-edit";
import { figureOf, paperObjects } from "@/lib/notebook-figures";
import { libraryPapers, outsideSources } from "@/lib/notebook-store";
import type { PaperObject } from "@/lib/objects";

import { withoutLabel } from "./gallery-panel";
import { ArrowLeft, ArrowRight, Plus } from "./icons";
import { MathText } from "./math-text";

type Choice =
  | { kind: "work"; key: string; work: CitedWork; paperId: string | null; sourceId: string | null }
  | { kind: "object"; key: string; object: PaperObject }
  | { kind: "add"; key: string };

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const MOST = 8;

/** Papers and outside sources whose title, authors or year have every word, the best first. */
export function findWorks<T extends { title: string; authors: string[]; year: number | null }>(works: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const scored = works.flatMap((work) => {
    const title = fold(work.title);
    const authors = fold(work.authors.join(" "));
    const text = `${authors} ${title} ${work.year ?? ""}`;
    if (!words.every((word) => text.includes(word))) return [];
    const starts = words.filter((word) => new RegExp(`(?:^|\\s)${word.replace(/[^\p{L}\p{N}]/gu, "\\$&")}`, "u").test(authors)).length;
    return [{ work, score: starts * 2 + Number(title.startsWith(fold(query))) }];
  });
  return scored.sort((a, b) => b.score - a.score).map(({ work }) => work);
}

/** Opens at "@": cite a paper or an outside source, or a figure, table or equation of a paper. */
export function CiteMenu({ editor, onAddSource }: { editor: Editor; onAddSource: (query: string, at: { from: number; to: number }) => void }) {
  const papers = libraryPapers.use();
  const sources = outsideSources.use();
  const open = useEditorState({ editor, selector: ({ editor }) => (editor.isFocused ? openCite(editor) : null) });
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [inside, setInside] = useState<{ paperId: string; work: CitedWork; objects: PaperObject[] | null; failed?: boolean } | null>(null);
  const shown = open && open.from !== dismissed ? open : null;
  if (!open && (dismissed !== null || inside)) {
    setDismissed(null);
    setInside(null);
  }
  const query = shown?.query ?? "";
  const [asked, setAsked] = useState(query);
  if (asked !== query) {
    setAsked(query);
    setActive(0);
  }

  const choices = useMemo<Choice[]>(() => {
    if (!shown) return [];
    if (inside) {
      const words = fold(query).replace(/\s+/g, "");
      return (inside.objects ?? [])
        .filter((object) => fold(`${object.label}${object.caption}`).replace(/\s+/g, "").includes(words))
        .slice(0, 40)
        .map((object) => ({ kind: "object", key: `${object.label}-${object.page}`, object }));
    }
    const all = [
      ...(papers ?? []).map((paper) => ({ ...paper, paperId: paper.id as string | null, sourceId: null as string | null })),
      ...(sources ?? []).map((source) => ({ ...source, paperId: null, sourceId: source.id })),
    ];
    const works = findWorks(all, query)
      .slice(0, MOST)
      .map((work): Choice => ({ kind: "work", key: workKey(work), work, paperId: work.paperId, sourceId: work.sourceId }));
    return [...works, { kind: "add", key: "add" }];
  }, [shown, inside, papers, sources, query]);

  function close() {
    if (open) setDismissed(open.from);
    setInside(null);
  }

  function look(choice: Choice | undefined) {
    if (choice?.kind !== "work" || !choice.paperId || !shown) return;
    const { paperId, work } = choice;
    setInside({ paperId, work, objects: null });
    setActive(0);
    // What was typed found the paper; the next words look inside it.
    editor.chain().focus().insertContentAt({ from: shown.from + 1, to: shown.to }, "").run();
    paperObjects(paperId).then(
      (objects) => setInside((now) => (now?.paperId === paperId ? { ...now, objects } : now)),
      () => setInside((now) => (now?.paperId === paperId ? { ...now, objects: [], failed: true } : now)),
    );
  }

  function choose(choice: Choice | undefined) {
    if (!choice || !shown) return;
    const { from, to } = shown;
    if (choice.kind === "add") {
      close();
      onAddSource(query, { from, to });
    } else if (choice.kind === "work") {
      const { paperId, sourceId, work } = choice;
      insertInline(editor, [citationNode({ paperId, sourceId, work: workOf(work) })], from, to);
    } else if (inside) {
      const { object } = choice;
      insertInline(editor, [citationNode({ paperId: inside.paperId, page: object.page, object: object.label, work: workOf(inside.work) })], from, to);
    }
  }

  async function picture(object: PaperObject) {
    if (!inside || !shown) return;
    const { paperId, work } = inside;
    editor.chain().focus().deleteRange({ from: shown.from, to: shown.to }).run();
    const figure = await figureOf(paperId, object, workOf(work)).catch(() => null);
    if (figure) insertClip(editor, { type: "figure", ...figure }, []);
  }

  const keys = useRef<(event: KeyboardEvent) => boolean>(() => false);
  useEffect(() => {
    keys.current = (event) => {
      if (!shown || event.isComposing) return false;
      const moves: Record<string, () => void> = {
        ArrowDown: () => setActive((now) => (now + 1) % Math.max(1, choices.length)),
        ArrowUp: () => setActive((now) => (now - 1 + choices.length) % Math.max(1, choices.length)),
        Enter: () => choose(choices[active]),
        Tab: () => (choices[active]?.kind === "work" ? look(choices[active]) : choose(choices[active])),
        Escape: () => (inside ? setInside(null) : close()),
      };
      if (!moves[event.key] || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
      moves[event.key]();
      return true;
    };
  });
  useEffect(() => {
    const dom = editor.view.dom;
    // Before the editor's own keys: Enter picks here rather than starting a paragraph.
    const onKey = (event: KeyboardEvent) => {
      if (!keys.current(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  }, [editor]);

  const list = useRef<HTMLDivElement>(null);
  const at = shown?.from;
  const [place, setPlace] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    if (at === undefined) return;
    const caret = editor.view.coordsAtPos(at);
    const left = Math.max(8, Math.min(caret.left, window.innerWidth - 428));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the place on screen is only known once drawn
    setPlace(caret.bottom + 340 > window.innerHeight ? { left, bottom: window.innerHeight - caret.top + 6 } : { left, top: caret.bottom + 6 });
  }, [editor, at]);
  useEffect(() => {
    list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!shown || (!inside && choices.length === 1 && query.split(" ").length > 4)) return null;
  return createPortal(
    <div className="nbCiteMenu" style={place} ref={list} role="listbox" aria-label="Cite a source" onMouseDown={(event) => event.preventDefault()}>
      {inside && (
        <button type="button" className="nbCiteBack" onClick={() => setInside(null)}>
          <ArrowLeft /> <MathText text={inside.work.title} />
        </button>
      )}
      {inside && !inside.objects && (
        <p className="hint" role="status">
          <span className="spinner" aria-hidden /> Finding its figures, tables and equations…
        </p>
      )}
      {inside?.objects && !choices.length && (
        <p className="hint">{inside.failed ? "This paper’s PDF could not be opened." : "No figure, table or numbered equation found."}</p>
      )}
      {choices.map((choice, index) => (
        <div key={choice.key} className={`nbCiteRow ${index === active ? "active" : ""}`} onMouseEnter={() => setActive(index)}>
          <button type="button" role="option" aria-selected={index === active} onClick={() => choose(choice)}>
            {choice.kind === "work" ? (
              <>
                <span className="nbCiteTitle">
                  <MathText text={choice.work.title} />
                </span>
                <span className="nbCiteBy">
                  {authorsAndYear(choice.work.authors, choice.work.year)}
                  {choice.sourceId && ", outside source"}
                </span>
              </>
            ) : choice.kind === "object" ? (
              <>
                <span className="nbCiteLabel">
                  {choice.object.label} <span>page {choice.object.page}</span>
                </span>
                {choice.object.caption && <span className="nbCiteCaption">{withoutLabel(choice.object.caption, choice.object.label)}</span>}
              </>
            ) : (
              <span className="nbCiteAdd">
                <Plus /> Add an outside source{query.trim() && <>: “{query.trim()}”</>}
              </span>
            )}
          </button>
          {choice.kind === "work" && choice.paperId && (
            <button type="button" className="textButton quiet" onClick={() => look(choice)} title="Cite one of its figures, tables or equations (Tab)">
              Figures and equations <ArrowRight />
            </button>
          )}
          {choice.kind === "object" && (
            <button type="button" className="textButton quiet" onClick={() => void picture(choice.object)} title="Put the picture itself in the notebook">
              Insert picture
            </button>
          )}
        </div>
      ))}
    </div>,
    document.body,
  );
}
