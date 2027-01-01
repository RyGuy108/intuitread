"use client";

import { useCallback, useEffect, useState } from "react";

import { client, type Folder, type Paper, type ResearchTopic } from "@/lib/api";
import { chosenTopic, folderQuestion, otherTopic, topicName } from "@/lib/research-topic";

import { Dialog } from "./dialog";

const CHANGED = "intuitread:research-question";

/** To be called when one was changed. */
export const questionChanged = () => void window.dispatchEvent(new Event(CHANGED));

/** Runs when a research question was changed anywhere on the page, so every place shows the same one. */
export function useQuestionChanged(onChanged: () => void) {
  useEffect(() => {
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, [onChanged]);
}

/** The one research question of a folder: shown while reading and writing, and used by its Guides. */
export function FolderTopicDialog({
  folder,
  folders,
  onSaved,
  onClose,
}: {
  folder: Folder;
  folders: Folder[];
  onSaved?: () => void;
  onClose: () => void;
}) {
  const around = folderQuestion(folders, folder.parent_id);
  const [fallBack, setFallBack] = useState(folder.topic !== "");
  const [text, setText] = useState(folder.topic ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await client.setFolderTopic(folder.id, chosenTopic(text, fallBack));
      questionChanged();
      onSaved?.();
      onClose();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <Dialog title="Research question" className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        What you want to find out with the papers in “{folder.name}”. It stays in view while you read them, you can
        search the literature with it, and their Guides point out what is useful for it.
      </p>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="wide">
          Your question
          <textarea
            autoFocus
            rows={3}
            value={text}
            maxLength={300}
            placeholder="For example, when should a language model decline to answer?"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {!text.trim() && (
          <label className="wide checkLine">
            <input type="checkbox" checked={fallBack} onChange={(event) => setFallBack(event.target.checked)} />
            <span>
              {around
                ? `Without one, use the question of “${around.folder.name}”`
                : "Without one, Guides go by the folder’s name"}
              {around && <small>{around.text}</small>}
            </span>
          </label>
        )}
        {error && (
          <p className="error wide" role="alert">
            {error}
          </p>
        )}
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={saving}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export interface TopicNow {
  /** Undefined until it is known. */
  topic: ResearchTopic | null | undefined;
  folder: Folder | null;
  folders: Folder[];
}

/** The reader's topic for a paper, looked up again when what it comes from changes. */
export function useResearchTopic(paper: Paper): TopicNow {
  const [found, setFound] = useState<TopicNow>({ topic: undefined, folder: null, folders: [] });
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let current = true;
    Promise.all([client.paperTopic(paper.id), paper.folder_id ? client.folders() : []]).then(
      ([{ topic }, folders]) => {
        if (current) setFound({ topic, folder: folders.find((folder) => folder.id === paper.folder_id) ?? null, folders });
      },
      () => undefined, // only a hint is missing then; the server still knows the topic
    );
    return () => {
      current = false;
    };
  }, [paper.id, paper.folder_id, paper.saved_note, asked]);
  useQuestionChanged(useCallback(() => setAsked((count) => count + 1), []));
  return found;
}

function ChangeTopic({ now }: { now: TopicNow }) {
  const [open, setOpen] = useState(false);
  if (!now.folder) return null;
  const question = folderQuestion(now.folders, now.folder.id);
  return (
    <>
      <button type="button" className="textButton" onClick={() => setOpen(true)}>
        {question ? "Change question" : "Add a research question"}
      </button>
      {open && <FolderTopicDialog folder={question?.folder ?? now.folder} folders={now.folders} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Before the Guide is written: the topic it will look at, and where to change it. */
export function TopicHint({ now }: { now: TopicNow }) {
  if (now.topic === undefined) return null;
  return (
    <div className="hint topicHint">
      {now.topic ? (
        <>
          Also points out what is useful for your research, <strong>{topicName(now.topic)}</strong>.{" "}
        </>
      ) : now.folder ? (
        "This folder has no research question, so it covers the paper in general. "
      ) : (
        "To also see what is useful for your research, put this paper in a folder or add why you saved it."
      )}
      <ChangeTopic now={now} />
    </div>
  );
}

/** Once it is written: says when it was for another topic than the reader has now. */
export function TopicChanged({
  now,
  written,
  onAgain,
}: {
  now: TopicNow;
  written: ResearchTopic | null | undefined;
  onAgain: () => void;
}) {
  if (now.topic === undefined || !otherTopic(written, now.topic)) return null;
  return (
    <div className="levelNote">
      {written ? "Written for another research question or topic" : "Written without a research question"}.{" "}
      {now.topic ? (
        <>
          Yours is now <strong>{topicName(now.topic)}</strong>.{" "}
        </>
      ) : (
        "You have none for it now. "
      )}
      <button type="button" className="textButton" onClick={onAgain}>
        Write it again
      </button>
      {now.folder && " or "}
      <ChangeTopic now={now} />
    </div>
  );
}

/** The topic that what follows was written for. */
export function TopicLine({ topic, now }: { topic: ResearchTopic; now: TopicNow }) {
  const current = now.topic !== undefined && !otherTopic(topic, now.topic);
  return (
    <div className="hint topicHint topicLine">
      {topicName(topic)} {current && <ChangeTopic now={now} />}
    </div>
  );
}
