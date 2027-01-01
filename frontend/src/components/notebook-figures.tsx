"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { client, type OwnFigure, type Paper } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { authorsAndYear } from "@/lib/format";
import { workKey } from "@/lib/notebook-citations";
import { workOf, writeClip, type Clip } from "@/lib/notebook-clips";
import { cutFigure, paperObjects } from "@/lib/notebook-figures";
import { addPicture, notebookImage, pastedPictures, PICTURE_TYPES } from "@/lib/notebook-images";
import { folders as folderStore, libraryPapers, ownFigures } from "@/lib/notebook-store";
import type { PaperObject } from "@/lib/objects";
import { related } from "@/lib/open-list";

import { Dialog } from "./dialog";
import { withoutLabel } from "./gallery-panel";
import { More, Plus, Search } from "./icons";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { useNearView, type Place } from "./notebook-nodes";

type Found = PaperObject[] | "failed";

const wordsOf = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);
const has = (text: string, words: string[]) => words.every((word) => text.toLowerCase().includes(word));

/** The writer's own figures, and those of the papers in the notebook's workspace. */
export function FiguresPanel({
  folderId,
  cited,
  onInsert,
  onOpen,
  onError,
}: {
  folderId: string | null;
  /** The keys of the works in the notebook, whose figures come first. */
  cited: ReadonlySet<string>;
  onInsert: (clip: Clip) => void;
  onOpen: (place: Place) => void;
  onError: (caught: unknown) => void;
}) {
  const papers = libraryPapers.use();
  const own = ownFigures.use();
  const folders = folderStore.use();
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(0);
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState<OwnFigure | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** What was found in each paper so far. Only papers that come into view, or are searched, are read. */
  const [found, setFound] = useState<Readonly<Record<string, Found>>>({});
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());

  const workspace = folderPath(folders ?? [], folderId)[0]?.name;
  const near = useMemo(() => {
    const all = related(papers ?? [], (paper) => paper.folder_id, folders ?? [], folderId);
    const isCited = (paper: Paper) => cited.has(workKey({ paperId: paper.id }));
    return [...all.filter(isCited), ...all.filter((paper) => !isCited(paper))];
  }, [papers, folders, folderId, cited]);
  const words = useMemo(() => wordsOf(q), [q]);

  // One paper after the other: each is a whole PDF to open.
  const next = near.find(({ id }) => !(id in found) && (words.length > 0 || seen.has(id)))?.id;
  useEffect(() => {
    if (!next) return;
    paperObjects(next).then(
      (objects) => setFound((now) => ({ ...now, [next]: objects.filter(({ kind }) => kind !== "equation") })),
      () => setFound((now) => ({ ...now, [next]: "failed" })),
    );
  }, [next]);
  const see = (id: string) => setSeen((now) => (now.has(id) ? now : new Set(now).add(id)));

  // One whose folder was deleted is in no workspace, and shows in all of them.
  const loose = (own ?? []).filter((figure) => !figure.folder_id);
  const placed = related((own ?? []).filter((figure) => figure.folder_id), (figure) => figure.folder_id, folders ?? [], folderId);
  const yours = [...placed, ...loose].filter((figure) => has(figure.caption, words));
  const shown = near.flatMap((paper) => {
    const objects = found[paper.id];
    if (!words.length) return [{ paper, objects }];
    if (!Array.isArray(objects)) return [];
    const about = `${paper.title} ${paper.authors.join(" ")}`;
    const matching = objects.filter((object) => has(`${object.label} ${object.caption} ${about}`, words));
    return matching.length ? [{ paper, objects: matching as Found }] : [];
  });
  const looked = near.filter(({ id }) => id in found).length;

  async function add(files: File[]) {
    if (!files.length) return;
    setAdding(files.length);
    const results = await Promise.allSettled(
      files.map(async (file) => {
        const { imageId } = await addPicture(file);
        return client.keepFigure(imageId, { folder_id: folderId });
      }),
    );
    setAdding(0);
    const added = results.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
    ownFigures.set((all) => [...added, ...(all ?? [])]);
    setQ("");
    const failed = results.find((each) => each.status === "rejected");
    if (failed) onError(failed.reason);
  }
  const keep = (figure: OwnFigure, caption: string) =>
    client.keepFigure(figure.id, { caption }).then((saved) => ownFigures.set((all) => (all ?? []).map((each) => (each.id === saved.id ? saved : each))), onError);

  const carriesFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
  return (
    <div
      className={`nbFiguresPanel ${over ? "over" : ""}`}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false)}
      onDrop={(event) => {
        setOver(false);
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        void add([...event.dataTransfer.files]);
      }}
      onPaste={(event) => {
        const pictures = pastedPictures(event.clipboardData);
        if (!pictures.length) return;
        event.preventDefault();
        void add(pictures);
      }}
    >
      <div className="nbSearch">
        <Search />
        <input type="search" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search figures and captions" aria-label="Search figures and captions" />
      </div>
      <div className="nbRefHead">
        <span role="status">{adding ? "Adding…" : words.length && next ? `Looking through ${looked} of ${near.length} papers…` : (workspace ?? "Whole library")}</span>
        <button type="button" className="button small" disabled={adding > 0} title="PNG, JPEG, GIF or WebP. You can also drop or paste one here" onClick={() => picker.current?.click()}>
          <Plus /> Your figure
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept={PICTURE_TYPES.join(",")}
          aria-label="Choose figures to add"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void add(files);
          }}
        />
      </div>
      <div className="nbNoteList">
        {!!yours.length && <p className="nbListHead">Your figures</p>}
        {!!yours.length && (
          <ul className="nbFigureList">
            {yours.map((figure) => (
              <OwnCard key={figure.id} figure={figure} onInsert={onInsert} onCaption={(caption) => keep(figure, caption)} onDelete={() => setRemoving(figure)} />
            ))}
          </ul>
        )}
        {shown.map(({ paper, objects }) => (
          <PaperFigures key={paper.id} paper={paper} objects={objects} onSee={see} onInsert={onInsert} onOpen={onOpen} />
        ))}
        {papers && own && !yours.length && !shown.length && !(words.length && next) && (
          <p className="nbEmpty">{words.length ? "No figure or caption matches." : "No figures here yet. Add your own, or a paper to this workspace."}</p>
        )}
      </div>
      {removing && (
        <Dialog title="Delete this figure?" onClose={() => setRemoving(null)}>
          <p>It is taken out of your figures. Notebooks that already show it keep it.</p>
          <div className="detailsActions">
            <button type="button" className="button" onClick={() => setRemoving(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="button danger"
              onClick={() => {
                client.deleteFigure(removing.id).then(() => ownFigures.set((all) => (all ?? []).filter((each) => each.id !== removing.id)), onError);
                setRemoving(null);
              }}
            >
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const drag = (event: React.DragEvent, clip: Clip, text: string) => {
  writeClip(event.dataTransfer, clip, text);
  event.dataTransfer.effectAllowed = "copy";
};

function OwnCard({ figure, onInsert, onCaption, onDelete }: { figure: OwnFigure; onInsert: (clip: Clip) => void; onCaption: (caption: string) => Promise<void>; onDelete: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const [near, setNear] = useState(false);
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [caption, setCaption] = useState<string | null>(null);
  useNearView(box, useCallback(() => setNear(true), []));
  useEffect(() => {
    if (!near) return;
    let stopped = false;
    let url: string | null = null;
    notebookImage(figure.id).then(
      (file) => !stopped && setSrc((url = URL.createObjectURL(file))),
      () => !stopped && setSrc(null),
    );
    return () => {
      stopped = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [near, figure.id]);
  const clip = (): Clip => ({
    type: "image",
    imageId: figure.id,
    alt: "",
    caption: figure.caption,
    width: picture.current?.naturalWidth || null,
    height: picture.current?.naturalHeight || null,
    size: null,
  });
  const save = () => {
    if (caption !== null && caption.trim() !== figure.caption) void onCaption(caption.trim());
    setCaption(null);
  };
  return (
    <li className="nbFigureCard" draggable={caption === null} onDragStart={(event) => drag(event, clip(), figure.caption || "Figure")}>
      <div ref={box} className="nbFigureThumb">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local blob: URL, nothing to optimize
          <img ref={picture} src={src} alt={figure.caption || "Your figure"} draggable={false} />
        ) : (
          src === null && <span className="hint">It can’t be shown now.</span>
        )}
      </div>
      {caption !== null ? (
        <textarea
          autoFocus
          aria-label="Caption"
          placeholder="What it shows"
          rows={2}
          maxLength={2000}
          value={caption}
          onChange={(event) => setCaption(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              save();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              setCaption(null);
            }
          }}
        />
      ) : figure.caption ? (
        <p title={figure.caption}>{figure.caption}</p>
      ) : (
        <button type="button" className="textButton quiet" onClick={() => setCaption("")}>
          Add a caption
        </button>
      )}
      <div className="nbFigureActions">
        <button type="button" className="textButton" onClick={() => onInsert(clip())}>
          Insert
        </button>
        <Menu
          label={`More for ${figure.caption || "this figure"}`}
          buttonClassName="iconButton small"
          button={<More />}
          align="end"
          items={[
            { label: figure.caption ? "Edit the caption" : "Add a caption", onSelect: () => setCaption(figure.caption) },
            { label: "Delete", danger: true, onSelect: onDelete },
          ]}
        />
      </div>
    </li>
  );
}

function PaperFigures({
  paper,
  objects,
  onSee,
  ...rest
}: {
  paper: Paper;
  /** Undefined until the paper was looked through. */
  objects: Found | undefined;
  onSee: (id: string) => void;
  onInsert: (clip: Clip) => void;
  onOpen: (place: Place) => void;
}) {
  const box = useRef<HTMLElement>(null);
  useNearView(box, useCallback(() => onSee(paper.id), [onSee, paper.id]));
  return (
    <section ref={box} className="nbPaperFigures" aria-label={paper.title}>
      <button type="button" className="nbRefTitle" title="Open the paper beside this notebook" onClick={() => rest.onOpen({ paperId: paper.id, page: null, quote: null })}>
        <MathText text={paper.title} />
      </button>
      <p className="nbRefBy">{authorsAndYear(paper.authors, paper.year)}</p>
      {!objects ? (
        <p className="hint">
          <span className="spinner" aria-hidden /> Looking through the paper…
        </p>
      ) : objects === "failed" || !objects.length ? (
        <p className="hint">{objects === "failed" ? "The paper’s PDF could not be opened." : "No figure or table was found in its text."}</p>
      ) : (
        <ul className="nbFigureList">
          {objects.map((object) => (
            <PaperCard key={`${object.label}-${object.page}`} paper={paper} object={object} {...rest} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PaperCard({ paper, object, onInsert, onOpen }: { paper: Paper; object: PaperObject; onInsert: (clip: Clip) => void; onOpen: (place: Place) => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  /** Null when it can't be cut out of its page. */
  const [cut, setCut] = useState<Awaited<ReturnType<typeof cutFigure>> | undefined>(undefined);
  useNearView(box, useCallback(() => setNear(true), []));
  useEffect(() => {
    if (!near) return;
    let stopped = false;
    cutFigure(paper.id, object, workOf(paper)).then(
      (made) => !stopped && setCut(made),
      () => !stopped && setCut(null),
    );
    return () => {
      stopped = true;
    };
  }, [near, paper, object]);
  const caption = object.caption ? withoutLabel(object.caption, object.label) : "";
  return (
    <li className="nbFigureCard" draggable={!!cut} onDragStart={(event) => cut && drag(event, { type: "figure", ...cut.figure }, object.caption || object.label)}>
      <button ref={box} type="button" className="nbFigureThumb" title={`Open page ${object.page}`} onClick={() => onOpen({ paperId: paper.id, page: object.page, quote: null })}>
        {cut ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
          <img src={cut.src} alt={object.label} draggable={false} />
        ) : (
          cut === null && <span className="hint">It couldn’t be cut out. It’s on page {object.page}.</span>
        )}
      </button>
      <p title={object.caption || undefined}>
        <strong>{object.label}</strong> {caption}
      </p>
      <div className="nbFigureActions">
        {cut !== null && (
          <button type="button" className="textButton" disabled={!cut} onClick={() => cut && onInsert({ type: "figure", ...cut.figure })}>
            Insert
          </button>
        )}
        <button type="button" className="textButton quiet" onClick={() => onInsert({ type: "citation", paperId: paper.id, page: object.page, object: object.label, work: workOf(paper) })}>
          Cite
        </button>
      </div>
    </li>
  );
}
