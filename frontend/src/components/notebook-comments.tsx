"use client";

import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { client } from "@/lib/api";
import { calendarDay } from "@/lib/format";
import { markOpen, movedComments, placeAt, rangeOf, showComments, threadsOf, type CommentPlace, type NotebookComment, type Thread } from "@/lib/notebook-comments";

import { Dialog } from "./dialog";

const WIDTH = 320;
/** The thread that is being started, until it is sent. */
const NEW = "new";
const MOST = 4000;

const withoutThread = (comments: NotebookComment[], id: string) => comments.filter((each) => each.id !== id && each.thread_id !== id);

export interface OpenThread {
  /** The thread that is open beside its words. */
  open: { id: string; focus: boolean } | null;
  started: NotebookComment | null;
  show: (id: string, focus?: boolean) => void;
  close: () => void;
  /** Starts a thread on these words, if there are any. */
  start: (place: CommentPlace | null) => void;
}

/** Which thread is open. It is known apart from the comments, as the editor is made with it. */
export function useOpenThread(): OpenThread {
  const [started, setStarted] = useState<NotebookComment | null>(null);
  const [open, setOpen] = useState<OpenThread["open"]>(null);
  const show = useCallback((id: string, focus = false) => setOpen({ id, focus }), []);
  const close = useCallback(() => {
    setOpen(null);
    setStarted(null);
  }, []);
  const start = useCallback((place: CommentPlace | null) => {
    if (!place) return;
    setStarted({ id: NEW, thread_id: null, ...place, body: "", author: "", created_at: "", resolved_at: null });
    setOpen({ id: NEW, focus: true });
  }, []);
  return useMemo(() => ({ open, started, show, close, start }), [open, started, show, close, start]);
}

export interface CommentsOfNotebook {
  comments: NotebookComment[];
  send: (body: string) => Promise<void>;
  resolve: (id: string, resolved: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** The comments on a notebook. `saved` is whether the writing is: where the words went is kept with it. */
export function useNotebookComments(notebookId: string, editor: Editor | null, saved: boolean, { open, started, close }: OpenThread): CommentsOfNotebook {
  const [comments, setComments] = useState<NotebookComment[]>([]);

  useEffect(() => {
    let gone = false;
    // Without them the writing is as it always was, so a failure is not worth an error.
    const load = () =>
      void client.notebookComments(notebookId).then(
        (found) => !gone && setComments((now) => (JSON.stringify(now) === JSON.stringify(found) ? now : found)),
        () => undefined,
      );
    const onReturn = () => document.hidden || load();
    load();
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [notebookId]);

  const shown = useMemo(() => (started ? [...comments, started] : comments), [comments, started]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) showComments(editor, shown);
  }, [editor, shown]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) markOpen(editor, open?.id ?? null);
  }, [editor, open]);

  const put = useCallback((changed: NotebookComment) => setComments((all) => all.map((each) => (each.id === changed.id ? changed : each))), []);
  useEffect(() => {
    if (!saved || !editor || editor.isDestroyed) return;
    // A moment later: taking over what another window wrote also counts as saved.
    const timer = setTimeout(() => {
      if (editor.isDestroyed) return;
      showComments(editor, shown); // words that were deleted may be back
      for (const { id, place } of movedComments(editor.state)) if (id !== NEW) client.updateNotebookComment(notebookId, id, { place }).then(put, () => undefined);
    }, 500);
    return () => clearTimeout(timer);
  }, [notebookId, editor, saved, put, shown]);

  return useMemo(
    () => ({
      comments,
      send: async (body) => {
        if (!open || !editor) return;
        if (open.id !== NEW) {
          const reply = await client.addNotebookComment(notebookId, { body, thread_id: open.id });
          return setComments((all) => [...all, reply]);
        }
        // The words may have changed while the comment was written.
        const range = rangeOf(editor.state, NEW);
        const place: CommentPlace | null = range && placeAt(editor.state.doc, range);
        if (!place) throw new Error("The words this is about are no longer there.");
        const made = await client.addNotebookComment(notebookId, { body, place });
        setComments((all) => [...all, made]);
        close();
      },
      resolve: async (id, resolved) => {
        put(await client.updateNotebookComment(notebookId, id, { resolved }));
        if (resolved) close();
      },
      remove: async (id) => {
        await client.deleteNotebookComment(notebookId, id);
        setComments((all) => withoutThread(all, id));
        if (open?.id === id) close();
      },
    }),
    [notebookId, editor, comments, open, close, put],
  );
}

