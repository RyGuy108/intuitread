"use client";

import { useMemo, useState } from "react";

import { countTags, offeredTags, sameTag, tidyTag } from "@/lib/notebook-notes";
import { changeNoteTags, noteTags, readerNotes } from "@/lib/notebook-store";

import { Dialog } from "./dialog";
import { ChevronRight, Close, Plus } from "./icons";
import { ThemePicker } from "./theme-picker";

const SUGGESTED = ["Critiques", "Observations", "Questions", "Methods", "To cite"];
/** What the server keeps. */
const MOST_TAGS = 50;

/** What someone sets up once. What has a dialog of its own is opened from here. */
export function SettingsDialog({
  onModel,
  onConnect,
  connectProblem,
  onClose,
}: {
  /** Undefined for someone who doesn't choose the AI model of this copy. */
  onModel?: () => void;
  /** Undefined where Obsidian and Notion can't be connected. */
  onConnect?: () => void;
  connectProblem: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog title="Settings" className="settingsDialog" onClose={onClose}>
      <NoteTagSettings />
      <section>
        <ThemePicker />
      </section>
      {(onModel || onConnect) && (
        <section>
          {onModel && (
            <button type="button" className="settingsRow" onClick={onModel}>
              <span>
                AI model <small>Which AI answers, and its API key</small>
              </span>
              <ChevronRight />
            </button>
          )}
          {onConnect && (
            <button type="button" className="settingsRow" onClick={onConnect}>
              <span>
                Obsidian and Notion <small>Keep a copy of your notes there</small>
              </span>
              {connectProblem && <span className="navProblem">Needs attention</span>}
              <ChevronRight />
            </button>
          )}
        </section>
      )}
    </Dialog>
  );
}

function NoteTagSettings() {
  const setUp = noteTags.use();
  const notes = readerNotes.use();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const times = useMemo(() => new Map(countTags(notes ?? []).map(([tag, count]) => [tag.toLowerCase(), count])), [notes]);
  const shown = useMemo(() => offeredTags(setUp ?? [], notes ?? []), [setUp, notes]);
  const isSetUp = (tag: string) => !!setUp?.some((own) => sameTag(own, tag));
  const suggested = SUGGESTED.filter((tag) => !shown.some((own) => sameTag(own, tag)));

  const change = (next: (tags: string[]) => string[]) => {
    setError("");
    changeNoteTags(next).catch((caught) => setError((caught as Error).message));
  };
  const add = (names: string[]) => {
    const fresh = names
      .map(tidyTag)
      .filter((tag, at, all) => tag && !isSetUp(tag) && all.findIndex((other) => sameTag(other, tag)) === at);
    if ((setUp?.length ?? 0) + fresh.length > MOST_TAGS) return setError(`Up to ${MOST_TAGS} tags can be set up here.`);
    setText("");
    if (fresh.length) change((tags) => [...tags, ...fresh]);
  };

  return (
    <section className="settingsTags">
      <h3>Note tags</h3>
      <p className="hint">Offered whenever you tag a highlight or margin note, in every workspace.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add(text.split(/[,;\n]/));
        }}
      >
        <input
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="critiques, observations"
          aria-label="New tags, with commas between them"
        />
        <button type="submit" className="button" disabled={!setUp || !text.trim()}>
          Add
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!!shown.length && (
        <ul className="settingsTagList" aria-label="Your tags">
          {shown.map((tag) => {
            const count = times.get(tag.toLowerCase()) ?? 0;
            return (
              <li key={tag.toLowerCase()} className="noteTag">
                {tag}
                {!!count && (
                  <span className="foldCount" title={`On ${count} ${count === 1 ? "note" : "notes"}`}>
                    {count}
                  </span>
                )}
                {isSetUp(tag) && !count && (
                  <button type="button" onClick={() => change((tags) => tags.filter((own) => !sameTag(own, tag)))} aria-label={`Remove the tag ${tag}`} title="Remove">
                    <Close />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.some((tag) => times.has(tag.toLowerCase())) && <p className="hint">A number says how many notes have the tag. It can be removed here once none does.</p>}
      {setUp && !!suggested.length && (
        <div className="settingsSuggested">
          <span>Suggestions</span>
          {suggested.map((tag) => (
            <button key={tag} type="button" className="nbPill" onClick={() => add([tag])} aria-label={`Add the tag ${tag}`}>
              <Plus /> {tag}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
