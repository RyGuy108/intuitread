"use client";

import { useEditorState, type Editor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { insertInline } from "@/lib/notebook-edit";
import { anchorHeading, findLinks, headingsIn, openLink, type LinkChoice } from "@/lib/notebook-links";
import { folders as folderStore, notebookPlaces, notebooks } from "@/lib/notebook-store";
import { related } from "@/lib/open-list";

import { NotebookIcon } from "./icons";

const ROOM = 340;
const nameOf = (title: string) => title.trim() || "Untitled notebook";

/** Opens at "[[": links to another notebook, or to a heading in it or in this one. */
export function LinkMenu({ editor, notebookId, folderId }: { editor: Editor; notebookId: string; /** Notebooks of other research are not offered. */ folderId: string | null }) {
  const open = useEditorState({ editor, selector: ({ editor }) => (editor.isFocused ? openLink(editor) : null) });
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!open && dismissed !== null) setDismissed(null);
  const shown = open && open.from !== dismissed ? open : null;
  return shown && <Choices key={shown.from} editor={editor} notebookId={notebookId} folderId={folderId} shown={shown} onDismiss={() => setDismissed(shown.from)} />;
}

function Choices({ editor, notebookId, folderId, shown, onDismiss }: Parameters<typeof LinkMenu>[0] & { shown: { query: string; from: number; to: number }; onDismiss: () => void }) {
  const places = notebookPlaces.use();
  const all = notebooks.use();
  const folders = folderStore.use();
  const { query, from, to } = shown;
  const [active, setActive] = useState(0);
  const [asked, setAsked] = useState(query);
  if (asked !== query) {
    setAsked(query);
    setActive(0);
  }
  // Its own headings as they are now, which may not be saved yet.
  const [own] = useState(() => headingsIn(editor.getJSON()));
  const choices = useMemo(() => {
    const near = new Set(related(all ?? [], (each) => each.folder_id, folders ?? [], folderId).map(({ id }) => id));
    const offered = (places ?? []).filter((each) => near.has(each.notebook_id)).map((each) => (each.notebook_id === notebookId ? { ...each, headings: own } : each));
    return findLinks(offered, query, notebookId);
  }, [places, all, folders, folderId, notebookId, own, query]);

  function choose(choice: LinkChoice | undefined) {
    if (!choice) return;
    const { heading, title } = choice;
    const headingId = heading ? (heading.anchor ?? crypto.randomUUID().slice(0, 8)) : null;
    insertInline(editor, [{ type: "notebookLink", attrs: { notebookId: choice.notebookId, headingId, title, heading: heading?.text ?? null } }], from, to);
    // The link finds its heading by its words until then.
    if (heading && !heading.anchor) void anchorHeading(choice.notebookId, heading, headingId!).then(() => notebookPlaces.refresh()).catch(() => undefined);
  }

  const keys = useRef<(event: KeyboardEvent) => boolean>(() => false);
  useEffect(() => {
    keys.current = (event) => {
      if (!choices.length || event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (event.key === "ArrowDown") setActive((active + 1) % choices.length);
      else if (event.key === "ArrowUp") setActive((active - 1 + choices.length) % choices.length);
      else if (event.key === "Enter" || event.key === "Tab") choose(choices[active]);
      else if (event.key === "Escape") onDismiss();
      else return false;
      return true;
    };
  });
  useEffect(() => {
    const dom = editor.view.dom;
    // Before the editor's own keys, as in the list of sources.
    const onKey = (event: KeyboardEvent) => {
      if (!keys.current(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  }, [editor]);

  const list = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<React.CSSProperties>({});
  useLayoutEffect(() => {
    const caret = editor.view.coordsAtPos(from);
    const left = Math.max(8, Math.min(caret.left, window.innerWidth - 348));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the place on screen is only known once drawn
    setPlace(caret.bottom + ROOM > window.innerHeight && caret.top > ROOM ? { left, bottom: window.innerHeight - caret.top + 6 } : { left, top: caret.bottom + 6 });
  }, [editor, from]);
  useEffect(() => {
    list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  if (!choices.length) return null;
  return createPortal(
    <div ref={list} className="nbCiteMenu nbSlash nbLinkMenu" style={place} role="listbox" aria-label="Link to a notebook" onMouseDown={(event) => event.preventDefault()}>
      {choices.map((choice, index) => (
        <button
          key={`${choice.notebookId} ${choice.heading?.at ?? ""}`}
          type="button"
          role="option"
          aria-selected={index === active}
          className={index === active ? "active" : ""}
          onMouseMove={() => index !== active && setActive(index)}
          onClick={() => choose(choice)}
        >
          {choice.heading ? <b className="nbLetter">H{choice.heading.level}</b> : <NotebookIcon />}
          <span>{choice.heading?.text ?? nameOf(choice.title)}</span>
          {choice.heading && <span className="hint">{choice.notebookId === notebookId ? "In this notebook" : nameOf(choice.title)}</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
