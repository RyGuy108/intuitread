"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { client, type PaperInTeam, type Team, type TeamFolder, type TeamPaper } from "@/lib/api";
import { authorLine } from "@/lib/format";
import { saveMarkdown, teamNotesMarkdown } from "@/lib/teams";
import { useOnReturn } from "@/lib/use-on-return";

import { Dialog } from "./dialog";
import { Download, FolderIcon, LinkIcon, More, PeopleIcon, Plus, Search } from "./icons";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { useDrop, type Drops } from "./paper-list";
import { TeamListsTables } from "./team-lists";
import { TeamNotes } from "./team-notes";
import { TeamReferences } from "./team-references";
import type { TeamPopup } from "./team-dialogs";
import { WhySavedForm } from "./why-saved";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** What is done with papers of one's own that are dropped on a team folder: they are shared, if one may. */
const sharedIn = (folder: TeamFolder, paperDrag: string, onPopup: (popup: TeamPopup) => void): Drops | undefined =>
  folder.can_edit ? { [paperDrag]: (paperIds) => onPopup({ kind: "share", paperIds: paperIds.filter(Boolean), folderId: folder.id }) } : undefined;

interface SharedProps {
  team: Team;
  /** The kind of drag that carries papers. */
  paperDrag: string;
  onSelect: (folderId: string) => void;
  onPopup: (popup: TeamPopup) => void;
}

/** The folders that a team shares, in the sidebar of its workspace. */
export function TeamFolders({ team, selected, paperDrag, onSelect, onPopup }: Pick<SharedProps, "team" | "onSelect"> & Partial<SharedProps> & { selected: string | null }) {
  return (
    <>
      <div className="sectionHead">
        <h2>Shared with the team</h2>
        {onPopup && (
          <button className="iconButton" onClick={() => onPopup({ kind: "folder", teamId: team.id })} aria-label="New shared folder" title="New shared folder">
            <Plus />
          </button>
        )}
      </div>
      <ul className="navList" aria-label={`Folders of ${team.name}`}>
        {team.folders.map((folder) => (
          <TeamFolderRow key={folder.id} folder={folder} open={selected === folder.id} takes={paperDrag && onPopup ? sharedIn(folder, paperDrag, onPopup) : undefined} onSelect={() => onSelect(folder.id)} />
        ))}
        {onPopup && (<li>
          <button onClick={() => onPopup({ kind: "team", teamId: team.id })}>
            <PeopleIcon />
            <span className="navLabel">People and settings</span>
            <span className="count">{team.members.length}</span>
          </button>
        </li>)}
      </ul>
    </>
  );
}

function TeamFolderRow({ folder, open, takes, onSelect }: { folder: TeamFolder; open: boolean; takes?: Drops; onSelect: () => void }) {
  const drop = useDrop(takes);
  return (
    <li className="folderRow teamFolderRow">
      <button className={`${open ? "active" : ""} ${drop.over ? "dropTarget" : ""}`} aria-current={open ? "page" : undefined} onClick={onSelect} {...drop.handlers}>
        <FolderIcon />
        <span className="navLabel">{folder.name}</span>
        {folder.papers > 0 && <span className="count">{folder.papers}</span>}
      </button>
    </li>
  );
}

/** What a team shares, at the top of its workspace, and that the rest of it is the reader's alone. */
export function TeamShared({ team, paperDrag, onSelect, onPopup }: SharedProps) {
  return (
    <section className="teamShared" aria-labelledby="team-shared-heading">
      <header>
        <h2 id="team-shared-heading">Shared with the team</h2>
        <button className="button small" onClick={() => onPopup({ kind: "folder", teamId: team.id })}>
          <Plus /> New shared folder
        </button>
        <button className="button small" onClick={() => onPopup({ kind: "team", teamId: team.id })}>
          <PeopleIcon /> {team.members.length === 1 ? "Invite people" : `${team.members.length} people`}
        </button>
      </header>
      <p>
        {team.folders.length
          ? "Everyone in the team sees these folders. The papers, notebooks and searches below are yours alone until you share them."
          : "Make a folder that everyone in the team sees, and share papers and the notes you choose in it. The rest of this workspace is yours alone."}
      </p>
      <ul className="folderTiles" aria-label="Shared folders">
        {team.folders.map((folder) => (
          <TeamFolderTile key={folder.id} folder={folder} takes={sharedIn(folder, paperDrag, onPopup)} onOpen={() => onSelect(folder.id)} />
        ))}
      </ul>
    </section>
  );
}

