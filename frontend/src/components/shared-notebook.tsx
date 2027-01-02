"use client";

import { NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useCitePrefs } from "@/lib/cite-prefs";
import { citationsIn, formatCitations, NO_CITATIONS, type CitedWork } from "@/lib/notebook-citations";
import { Comments, markOpen, placeAt, showComments, threadsOf, type CommentPlace, type NotebookComment } from "@/lib/notebook-comments";
import { takeOver } from "@/lib/notebook-edit";
import { Citation, FigureNode, notebookSchema, PassageNode, type CitationAttrs, type FigureAttrs, type PassageAttrs } from "@/lib/notebook-schema";
import { commentOnShared, readShared, sharedPicture, type SharedNotebook } from "@/lib/shared-notebook";

import { useFormatter } from "./cite-tools";
import { withoutLabel } from "./gallery-panel";
import { BrandMark } from "./icons";
import { ArgumentWithView } from "./notebook-argument";
import { CommentBox, useOpenThread } from "./notebook-comments";
import { FootnoteList } from "./notebook-footnote";
import { PagedWriting } from "./notebook-layout";
import { CitationLink, ImageWithView, NotebookProvider, TableWithCaption, type NotebookView } from "./notebook-nodes";

const LONG = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", year: "numeric" });
const NAME = "intuitread.visitor";

// What comes from a paper is drawn from what the writing says of it: a visitor has no papers.
function CitationView({ node, decorations }: NodeViewProps) {
  return (
    <NodeViewWrapper as="span" className="nbCitation">
      <CitationLink cited={node.attrs as CitationAttrs} pageOnly={decorations.some(({ spec }) => (spec as { pageOnly?: boolean }).pageOnly)} />
    </NodeViewWrapper>
  );
}
function PassageView({ node }: NodeViewProps) {
  const attrs = node.attrs as PassageAttrs;
  return (
    <NodeViewWrapper className={`nbPassage ${attrs.color ? `mark-${attrs.color}` : ""}`}>
      <blockquote>
        {attrs.quote} <CitationLink cited={{ ...attrs, sourceId: null, object: null, narrative: false, showPage: true }} />
      </blockquote>
    </NodeViewWrapper>
  );
}
function FigureView({ node }: NodeViewProps) {
  const { paperId, page, label, caption, work } = node.attrs as FigureAttrs;
  return (
    <NodeViewWrapper as="figure" className="nbFigure">
      <figcaption>
        {label && <strong>{label}</strong>} {withoutLabel(caption, label) || (!label && "Part of a page")} <CitationLink cited={{ paperId, page, work, sourceId: null, quote: null, object: null }} />
      </figcaption>
    </NodeViewWrapper>
  );
}
const SCHEMA = {
  citation: Citation.extend({ addNodeView: () => ReactNodeViewRenderer(CitationView, { as: "span" }) }),
  passage: PassageNode.extend({ addNodeView: () => ReactNodeViewRenderer(PassageView) }),
  figure: FigureNode.extend({ addNodeView: () => ReactNodeViewRenderer(FigureView) }),
  image: ImageWithView,
  table: TableWithCaption,
  argument: ArgumentWithView,
};

/** One notebook, for someone who was sent a link to it: to read, and to comment on. */
export function SharedNotebookPage() {
  const [shared, setShared] = useState<{ token: string; notebook: SharedNotebook } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    const read = () => {
      const token = window.location.hash.slice(1);
      readShared(token).then(
        (notebook) => {
          if (gone) return;
          setShared({ token, notebook });
          setError(null);
        },
        (caught: { message: string; status?: number }) => {
          if (gone) return;
          setError(caught.message);
          // Turned off meanwhile, it is not to be read any more. Without a connection it still is.
          if (caught.status === 404) setShared(null);
        },
      );
    };
    const onReturn = () => document.hidden || read();
    read();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("hashchange", read);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("hashchange", read);
    };
  }, []);

  if (shared) return <Shared key={shared.token} {...shared} />;
  return (
    <div className="signInPage">
      <section className="signInCard">
        <p className="brand">
          <BrandMark /> IntuitRead
        </p>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p className="hint" role="status">
            <span className="spinner" aria-hidden /> Opening the notebook…
          </p>
        )}
      </section>
    </div>
  );
}

