"use client";

import { useEffect, useState } from "react";

import type { Connection, Level } from "@/lib/api";
import { byRelation, connect, otherPassages, type Connected, type Selected } from "@/lib/connect";
import { authorsAndYear } from "@/lib/format";
import { sourceHref } from "@/lib/passage-link";

import { Check, Plus } from "./icons";
import { Markdown } from "./markdown";
import { MathText } from "./math-text";
import { SourceLink } from "./source-link";

/** What the reader's other papers say about a passage of this one. */
export function ConnectView({
  paperId,
  selected,
  level,
  onJump,
  onNote,
  onBack,
}: {
  paperId: string;
  selected: Selected;
  level: Level;
  onJump: (page: number, quote?: string) => void;
  /** Keep a connection as a note on the passage. Resolves to whether it was saved. */
  onNote: (connection: Connection) => Promise<boolean>;
  onBack: () => void;
}) {
  const [{ nearby, connections, error }, setState] = useState<Connected>({ nearby: null, connections: null, error: null });
  // One at a time: they are added to the same note.
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => connect(paperId, selected, level, setState), [paperId, selected, level, attempt]);

  const others = otherPassages(nearby, connections);
  const alone = nearby?.searched === 0;
  const nothing = !!nearby && !nearby.passages.length && !connections?.length;
  // Without passages to read, the AI has nothing to say either.
  const reading = !connections && !error && !alone && !nothing;

  return (
    <div className="connectView">
      <div className="chatHead">
        <button className="textButton" onClick={onBack}>
          ← Back to chat
        </button>
      </div>
      <h2>In your other papers</h2>
      <button className="connectSource" type="button" onClick={() => onJump(selected.page, selected.text)} title="Show it in the paper">
        <MathText text={selected.text.length > 280 ? `${selected.text.slice(0, 280)}…` : selected.text} />
      </button>
      {error && (
        <p className="error" role="alert">
          {nearby?.passages.length ? "The AI could not compare these passages" : "Couldn’t connect this passage"}: {error}{" "}
          <button className="textButton" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      <div aria-live="polite">
        {alone ? (
          <p className="hint">This is the only paper in your library. Add another one, and passages can be connected to it.</p>
        ) : nothing ? (
          <p className="hint">
            None of your {nearby.searched === 1 ? "other papers" : `${nearby.searched} other papers`} has a passage close to this one. A
            shorter selection, such as one term, finds more.
          </p>
        ) : (
          reading && (
            <p className="turnStatus" role="status">
              <span className="spinner" aria-hidden />
              {nearby ? "Comparing them with your passage…" : "Looking through your other papers…"}
            </p>
          )
        )}
        {connections &&
          byRelation(connections).map(({ label, found }) => (
            <section key={label} aria-label={label}>
              <h3>{label}</h3>
              <ul className="connections">
                {found.map((connection) => (
                  <ConnectionItem
                    key={`${connection.passage.paper_id} ${connection.passage.quote}`}
                    connection={connection}
                    disabled={saving}
                    onNote={async (kept) => {
                      setSaving(true);
                      const done = await onNote(kept);
                      setSaving(false);
                      return done;
                    }}
                  />
                ))}
              </ul>
            </section>
          ))}
        {connections?.length === 0 && others.length > 0 && (
          <p className="hint">None of these passages defines, supports or contradicts yours. They are the closest in wording.</p>
        )}
      </div>
      {others.length > 0 && (
        <section aria-label="Passages with similar wording">
          <h3>{connections?.length ? "Also similar in wording" : "Similar in wording"}</h3>
          <ul className="passages">
            {others.map((passage) => (
              <li key={`${passage.paper_id} ${passage.page_number} ${passage.quote}`}>
                <SourceLink source={passage} href={sourceHref(passage)} newTab>
                  <PaperName passage={passage} />
                </SourceLink>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function PaperName({ passage }: { passage: Connection["passage"] }) {
  return (
    <>
      <span className="connectTitle">
        <MathText text={passage.title} />
      </span>
      {authorsAndYear(passage.authors, passage.year)}
    </>
  );
}

function ConnectionItem({
  connection,
  disabled,
  onNote,
}: {
  connection: Connection;
  disabled: boolean;
  onNote: (connection: Connection) => Promise<boolean>;
}) {
  const [saved, setSaved] = useState(false);
  const { note, passage } = connection;
  return (
    <li>
      {note && <Markdown text={note} />}
      <SourceLink source={passage} href={sourceHref(passage)} newTab>
        <PaperName passage={passage} />
      </SourceLink>
      <button
        className="textButton"
        disabled={saved || disabled}
        onClick={() => void onNote(connection).then(setSaved)}
      >
        {saved ? (
          <>
            <Check /> In your notes
          </>
        ) : (
          <>
            <Plus /> Add to my notes
          </>
        )}
      </button>
    </li>
  );
}
