"use client";

import { useCallback, useEffect, useState } from "react";

import { client, type Folder, type Paper, type ResearchTopic } from "@/lib/api";
import { chosenTopic, otherTopic, topicName } from "@/lib/research-topic";

import { Dialog } from "./dialog";

/** What the reader says they are researching with the papers of a folder. */
export function FolderTopicDialog({
  folder,
  onSaved,
  onClose,
}: {
  folder: Folder;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [wanted, setWanted] = useState(folder.topic !== "");
  const [text, setText] = useState(folder.topic ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await client.setFolderTopic(folder.id, chosenTopic(wanted, text));
      onSaved();
      onClose();
    } catch (caught) {
      setError((caught as Error).message);
      setSaving(false);
    }
  }

  return (
    <Dialog title="Research topic" className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        The Guide and AI summary of each paper in “{folder.name}” also point out what is useful for this topic. The rest of
        them stays the same.
      </p>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="wide checkLine">
          <input type="checkbox" checked={wanted} onChange={(event) => setWanted(event.target.checked)} />
          <span>Look for what is useful for my topic</span>
        </label>
        <label className="wide">
          What are you researching?
          <textarea
            autoFocus
            rows={3}
            value={text}
            maxLength={300}
            disabled={!wanted}
            placeholder="For example, when should a language model decline to answer?"
            onChange={(event) => setText(event.target.value)}
          />
          <small>A question works better than a word. Left empty, the folder&rsquo;s name is used.</small>
        </label>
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
  reload: () => void;
}

/** The reader's topic for a paper, looked up again when what it comes from changes. */
export function useResearchTopic(paper: Paper): TopicNow {
  const [found, setFound] = useState<Omit<TopicNow, "reload">>({ topic: undefined, folder: null });
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let current = true;
    Promise.all([client.paperTopic(paper.id), paper.folder_id ? client.folders() : []]).then(
      ([{ topic }, folders]) => {
        if (current) setFound({ topic, folder: folders.find((folder) => folder.id === paper.folder_id) ?? null });
      },
      () => undefined, // only a hint is missing then; the server still knows the topic
    );
    return () => {
      current = false;
    };
  }, [paper.id, paper.folder_id, paper.saved_note, asked]);
  const reload = useCallback(() => setAsked((count) => count + 1), []);
  return { ...found, reload };
}

function ChangeTopic({ now }: { now: TopicNow }) {
  const [open, setOpen] = useState(false);
  if (!now.folder) return null;
  return (
    <>
      <button type="button" className="textButton" onClick={() => setOpen(true)}>
        {now.topic ? "Change topic" : "Set a topic"}
      </button>
      {open && <FolderTopicDialog folder={now.folder} onSaved={now.reload} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Before the Guide or summary is written: the topic it will look at, and where to change it. */
export function TopicHint({ now }: { now: TopicNow }) {
  if (now.topic === undefined) return null;
  return (
    <div className="hint topicHint">
      {now.topic ? (
        <>
          Also points out what is useful for your topic, <strong>{topicName(now.topic)}</strong>.{" "}
        </>
      ) : now.folder ? (
        "This folder has no topic, so it covers the paper in general. "
      ) : (
        "To also see what is useful for your research, put this paper in a folder for your topic or add why you saved it."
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
      {written ? "Written for another topic" : "Written without a topic"}.{" "}
      {now.topic ? (
        <>
          Yours is now <strong>{topicName(now.topic)}</strong>.{" "}
        </>
      ) : (
        "You have no topic for it now. "
      )}
      <button type="button" className="textButton" onClick={onAgain}>
        Write it again
      </button>
      {now.folder && " or "}
      <ChangeTopic now={now} />
    </div>
  );
}

/** The heading over what is useful for the reader's topic, with the topic it was written for. */
export function TopicHeading({ title, topic, now }: { title: string; topic: ResearchTopic; now: TopicNow }) {
  const current = now.topic !== undefined && !otherTopic(topic, now.topic);
  return (
    <>
      <h2 className="panelHeading">{title}</h2>
      <div className="hint topicHint">
        {topicName(topic)} {current && <ChangeTopic now={now} />}
      </div>
    </>
  );
}