function Shared({ token, notebook }: { token: string; notebook: SharedNotebook }) {
  const [sent, setSent] = useState<NotebookComment[]>([]);
  const comments = useMemo(() => [...notebook.comments, ...sent.filter(({ id }) => !notebook.comments.some((each) => each.id === id))], [notebook, sent]);
  const thread = useOpenThread();
  const [name, setName] = useState(() => {
    try {
      return window.localStorage.getItem(NAME) ?? "";
    } catch {
      return "";
    }
  });
  const { style } = useCitePrefs();
  const { format } = useFormatter(style);
  const [selected, setSelected] = useState<{ place: CommentPlace; left: number; top: number } | null>(null);

  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [...notebookSchema({ ...SCHEMA, numbered: notebook.numbered }), Comments.configure({ onOpen: thread.show, onComment: thread.start })],
    content: notebook.content,
    editorProps: { attributes: { class: "nbWriting", "aria-label": "Notebook", role: "document" } },
  });
  useEffect(() => {
    if (!editor) return;
    takeOver(editor, notebook.content);
    editor.commands.setNumbered(notebook.numbered);
  }, [editor, notebook]);

  const { started, open, start } = thread;
  useEffect(() => {
    if (editor) showComments(editor, started ? [...comments, started] : comments);
  }, [editor, comments, started]);
  useEffect(() => {
    if (editor) markOpen(editor, open?.id ?? null);
  }, [editor, open]);

  useEffect(() => {
    if (!editor) return;
    const look = () => {
      const { selection, doc } = editor.state;
      const place = selection.empty ? null : placeAt(doc, selection);
      if (!place) return setSelected(null);
      const end = editor.view.coordsAtPos(selection.to, -1);
      setSelected({ place, left: Math.max(8, Math.min(end.right - 40, window.innerWidth - 110)), top: Math.min(end.bottom + 8, window.innerHeight - 44) });
    };
    editor.on("selectionUpdate", look);
    window.addEventListener("scroll", look, true);
    window.addEventListener("resize", look);
    return () => {
      editor.off("selectionUpdate", look);
      window.removeEventListener("scroll", look, true);
      window.removeEventListener("resize", look);
    };
  }, [editor]);

  const works = useMemo(() => new Map(Object.entries(notebook.works).map(([key, work]) => [key, { ...work, id: key, created_at: "" } satisfies CitedWork])), [notebook]);
  const cites = useMemo(() => {
    if (!format) return NO_CITATIONS;
    try {
      return formatCitations(citationsIn(notebook.content), works, format, style);
    } catch {
      return NO_CITATIONS; // the plain form shows instead
    }
  }, [notebook, works, format, style]);
  const view = useMemo<NotebookView>(
    () => ({
      cites,
      works,
      readOnly: true,
      numbered: notebook.numbered,
      pictureOf: (imageId) => sharedPicture(token, imageId),
      // To the work itself, where it is published.
      onOpen: ({ paperId }) => {
        const work = works.get(`paper:${paperId}`);
        const address = work?.doi ? `https://doi.org/${work.doi}` : work?.arxiv_id ? `https://arxiv.org/abs/${work.arxiv_id}` : work?.published_url;
        if (address) window.open(address, "_blank", "noopener,noreferrer");
      },
    }),
    [cites, works, notebook.numbered, token],
  );

  const call = useCallback((next: string) => {
    setName(next);
    try {
      window.localStorage.setItem(NAME, next);
    } catch {
      // private browsing: it is asked for again the next time
    }
  }, []);
  async function send(body: string) {
    const made = await commentOnShared(token, { name: name.trim(), body, ...(started ? { place: started } : { thread_id: open!.id }) });
    setSent((all) => [...all, made]);
    if (started) {
      thread.close();
      setSelected(null);
    }
  }

  return (
    <NotebookProvider value={view}>
      <div className="sharedNotebook">
        <header className="sharedBar">
          <p className="brand">
            <BrandMark /> IntuitRead
          </p>
          <p>
            Select words to comment on them. Open until {LONG.format(new Date(notebook.expires_at))}.
          </p>
        </header>
        <article className="nbSheet">
          <h1 className="nbTitle">{notebook.title}</h1>
          {editor && <PagedWriting editor={editor} />}
          {editor && <FootnoteList editor={editor} onOpen={(at) => (editor.view.nodeDOM(at) as HTMLElement | null)?.scrollIntoView({ block: "center" })} />}
          {!!cites.references.length && (
            <section className="nbReferences" aria-labelledby="references">
              <header>
                <h2 id="references">References</h2>
              </header>
              <ol>
                {cites.references.map((entry) => (
                  <li key={entry.key} className={entry.label ? "numbered" : ""}>
                    {entry.label && <span>{entry.label}</span>}
                    <span dangerouslySetInnerHTML={{ __html: entry.html }} />
                  </li>
                ))}
              </ol>
            </section>
          )}
        </article>
      </div>
      {selected && !open && (
        <button
          type="button"
          className="button small primary sharedComment"
          style={{ left: selected.left, top: selected.top }}
          // The words stay selected.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => start(selected.place)}
        >
          Comment
        </button>
      )}
      {editor && open && (
        <CommentBox
          key={open.id}
          editor={editor}
          {...open}
          thread={threadsOf(comments).find(({ first }) => first.id === open.id) ?? null}
          writer="The writer"
          name={{ value: name, onChange: call }}
          onSend={send}
          onClose={thread.close}
        />
      )}
    </NotebookProvider>
  );
}
