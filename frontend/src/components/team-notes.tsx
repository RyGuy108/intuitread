"use client";

import Link from "next/link";
import { createContext, useContext, useEffect, useRef, useState } from "react";

import { client, type PaperInTeam, type SharedKind, type SharedNote, type TeamNotesOn } from "@/lib/api";
import { inReadingOrder, KIND_LABEL, personColor, saveMarkdown, sharedOn, shareOf, teamNotesHref, teamNotesMarkdown } from "@/lib/teams";

import { Download, PeopleIcon } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { Markdown } from "./markdown";
import { Menu } from "./menu";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

type Jump = (page: number, quote?: string) => void;

/** The teams that the open paper is in, for the share buttons beside the reader's own notes. */
export interface Sharing {
  places: PaperInTeam[];
  onChange: (place: PaperInTeam) => void;
  onError: (error: unknown) => void;
}
const SharingContext = createContext<Sharing>({ places: [], onChange: () => undefined, onError: () => undefined });
export const SharingProvider = SharingContext.Provider;

/** Lets a team see one of the reader's own notes, or stops that. Shows nothing for a paper in no team. */
export function ShareToggle({ kind, noteId, compact }: { kind: SharedKind; noteId: string; compact?: boolean }) {
  const { places, onChange, onError } = useContext(SharingContext);
  const [busy, setBusy] = useState(false);
  if (!places.length) return null;
  const sharedIn = places.filter((place) => shareOf(place, kind, noteId));

  async function toggle(place: PaperInTeam) {
    if (busy) return;
    setBusy(true);
    try {
      const share = shareOf(place, kind, noteId);
      onChange(await (share ? client.stopSharing(share.id) : client.shareNote(place.team_paper.id, kind, noteId)));
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  const label = sharedIn.length ? "Shared" : "Share";
  const className = `shareToggle ${compact ? "iconButton small" : "textButton"} ${sharedIn.length ? "on" : ""}`;
  const content = (
    <>
      <PeopleIcon />
      {!compact && label}
    </>
  );
  if (places.length > 1) {
    return (
      <Menu
        label="Share with a team"
        buttonClassName={className}
        button={content}
        align="end"
        items={places.map((place) => ({
          key: place.team_paper.id,
          label: `${place.team_name}, ${place.folder_name}`,
          checked: sharedIn.includes(place),
          onSelect: () => void toggle(place),
        }))}
      />
    );
  }
  const [place] = places;
  const title = sharedIn.length ? `${place.team_name} sees this. Click to stop sharing it.` : `Share this with ${place.team_name}`;
  return (
    <button type="button" className={className} disabled={busy} aria-pressed={!!sharedIn.length} aria-label={title} title={title} onClick={() => void toggle(place)}>
      {content}
    </button>
  );
}

/** Says, without a hover, that a team sees this note. */
export function SharedMark({ kind, noteId }: { kind: SharedKind; noteId: string }) {
  const { places } = useContext(SharingContext);
  return places.some((place) => shareOf(place, kind, noteId)) ? <span className="sharedMark">Shared</span> : null;
}

/** The Team tab of the reader. */
export function TeamPanel({ places, onChange, onJump, focus }: { places: PaperInTeam[]; onChange: (place: PaperInTeam) => void; onJump: Jump; focus: { id: string; key: number } | null }) {
  const [picked, setPicked] = useState<string | null>(null);
  const focused = focus && places.find((place) => place.notes.some((note) => note.id === focus.id));
  const place = places.find((p) => p.team_paper.id === picked) ?? focused ?? places[0];
  if (!place) return null;
  return (
    <div className="teamPanel">
      {places.length > 1 ? (
        <label className="teamPick">
          <span className="visuallyHidden">Team folder</span>
          <select value={place.team_paper.id} onChange={(event) => setPicked(event.target.value)}>
            {places.map((p) => (
              <option key={p.team_paper.id} value={p.team_paper.id}>
                {p.team_name}, {p.folder_name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <h2 className="teamPanelTitle">
          {place.team_name}, {place.folder_name}
        </h2>
      )}
      <TeamNotes key={place.team_paper.id} place={place} onChange={onChange} onJump={onJump} focus={focus} />
    </div>
  );
}

/** What the members have shared on a paper, with their replies. */
export function TeamNotes({
  place,
  onChange,
  onJump,
  focus,
}: {
  place: PaperInTeam;
  onChange: (place: PaperInTeam) => void;
  /** Left out where the paper is not on screen. */
  onJump?: Jump;
  /** A note to bring into view. */
  focus?: { id: string; key: number } | null;
}) {
  const [person, setPerson] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const people = [...new Map(place.notes.map((note) => [note.user_id, note.mine ? "You" : note.name]))];
  const chosen = people.some(([id]) => id === person) ? person : "";
  const shown = inReadingOrder(place.notes).filter((note) => !chosen || note.user_id === chosen || note.id === focus?.id);

  const focusId = focus?.id;
  const focusKey = focus?.key;
  useEffect(() => {
    if (focusId) list.current?.querySelector(`[data-share="${focusId}"]`)?.scrollIntoView({ block: "center" });
  }, [focusId, focusKey]);

  /** Whether it was done. */
  async function attempt(action: () => Promise<PaperInTeam>): Promise<boolean> {
    setError(null);
    try {
      onChange(await action());
      return true;
    } catch (caught) {
      setError((caught as Error).message);
      return false;
    }
  }

  return (
    <div className="teamNotes">
      {place.notes.length > 0 && (
        <div className="teamNotesBar">
          <label>
            <span className="visuallyHidden">Whose notes</span>
            <select value={chosen} onChange={(event) => setPerson(event.target.value)}>
              <option value="">Everyone</option>
              {people.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="textButton"
            onClick={() => saveMarkdown(`${place.team_paper.title} team notes`, teamNotesMarkdown(place.folder_name, [place]))}
          >
            <Download /> Export
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {place.notes.length === 0 && (
        <div className="emptyPanel">
          <h2>Nothing shared yet</h2>
          <p>
            {onJump
              ? "Your notes are private. To show one to the team, press the people button on a highlight or margin note in Notes, on My summary, or under an answer in Ask."
              : "Notes appear here when someone in the team shares one."}
          </p>
        </div>
      )}
      <ol ref={list} className="teamNoteList">
        {shown.map((note) => (
          <TeamNote key={note.id} note={note} focused={note.id === focusId} onJump={onJump} attempt={attempt} />
        ))}
      </ol>
    </div>
  );
}

function TeamNote({
  note,
  focused,
  onJump,
  attempt,
}: {
  note: SharedNote;
  focused: boolean;
  onJump?: Jump;
  attempt: (action: () => Promise<PaperInTeam>) => Promise<boolean>;
}) {
  const [reply, setReply] = useState<string | null>(null);
  const send = async () => {
    if (reply?.trim() && (await attempt(() => client.replyToNote(note.id, reply)))) setReply(null);
  };
  return (
    <li data-share={note.id} className={focused ? "focused" : undefined}>
      <div className="noteCardHead">
        <PersonName userId={note.user_id} name={note.mine ? "You" : note.name} />
        <span>{KIND_LABEL[note.kind]}</span>
        {note.kept && !note.mine && <span title="They left this copy with the team when they left">Has left the team</span>}
        {note.page_number !== null &&
          (onJump ? (
            <button className="pageLink" onClick={() => onJump(note.page_number!, note.quote ?? undefined)}>
              p. {note.page_number}
            </button>
          ) : (
            <span>p. {note.page_number}</span>
          ))}
      </div>
      {note.quote && <blockquote className="teamQuote">{note.quote}</blockquote>}
      {note.question && <p className="teamQuestion">{note.question}</p>}
      {note.text.trim() && (
        <div className="noteText">
          <Markdown text={note.text} />
        </div>
      )}
      {note.replies.length > 0 && (
        <ul className="teamReplies">
          {note.replies.map((item) => (
            <li key={item.id}>
              <strong>{item.mine ? "You" : item.name}</strong> <time dateTime={item.created_at}>{DATE.format(new Date(item.created_at))}</time>
              {item.mine && (
                <button type="button" className="textButton" onClick={() => void attempt(() => client.deleteReply(item.id))}>
                  Delete
                </button>
              )}
              <Markdown text={item.text} />
            </li>
          ))}
        </ul>
      )}
      {reply === null ? (
        <div className="teamNoteActions">
          <button type="button" className="textButton" onClick={() => setReply("")}>
            Reply
          </button>
          {note.mine && (
            <button type="button" className="textButton" onClick={() => void attempt(() => client.stopSharing(note.id))}>
              Stop sharing
            </button>
          )}
          {!note.mine && note.can_remove && (
            <ConfirmButton
              label="Take down"
              question={note.kept ? "Delete it for everyone? This is the team’s only copy." : `Stop showing ${note.name}’s note to the team?`}
              confirmLabel="Take down"
              onConfirm={() => void attempt(() => client.stopSharing(note.id))}
            />
          )}
        </div>
      ) : (
        <form
          className="teamReplyForm"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <textarea
            autoFocus
            rows={2}
            maxLength={5000}
            aria-label={`Reply to ${note.mine ? "your note" : note.name}`}
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setReply(null);
              } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
            }}
          />
          <div className="tipActions">
            <button className="button small primary" disabled={!reply.trim()}>
              Reply
            </button>
            <button type="button" className="button small" onClick={() => setReply(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** Says who in one's teams has shared notes on a work, with a link to them. */
export function TeamNotesLinks({ on }: { on: TeamNotesOn[] }) {
  return on.map((each) => (
    <Link key={each.team_paper_id} className="textButton teamNotesLink" href={teamNotesHref(each)}>
      <PeopleIcon /> {sharedOn(each)}
    </Link>
  ));
}

/** A name with the color that marks this person's notes on the pages. */
export function PersonName({ userId, name }: { userId: string; name: string }) {
  return (
    <span className="personName">
      <span className="personMark" style={{ background: personColor(userId) }} aria-hidden />
      {name}
    </span>
  );
}