/** What was typed and not sent, so that a click elsewhere loses nothing. */
const unsent = new Map<string, string>();

/** A thread beside its words, or the box to start one. */
export function CommentBox({
  editor,
  id,
  thread,
  focus,
  writer = "You",
  name,
  onSend,
  onResolve,
  onDelete,
  onClose,
}: {
  editor: Editor;
  id: string;
  /** Null for one that is being started. */
  thread: Thread | null;
  /** Whether the keyboard goes to it. Otherwise someone who clicked the words can go on writing. */
  focus: boolean;
  /** What the notebook's owner is called, where visitors wrote too. */
  writer?: string;
  /** What a visitor calls themselves, with what they write. */
  name?: { value: string; onChange: (name: string) => void };
  onSend: (body: string) => Promise<void>;
  onResolve?: () => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const kept = `${editor.instanceId} ${id}`;
  const [body, setBody] = useState(() => unsent.get(kept) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [place, setPlace] = useState<React.CSSProperties | null>(null);

  const visible = !!place;
  useEffect(() => {
    if (!focus || !visible) return;
    // After the editor, which takes the focus a frame late when a menu closes.
    const frame = requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [focus, visible]);

  useLayoutEffect(() => {
    const put = () => {
      const range = editor.isDestroyed ? null : rangeOf(editor.state, id);
      if (!range) return;
      const start = editor.view.coordsAtPos(range.from);
      const end = editor.view.coordsAtPos(range.to, -1);
      const height = box.current?.offsetHeight ?? 0;
      const left = Math.max(8, Math.min(start.left - 12, window.innerWidth - Math.min(WIDTH, window.innerWidth - 16) - 8));
      const below = end.bottom + 6;
      if (below + height <= window.innerHeight - 8) setPlace({ left, top: below });
      else if (start.top - height - 6 >= 8) setPlace({ left, top: start.top - height - 6 });
      // On many lines there may be room on neither side.
      else setPlace({ left, top: Math.max(8, window.innerHeight - height - 8) });
    };
    put();
    const grown = new ResizeObserver(put);
    if (box.current) grown.observe(box.current);
    window.addEventListener("scroll", put, true);
    window.addEventListener("resize", put);
    editor.on("transaction", put); // the words of a new one are marked a moment after this is shown
    return () => {
      editor.off("transaction", put);
      grown.disconnect();
      window.removeEventListener("scroll", put, true);
      window.removeEventListener("resize", put);
    };
  }, [editor, id]);

  useEffect(() => {
    const onDown = (event: PointerEvent) => !box.current?.contains(event.target as Node) && onClose();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    // Someone who writes on needs to see the writing.
    const onWritten = () => void (editor.isFocused && onClose());
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    editor.on("update", onWritten);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      editor.off("update", onWritten);
    };
  }, [editor, onClose]);

  function type(words: string) {
    setBody(words);
    if (words) unsent.set(kept, words);
    else unsent.delete(kept);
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
  const send = () =>
    run(async () => {
      if (!body.trim() || busy) return;
      if (name && !name.value.trim()) throw new Error("Write your name too, so that the writer knows who this is from.");
      await onSend(body.trim());
      type("");
      // The button that was pressed is gone, and the keyboard would be nowhere.
      if (thread) field.current?.focus();
      else editor.view.focus();
    });
  /** Back to the writing, for who came by the keyboard. */
  function leave() {
    if (box.current?.contains(document.activeElement)) editor.view.focus();
    onClose();
  }

  return createPortal(
    <div
      ref={box}
      className="nbCommentBox"
      style={place ?? { visibility: "hidden" }}
      role="dialog"
      aria-label={thread ? "Comment" : "New comment"}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        leave();
      }}
    >
      {thread && <Said thread={thread} writer={writer} busy={busy} onDelete={onDelete && ((each) => void run(() => onDelete(each)))} />}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={field}
          aria-label={thread ? "Reply" : "Comment"}
          placeholder={thread ? "Reply" : "Write a comment"}
          rows={thread ? 1 : 3}
          maxLength={MOST}
          value={body}
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            void send();
          }}
        />
        {name && (!thread || body.trim()) && (
          <input aria-label="Your name" placeholder="Your name" maxLength={80} autoComplete="name" value={name.value} onChange={(event) => name.onChange(event.target.value)} />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="nbCommentTools">
          {thread ? (
            onResolve && (
              <button type="button" className="textButton quiet" disabled={busy} onClick={() => void run(onResolve)} title="It goes to the list under ⋯, Comments">
                Resolve
              </button>
            )
          ) : (
            <button
              type="button"
              className="textButton quiet"
              onClick={() => {
                type("");
                leave();
              }}
            >
              Cancel
            </button>
          )}
          {(!thread || body.trim()) && (
            <button type="submit" className="button small primary" disabled={busy || !body.trim()}>
              {thread ? "Reply" : "Comment"}
            </button>
          )}
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** What was said in a thread, in order. */
function Said({ thread, writer = "You", busy, onDelete }: { thread: Thread; writer?: string; busy: boolean; onDelete?: (id: string) => void }) {
  const [sure, setSure] = useState<string | null>(null);
  // Names are only needed where others write too.
  const named = [thread.first, ...thread.replies].some(({ author }) => author);
  return (
    <ol className="nbSaid">
      {[thread.first, ...thread.replies].map((each) => (
        <li key={each.id}>
          <div>
            <span>
              {named && <strong className={each.author ? "" : "writer"}>{each.author || writer}</strong>}
              <time dateTime={each.created_at} title={new Date(each.created_at).toLocaleString()}>
                {calendarDay(each.created_at)}
              </time>
            </span>
            {onDelete && (
              <button
                type="button"
                className={`textButton quiet ${sure === each.id ? "sure" : ""}`}
                disabled={busy}
                onClick={() => (sure === each.id ? onDelete(each.id) : setSure(each.id))}
                onBlur={() => setSure(null)}
              >
                {sure !== each.id ? "Delete" : each === thread.first && thread.replies.length ? "Delete the whole thread?" : "Delete it?"}
              </button>
            )}
          </div>
          <p>{each.body}</p>
        </li>
      ))}
    </ol>
  );
}

/** Every thread, with the resolved ones and those whose words are gone. */
export function CommentsDialog({
  editor,
  comments,
  selected,
  onStart,
  onShow,
  onResolve,
  onDelete,
  onClose,
}: {
  editor: Editor;
  comments: NotebookComment[];
  /** The words that are selected, to comment on without a right click. */
  selected: string;
  onStart: () => void;
  onShow: (id: string) => void;
  onResolve: (id: string, resolved: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    work()
      .catch((caught: Error) => setError(caught.message))
      .finally(() => setBusy(false));
  };
  const threads = threadsOf(comments);
  const settled = threads.filter(({ first }) => first.resolved_at);
  const unsettled = threads.filter(({ first }) => !first.resolved_at).map((thread) => ({ thread, range: rangeOf(editor.state, thread.first.id) }));
  const there = unsettled.filter(({ range }) => range).sort((a, b) => a.range!.from - b.range!.from);
  const gone = unsettled.filter(({ range }) => !range);

  const card = (thread: Thread, tools: React.ReactNode) => (
    <li key={thread.first.id}>
      <blockquote>{thread.first.quote.replace(/\ufffc/g, " ")}</blockquote>
      <Said thread={thread} busy={busy} onDelete={(id) => run(() => onDelete(id))} />
      <div className="nbCommentTools">{tools}</div>
    </li>
  );
  const settle = (id: string, resolved: boolean) => (
    <button type="button" className="textButton quiet" disabled={busy} onClick={() => run(() => onResolve(id, resolved))}>
      {resolved ? "Resolve" : "Open again"}
    </button>
  );
  const part = (title: string, cards: React.ReactNode[]) =>
    !!cards.length && (
      <section>
        <h3>{title}</h3>
        <ul>{cards}</ul>
      </section>
    );

  return (
    <Dialog title="Comments" className="commentsDialog" onClose={onClose}>
      {selected && (
        <button type="button" className="button" onClick={onStart}>
          Comment on “{selected.length > 40 ? `${selected.slice(0, 40).trimEnd()}…` : selected}”
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {part(
        "In the writing",
        there.map(({ thread }) =>
          card(
            thread,
            <>
              {settle(thread.first.id, true)}
              <button type="button" className="textButton" onClick={() => onShow(thread.first.id)}>
                Show
              </button>
            </>,
          ),
        ),
      )}
      {part(
        "On words that are no longer there",
        gone.map(({ thread }) => card(thread, settle(thread.first.id, true))),
      )}
      {part(
        "Resolved",
        settled.map((thread) => card(thread, settle(thread.first.id, false))),
      )}
      {!threads.length && !selected && <p className="hint">No comments.</p>}
    </Dialog>
  );
}
