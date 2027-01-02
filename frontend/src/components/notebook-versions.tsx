"use client";

import { useEditor, type JSONContent } from "@tiptap/react";
import { useEffect, useMemo, useState } from "react";

import { client, type NotebookVersion } from "@/lib/api";
import { differenceMarks, Differences, differences, differencesKey } from "@/lib/notebook-changes";
import { notebookSchema } from "@/lib/notebook-schema";

import { Dialog } from "./dialog";
import { ArgumentWithView } from "./notebook-argument";
import { PagedWriting } from "./notebook-layout";
import { CitationWithView, FigureWithView, ImageWithView, NotebookProvider, PassageWithView, TableWithCaption, type NotebookView } from "./notebook-nodes";

/** The writing as it is on screen, which is in the list too. */
const NOW = "now";
const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function dayOf(date: Date): string {
  const today = new Date();
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}

/** What was written before, by date: to read, to name and to go back to. */
export function NotebookVersions({
  notebookId,
  title,
  now,
  view,
  onRestore,
  onClose,
}: {
  notebookId: string;
  title: string;
  /** The writing on screen. */
  now: JSONContent;
  view: NotebookView;
  onRestore: (version: NotebookVersion) => Promise<void>;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<NotebookVersion[] | null>(null);
  const [chosen, setChosen] = useState(NOW);
  const [marked, setMarked] = useState(true);
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The writing of the versions that were looked at. */
  const [read, setRead] = useState<Record<string, JSONContent>>({});
  const written = useMemo<Record<string, JSONContent>>(() => ({ ...read, [NOW]: now }), [read, now]);

  useEffect(() => {
    client.notebookVersions(notebookId).then(setVersions, (caught: Error) => setError(caught.message));
  }, [notebookId]);

  const version = versions?.find(({ id }) => id === chosen);
  /** The one before it, which its changes are marked against. */
  const before = versions?.[version ? versions.indexOf(version) + 1 : 0]?.id;
  const missing = [chosen, before].filter((id): id is string => !!id && !written[id]).join(" ");
  useEffect(() => {
    if (!missing) return;
    let gone = false;
    Promise.all(missing.split(" ").map(async (id) => [id, (await client.notebookVersion(notebookId, id)).content as JSONContent] as const)).then(
      (found) => !gone && setRead((all) => ({ ...all, ...Object.fromEntries(found) })),
      (caught: Error) => !gone && setError(caught.message),
    );
    return () => {
      gone = true;
    };
  }, [missing, notebookId]);

  const context = useMemo<NotebookView>(
    () => ({
      ...view,
      readOnly: true,
      onOpen: (place) => {
        onClose();
        view.onOpen(place);
      },
    }),
    [view, onClose],
  );

  function choose(id: string) {
    setChosen(id);
    setNaming(false);
    setError(null);
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const nameIt = (name: string) =>
    run(async () => {
      if (version) {
        const named = await client.nameNotebookVersion(notebookId, version.id, name);
        setVersions((all) => all?.map((each) => (each.id === named.id ? named : each)) ?? null);
      } else if (name) {
        await client.keepNotebookVersion(notebookId, name);
        setVersions(await client.notebookVersions(notebookId));
      }
      setNaming(false);
    });

  const days: Array<{ day: string; versions: NotebookVersion[] }> = [];
  for (const each of versions ?? []) {
    const day = dayOf(new Date(each.written_at));
    if (days.at(-1)?.day !== day) days.push({ day, versions: [] });
    days.at(-1)!.versions.push(each);
  }
  const row = (id: string, label: string, name: string, words?: number) => (
    <li key={id}>
      <button type="button" aria-current={chosen === id || undefined} onClick={() => choose(id)}>
        <span>
          {name && <strong>{name}</strong>}
          {label}
        </span>
        {words !== undefined && <span className="versionWords">{words.toLocaleString("en-US")} words</span>}
      </button>
    </li>
  );

  return (
    <Dialog title={`Version history: ${title}`} className="versionsDialog" onClose={onClose}>
      <div className="versionsBody">
        <nav className="versionsList" aria-label="Versions">
          <ul>{row(NOW, "As it is now", "")}</ul>
          {days.map(({ day, versions: those }) => (
            <section key={day}>
              <h3>{day}</h3>
              <ul>{those.map((each) => row(each.id, TIME.format(new Date(each.written_at)), each.name, each.words))}</ul>
            </section>
          ))}
          {versions?.length === 0 && <p className="hint">No earlier versions yet. One is kept each time you pause after writing.</p>}
        </nav>
        <div className="versionsView">
          <div className="versionsTools">
            {naming ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void nameIt(String(new FormData(event.currentTarget).get("name")).trim());
                }}
              >
                <input name="name" autoFocus aria-label="Name of this version" placeholder="Before the rewrite" maxLength={120} defaultValue={version?.name} disabled={busy} />
                <button type="submit" className="button small primary" disabled={busy}>
                  Save
                </button>
                <button type="button" className="button small" onClick={() => setNaming(false)}>
                  Cancel
                </button>
              </form>
            ) : (
              <>
                {version && (
                  <button type="button" className="button small primary" disabled={busy} onClick={() => void run(() => onRestore(version))} title="What is written now is kept as a version first">
                    Restore
                  </button>
                )}
                <button type="button" className="button small" disabled={busy} onClick={() => setNaming(true)}>
                  {version?.name ? "Rename" : "Name this version"}
                </button>
              </>
            )}
            {before && !naming && (
              <label>
                <input type="checkbox" checked={marked} onChange={(event) => setMarked(event.target.checked)} /> Show what changed
              </label>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {written[chosen] && !missing ? (
            <NotebookProvider value={context}>
              <Preview key={chosen} content={written[chosen]} before={marked && before ? written[before] : null} numbered={!!view.numbered} />
            </NotebookProvider>
          ) : (
            !error && (
              <p className="hint" role="status">
                <span className="spinner" aria-hidden /> Loading…
              </p>
            )
          )}
        </div>
      </div>
    </Dialog>
  );
}

function Preview({ content, before, numbered }: { content: JSONContent; before: JSONContent | null; numbered: boolean }) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      ...notebookSchema({ citation: CitationWithView, passage: PassageWithView, figure: FigureWithView, image: ImageWithView, table: TableWithCaption, argument: ArgumentWithView, numbered }),
      Differences,
    ],
    content,
    editorProps: { attributes: { class: "nbWriting", "aria-label": "This version", role: "document" } },
  });
  const [same, setSame] = useState(false);
  useEffect(() => {
    if (!editor) return;
    const { doc, tr } = editor.state;
    const found = before ? differences(editor.schema.nodeFromJSON(before), doc) : [];
    editor.view.dispatch(tr.setMeta(differencesKey, differenceMarks(doc, found)));
    // The first one that changed may be far down.
    const frame = requestAnimationFrame(() => {
      setSame(!!before && !found.length);
      if (!editor.isDestroyed) editor.view.dom.querySelector(".nbAdded, .nbRemoved")?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, before]);
  return (
    <div className="versionsPage" tabIndex={0} role="region" aria-label="Preview">
      {same && <p className="hint">Nothing changed in the writing since the version before.</p>}
      {editor && <PagedWriting editor={editor} />}
    </div>
  );
}
