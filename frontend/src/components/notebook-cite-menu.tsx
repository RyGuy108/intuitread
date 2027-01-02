"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { authorsAndYear } from "@/lib/format";
import { pageChoice, typedPages, workKey, type CitedWork, type PageChoice } from "@/lib/notebook-citations";
import { citationNode, workOf } from "@/lib/notebook-clips";
import { insertClip, insertInline, openCite } from "@/lib/notebook-edit";
import { figureOf, paperObjects } from "@/lib/notebook-figures";
import { folders as folderStore, libraryPapers, outsideSources } from "@/lib/notebook-store";
import { fold } from "@/lib/notebook-notes";
import { isStatement, itemsIn, type OwnItem, type OwnRefAttrs } from "@/lib/notebook-numbers";
import type { PaperObject } from "@/lib/objects";
import { related } from "@/lib/open-list";

import { withoutLabel } from "./gallery-panel";
import { ArrowLeft, ArrowRight, Plus } from "./icons";
import { MathText } from "./math-text";

type Choice =
  | { kind: "work"; key: string; work: CitedWork; paperId: string | null; sourceId: string | null }
  | { kind: "page"; key: string; pages: PageChoice }
  | { kind: "object"; key: string; object: PaperObject }
  | { kind: "own"; key: string; item: OwnItem }
  | { kind: "add"; key: string };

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

/** Opens at "@": cite a paper or an outside source, or a page, figure, table or equation of a paper. */
export function CiteMenu({ editor, numbered, folderId, onAddSource }: { editor: Editor; /** The figures, tables and equations of the notebook have numbers to refer to. */ numbered: boolean; /** Papers of other research are not offered. */ folderId: string | null; onAddSource: (query: string, at: { from: number; to: number }) => void }) {
  const allPapers = libraryPapers.use();
  const folders = folderStore.use();
  const papers = useMemo(() => related(allPapers ?? [], (paper) => paper.folder_id, folders ?? [], folderId), [allPapers, folders, folderId]);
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
      const pages = typedPages(query, inside.work).map((each): Choice => ({ kind: "page", key: `p${each.page}-${each.pageEnd}`, pages: each }));
      const objects = (inside.objects ?? [])
        .filter((object) => fold(`${object.label}${object.caption}`).replace(/\s+/g, "").includes(words))
        .slice(0, 40)
        .map((object): Choice => ({ kind: "object", key: `${object.label}-${object.page}`, object }));
      return [...pages, ...objects];
    }
    const all = [
      ...papers.map((paper) => ({ ...paper, paperId: paper.id as string | null, sourceId: null as string | null })),
      ...(sources ?? []).map((source) => ({ ...source, paperId: null, sourceId: source.id })),
    ];
    const works = findWorks(all, query)
      .slice(0, MOST)
      .map((work): Choice => ({ kind: "work", key: workKey(work), work, paperId: work.paperId, sourceId: work.sourceId }));
    const words = fold(query).split(/\s+/).filter(Boolean);
    const own = itemsIn(editor.state.doc)
      .filter(({ kind }) => numbered || isStatement(kind))
      .filter(({ label, caption }) => words.every((word) => fold(`${label} ${caption}`).includes(word)))
      .slice(0, MOST)
      .map((item): Choice => ({ kind: "own", key: `own${item.pos}`, item }));
    // With nothing typed, a few papers leave room for them.
    return [...(own.length && !words.length ? works.slice(0, 4) : works), ...own, { kind: "add", key: "add" }];
  }, [shown, inside, papers, sources, query, numbered, editor]);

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
    } else if (choice.kind === "own") {
      const { pos, kind, label } = choice.item;
      const to = choice.item.anchor ?? crypto.randomUUID().slice(0, 8);
      if (!choice.item.anchor) editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "anchor", to));
      insertInline(editor, [{ type: "ownRef", attrs: { to, kind, label } satisfies OwnRefAttrs }], from, shown.to);
    } else if (inside && choice.kind === "page") {
      const { page, pageEnd } = choice.pages;
      insertInline(editor, [citationNode({ paperId: inside.paperId, page, pageEnd, work: workOf(inside.work) })], from, to);
    } else if (inside && choice.kind === "object") {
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

  const pageCount = inside && !query.trim() ? (inside.work.page_count ?? 0) : 0;
  if (!shown || (!inside && choices.length === 1 && query.split(" ").length > 4)) return null;
  return createPortal(
    <div className="nbCiteMenu" style={place} ref={list} role="listbox" aria-label="Cite a source" onMouseDown={(event) => event.preventDefault()}>
      {inside && (
        <button type="button" className="nbCiteBack" onClick={() => setInside(null)}>
          <ArrowLeft /> <MathText text={inside.work.title} />
        </button>
      )}
      {pageCount > 0 && (
        <div className="nbCitePages" role="group" aria-label="Cite a page">
          <p className="hint">Choose a page, or type its number. “3-5” cites several.</p>
          <div>
            {Array.from({ length: pageCount }, (_, index) => pageChoice(inside!.work, index + 1)!).map((pages) => (
              <button
                key={pages.page}
                type="button"
                aria-label={`Page ${pages.page}`}
                title={pages.printed ? `Page ${pages.page} of the PDF, printed as ${pages.printed}` : `Cite page ${pages.page}`}
                onClick={() => choose({ kind: "page", key: `p${pages.page}`, pages })}
              >
                {pages.printed ?? pages.page}
              </button>
            ))}
          </div>
        </div>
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
            ) : choice.kind === "own" ? (
              <>
                <span className="nbCiteLabel">
                  {choice.item.label} <span>in this notebook</span>
                </span>
                {choice.item.caption && <span className="nbCiteCaption">{choice.item.caption}</span>}
              </>
            ) : choice.kind === "page" ? (
              <span className="nbCiteLabel">
                {choice.pages.pageEnd ? `Pages ${choice.pages.page}–${choice.pages.pageEnd}` : `Page ${choice.pages.page}`}
                {choice.pages.printed && <span> of the PDF, printed as {choice.pages.printed}</span>}
              </span>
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
            <button type="button" className="textButton quiet" onClick={() => look(choice)} title="Cite a page of it, or one of its figures, tables or equations (Tab)">
              Page or figure <ArrowRight />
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