function TeamFolderTile({ folder, takes, onOpen }: { folder: TeamFolder; takes?: Drops; onOpen: () => void }) {
  const drop = useDrop(takes);
  return (
    <li>
      <button type="button" className={drop.over ? "dropTarget" : ""} onClick={onOpen} {...drop.handlers}>
        <FolderIcon />
        <span>{folder.name}</span>
        <span className="count">{folder.papers}</span>
      </button>
    </li>
  );
}

type FolderTab = "papers" | "references" | "lists";
const TABS: Array<[FolderTab, string]> = [
  ["papers", "Papers"],
  ["references", "References"],
  ["lists", "Reviews"],
];

export function TeamFolderView({
  team,
  folder,
  view: first = "papers",
  notesOf,
  onOpenReview,
  onPopup,
  onChanged,
  onDeleted,
}: {
  team: Team;
  folder: TeamFolder;
  /** What to show first. */
  view?: FolderTab;
  /** A paper of the folder whose shared notes to open at once. */
  notesOf?: string;
  onOpenReview: (id: string) => void;
  onPopup: (popup: TeamPopup) => void;
  /** The number of papers may have changed, or a paper was added to the viewer's library. */
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const router = useRouter();
  const [linkCopied, setLinkCopied] = useState<string | null>(null);
  const [papers, setPapers] = useState<TeamPaper[] | null>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<FolderTab>(first);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // A paper whose shared notes are open over the list.
  const [reading, setReading] = useState<PaperInTeam | null>(null);

  const load = useCallback(
    () => client.teamPapers(folder.id).then(setPapers, (caught: Error) => setError(caught.message)),
    [folder.id],
  );
  // Again when papers are added from elsewhere on the page.
  useEffect(() => void load(), [load, folder.papers]);
  useOnReturn(() => void load());
  useEffect(() => {
    if (notesOf) client.teamPaper(notesOf).then(setReading, (caught: Error) => setError(caught.message));
  }, [notesOf]);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (papers ?? []).filter((paper) => {
      const text = `${paper.title} ${paper.authors.join(" ")} ${paper.venue ?? ""} ${paper.year ?? ""} ${paper.added_by_name} ${paper.notes_by.join(" ")} ${paper.why}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [papers, query]);

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const open = (paper: TeamPaper) =>
    run("Opening…", async () => {
      const { paper_id } = await client.openTeamPaper(paper.id);
      router.push(`/papers/${paper_id}?${new URLSearchParams({ back: `team-folder=${folder.id}` })}`);
    });
  const readNotes = (paper: TeamPaper) => run("Loading the notes…", async () => setReading(await client.teamPaper(paper.id)));
  const exportNotes = () =>
    run("Gathering the notes…", async () => {
      const places = [];
      for (const paper of papers ?? []) if (paper.notes) places.push(await client.teamPaper(paper.id));
      saveMarkdown(`${folder.name} team notes`, teamNotesMarkdown(folder.name, places));
    });
  const notes = (papers ?? []).reduce((sum, paper) => sum + paper.notes, 0);

  return (
    <section className="libraryMain" aria-labelledby="team-folder-heading">
      <header className="pageHeader">
        <h1 id="team-folder-heading">
          {folder.name} <span className="headingCount">{papers?.length ?? folder.papers}</span>
        </h1>
        {folder.can_manage && (
          <Menu
            label="Folder actions"
            buttonClassName="iconButton"
            button={<More />}
            items={[
              { label: "Folder settings", hint: "Its name, and who can change it", onSelect: () => onPopup({ kind: "folder", teamId: team.id, folderId: folder.id }) },
              "divider",
              { label: "Delete folder", hint: "Everyone keeps their own copies and notes", danger: true, onSelect: () => setDeleting(true) },
            ]}
          />
        )}
        <span className="headerSpacer" />
        <button
          className="button"
          title="Only people in the team can open it"
          onClick={() => void navigator.clipboard.writeText(`${window.location.origin}/?team-folder=${folder.id}`).then(() => setLinkCopied(folder.id), () => undefined)}
        >
          <LinkIcon /> {linkCopied === folder.id ? "Link copied" : "Copy link"}
        </button>
        <button className="button" disabled={!notes || !!busy} title={notes ? "All shared notes as one Markdown file" : "No notes are shared here yet"} onClick={() => void exportNotes()}>
          <Download /> Export team notes
        </button>
        <button className="button" onClick={() => onPopup({ kind: "team", teamId: team.id })}>
          <PeopleIcon /> People
        </button>
        {folder.can_edit && (
          <button className="button primary" onClick={() => onPopup({ kind: "pick", folderId: folder.id })}>
            <Plus /> Add papers
          </button>
        )}
      </header>
      {deleting && (
        <p className="duplicateNote" role="alertdialog" aria-label="Delete this folder?">
          <span>Delete this folder for everyone in {team.name}? The notes shared in it are no longer shown together. Everyone keeps their own copies and notes.</span>
          <button
            className="button small danger"
            autoFocus
            onClick={() =>
              void run("Deleting…", async () => {
                await client.deleteTeamFolder(folder.id);
                onDeleted();
              })
            }
          >
            Delete folder
          </button>
          <button className="button small" onClick={() => setDeleting(false)}>
            Cancel
          </button>
        </p>
      )}
      <div className="listToolbar">
        <span className="segmented" role="group" aria-label="View">
          {TABS.map(([value, label]) => (
            <button key={value} type="button" className={view === value ? "active" : ""} aria-pressed={view === value} onClick={() => setView(value)}>
              {label}
            </button>
          ))}
        </span>
        {view !== "lists" && (
          <label className="searchField">
            <Search />
            <span className="visuallyHidden">Search this folder</span>
            <input type="search" placeholder="Search titles, authors, people or why it matters" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
        )}
        {busy && (
          <span className="status" role="status">
            {busy}
          </span>
        )}
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
      </div>
      {view === "lists" ? (
        <TeamListsTables folder={folder} onOpen={onOpenReview} />
      ) : !papers ? (
        !error && (
          <p className="emptyState small" role="status">
            Loading the papers…
          </p>
        )
      ) : !papers.length ? (
        <div className="emptyState">
          <h2>No papers yet</h2>
          <p>
            {folder.can_edit
              ? "Choose Add papers to share some of yours with the team. Your notes on them stay private until you share those too."
              : "Papers appear here when someone who can change this folder adds them."}
          </p>
        </div>
      ) : !shown.length ? (
        <p className="emptyState small" role="status">
          Nothing in this folder matches “{query}”.
        </p>
      ) : view === "references" ? (
        <TeamReferences
          folder={folder}
          papers={papers}
          shown={shown}
          onCorrected={(corrected) => setPapers(papers.map((paper) => (paper.id === corrected.id ? corrected : paper)))}
        />
      ) : (
        <table className="paperTable teamTable">
          <thead>
            <tr>
              <th scope="col">Paper</th>
              <th scope="col" className="folderCol">
                Added by
              </th>
              <th scope="col" className="statusCol">
                Shared notes
              </th>
              <th scope="col" className="date">
                Added
              </th>
              <th scope="col" className="actionsCol">
                <span className="visuallyHidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((paper) => (
              <TeamPaperRow
                key={paper.id}
                paper={paper}
                canEdit={folder.can_edit}
                onOpen={() => void open(paper)}
                onNotes={() => void readNotes(paper)}
                onWhy={async (why) => {
                  const said = await client.sayWhy(paper.id, why);
                  setPapers((all) => all?.map((one) => (one.id === said.id ? said : one)) ?? null);
                }}
                onRemove={() =>
                  void run("Removing…", async () => {
                    await client.removeTeamPaper(paper.id);
                    await load();
                    onChanged();
                  })
                }
              />
            ))}
          </tbody>
        </table>
      )}
      {reading && (
        <Dialog
          title={reading.team_paper.title}
          className="teamNotesDialog"
          onClose={() => {
            setReading(null);
            void load();
          }}
        >
          <TeamNotes place={reading} onChange={setReading} />
        </Dialog>
      )}
    </section>
  );
}

function TeamPaperRow({
  paper,
  canEdit,
  onOpen,
  onNotes,
  onWhy,
  onRemove,
}: {
  paper: TeamPaper;
  canEdit: boolean;
  onOpen: () => void;
  onNotes: () => void;
  onWhy: (why: string) => Promise<unknown>;
  onRemove: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const record = paper.doi ? `https://doi.org/${paper.doi}` : paper.arxiv_id ? `https://arxiv.org/abs/${paper.arxiv_id}` : paper.published_url;
  return (
    <tr>
      <td className="titleCell">
        <button className="paperTitle" onClick={onOpen}>
          <MathText text={paper.title} />
        </button>
        <span className="authors">
          {authorLine(paper.authors, paper.year)}
          {paper.venue && <span className="venue">{paper.venue}</span>}
        </span>
        {explaining ? (
          <WhySavedForm
            label={`Why ${paper.title} matters to the team`}
            placeholder="For example, the method our second experiment builds on"
            initial={paper.why}
            autoFocus
            onSave={onWhy}
            onClose={() => setExplaining(false)}
          />
        ) : (
          paper.why && (
            <span className="savedNote" title={paper.why}>
              {paper.why}
            </span>
          )
        )}
        {!paper.has_pdf && !paper.paper_id && (
          <span className="authors">
            The PDF is not shared. Add your own copy to read it with the team.{" "}
            {record && (
              <a href={record} target="_blank" rel="noreferrer">
                Find it online
              </a>
            )}
          </span>
        )}
      </td>
      <td className="folderCol">{paper.added_by_name}</td>
      <td className="statusCol">
        {paper.notes ? (
          <button className="textButton" onClick={onNotes}>
            {paper.notes} {paper.notes === 1 ? "note" : "notes"} by {paper.notes_by.join(", ")}
          </button>
        ) : (
          <span className="muted">None</span>
        )}
      </td>
      <td className="date">{DATE.format(new Date(paper.created_at))}</td>
      <td className="actionsCol">
        {removing ? (
          <span className="confirm" role="group" aria-label="Remove this paper from the team folder?">
            <span>Remove for everyone, with the notes shared on it?</span>
            <button className="button small danger" autoFocus onClick={onRemove}>
              Remove
            </button>
            <button className="button small" onClick={() => setRemoving(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <Menu
            label={`Actions for ${paper.title}`}
            buttonClassName="iconButton small"
            button={<More />}
            align="end"
            items={[
              { label: "Open", hint: paper.paper_id ? undefined : "Adds a copy to your library", onSelect: onOpen },
              ...(canEdit ? ([{ label: paper.why ? "Change why it matters" : "Say why it matters", hint: "For the team, and whoever joins later", onSelect: () => setExplaining(true) }, "divider", { label: "Remove from team folder", hint: "Everyone keeps their own copy", danger: true, onSelect: () => setRemoving(true) }] as const) : []),
            ]}
          />
        )}
      </td>
    </tr>
  );
}
