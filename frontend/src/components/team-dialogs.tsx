"use client";

import { useState } from "react";

import { client, type Team, type TeamAccess, type TeamFolder, type TeamMember } from "@/lib/api";
import { useAccount } from "@/lib/account";
import { folderPath } from "@/lib/folder-path";
import { authorLine } from "@/lib/format";
import { folders as folderStore, libraryPapers } from "@/lib/notebook-store";

import { CreateAccountForm } from "./account-button";
import { Dialog } from "./dialog";
import { Search } from "./icons";
import { ConfirmButton } from "./inline-controls";
import { MathText } from "./math-text";
import { paperCount } from "./paper-selection";
import { FormFoot, useSubmit } from "./sign-in";
import { TeamKeysSection } from "./team-keys";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** What can be open over the library about teams. */
export type TeamPopup =
  | { kind: "new" }
  | { kind: "team"; teamId: string }
  | { kind: "folder"; teamId: string; folderId?: string }
  /** To choose papers of one's own for a team folder. */
  | { kind: "pick"; folderId: string }
  /** Papers of one's own to put in a team folder. */
  | { kind: "share"; paperIds: string[]; name?: string; folderId?: string; teamId?: string }
  /** A literature review of one's own, to put in a team folder. */
  | { kind: "shareReview"; id: string; teamId?: string };

export function TeamPopups({
  popup,
  teams,
  onPopup,
  onChanged,
  onMade,
  onOpenFolder,
}: {
  popup: TeamPopup;
  teams: Team[];
  onPopup: (popup: TeamPopup | null) => void;
  /** Resolves once the list of teams is new again. */
  onChanged: () => Promise<void>;
  /** A new team, to show the workspace for it. */
  onMade: (team: Team) => void;
  /** `lists`: at its reviews. */
  onOpenFolder: (id: string, lists?: boolean) => void;
}) {
  const account = useAccount();
  const close = () => onPopup(null);
  const changed = async (next: TeamPopup | null) => {
    await onChanged();
    onPopup(next);
  };

  if (!account?.user) {
    return (
      <Dialog title="Create an account first" className="folderDialog" onClose={close}>
        <p className="folderAbout">In a team, each person signs in with an account of their own, so that their notes stay theirs.</p>
        <CreateAccountForm onCancel={close} onDone={() => onPopup({ kind: "new" })} />
      </Dialog>
    );
  }
  const sharing = popup.kind === "share" || popup.kind === "shareReview";
  if (popup.kind === "new" || (sharing && !teams.length)) {
    return (
      <NewTeamDialog
        onClose={close}
        onMade={async (team) => {
          await changed(sharing ? popup : { kind: "team", teamId: team.id });
          if (!sharing) onMade(team);
        }}
      />
    );
  }
  if (popup.kind === "share" || popup.kind === "shareReview") {
    return (
      <ShareDialog
        what={popup}
        teams={teams}
        onClose={close}
        onShared={async (folderId) => {
          await changed(null);
          onOpenFolder(folderId, popup.kind === "shareReview");
        }}
      />
    );
  }
  if (popup.kind === "pick") {
    const folder = teams.flatMap((each) => each.folders).find(({ id }) => id === popup.folderId);
    return folder ? <PickDialog folder={folder} onClose={close} onPicked={(paperIds) => onPopup({ kind: "share", paperIds, folderId: folder.id })} /> : null;
  }
  const team = teams.find((each) => each.id === popup.teamId);
  if (!team) return null;
  if (popup.kind === "team") return <TeamDialog team={team} onClose={close} onChanged={onChanged} onGone={() => changed(null)} />;
  return (
    <TeamFolderDialog
      team={team}
      folder={team.folders.find((f) => f.id === popup.folderId)}
      onClose={close}
      onSaved={async (id) => {
        await changed(null);
        if (!popup.folderId) onOpenFolder(id);
      }}
    />
  );
}

function NewTeamDialog({ onClose, onMade }: { onClose: () => void; onMade: (team: Team) => Promise<void> }) {
  const [name, setName] = useState("");
  const { saving, error, submit } = useSubmit(async () => onMade(await client.createTeam(name)));
  return (
    <Dialog title="New team workspace" className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        A team workspace has folders of papers that everyone in the team sees. Each person also has papers, notebooks and searches of their
        own in it, and nobody sees your notes, highlights or chats until you share one.
      </p>
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Name
          <input autoFocus required value={name} maxLength={120} placeholder="For example, Reading group" onChange={(event) => setName(event.target.value)} />
        </label>
        <FormFoot error={error}>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={saving || !name.trim()}>
            Create team workspace
          </button>
        </FormFoot>
      </form>
    </Dialog>
  );
}

/** Who is in the team, inviting more, and leaving or deleting it. */
function TeamDialog({
  team,
  onClose,
  onChanged,
  onGone,
}: {
  team: Team;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onGone: () => Promise<void>;
}) {
  const account = useAccount();
  const [error, setError] = useState<string | null>(null);
  const owns = team.role === "owner";
  const me = account?.user?.id;
  const attempt = async (action: () => Promise<unknown>, then = onChanged) => {
    setError(null);
    try {
      await action();
      await then();
    } catch (caught) {
      setError((caught as Error).message);
    }
  };

  return (
    <Dialog title={team.name} className="accountDialog teamDialog" onClose={onClose}>
      {owns && <InviteForm team={team} onInvited={onChanged} />}
      <section aria-labelledby="team-people">
        <h3 id="team-people">People</h3>
        <ul className="keyList">
          {team.members.map((member) => (
            <MemberRow
              key={member.user_id}
              member={member}
              me={member.user_id === me}
              owns={owns}
              onRole={(role) => void attempt(() => client.setTeamRole(team.id, member.user_id, role))}
              onAI={(usesAI) => void attempt(() => client.setUsesAI(team.id, member.user_id, usesAI))}
              onRemove={() => void attempt(() => client.removeFromTeam(team.id, member.user_id))}
            />
          ))}
          {team.invites.map((invite) => (
            <li key={invite.id}>
              <span>
                {invite.email}
                <small>Invited. The link works until {DATE.format(new Date(invite.expires_at))}.</small>
              </span>
              <button
                type="button"
                className="button small"
                aria-label={`Withdraw the invitation for ${invite.email}`}
                onClick={() => void attempt(() => client.withdrawInvite(team.id, invite.id))}
              >
                Withdraw
              </button>
            </li>
          ))}
        </ul>
        {owns && team.members.some((member) => member.uses_ai !== null) && (
          <p className="folderAbout">
            The Team plan is paid for each person who uses AI. Everyone else is free: they read, take notes and share here, and any AI they use
            is on their own plan. Switching someone off counts from next month.
          </p>
        )}
        {owns && <p className="folderAbout">Owners see how many new papers the AI worked on for each person, and none of their private notes.</p>}
      </section>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {owns && <TeamKeysSection teamId={team.id} />}
      <section aria-labelledby="team-my-notes">
        <h3 id="team-my-notes">Notes you share</h3>
        <label className="checkLine leavesNotes">
          <input
            type="checkbox"
            checked={team.leaves_notes}
            onChange={(event) => void attempt(() => client.chooseLeavesNotes(team.id, event.target.checked))}
          />
          <span>
            Leave a copy with the team if I leave
            <small>
              People who join later can still read what you shared, with your name. Notes you didn’t share stay private. After you leave,
              only an owner can take the copy down. If you delete your account, the copy stays without your name.
            </small>
          </span>
        </label>
      </section>
      {owns && <RenameTeam team={team} onRenamed={onChanged} />}
      <details>
        <summary>{owns ? "Leave or delete this team" : "Leave this team"}</summary>
        <p className="folderAbout">
          {team.leaves_notes
            ? "If you leave, the team keeps a copy of the notes you shared, as you chose above."
            : "If you leave, the notes you shared are no longer shown to the team."}{" "}
          The papers you added stay in its folders. You keep this workspace as one of your own, with your copies and notes.
          {owns && " Deleting the team removes its folders and what was shared there. Everyone keeps their own copies and notes."}
        </p>
        <div className="detailsActions">
          <ConfirmButton
            label="Leave team"
            question="Leave this team?"
            confirmLabel="Leave"
            onConfirm={() => void attempt(() => client.removeFromTeam(team.id, me ?? ""), onGone)}
          />
          {owns && (
            <ConfirmButton
              label="Delete team"
              question="Delete it for everyone?"
              confirmLabel="Delete"
              onConfirm={() => void attempt(() => client.deleteTeam(team.id), onGone)}
            />
          )}
        </div>
      </details>
    </Dialog>
  );
}

function MemberRow({
  member,
  me,
  owns,
  onRole,
  onAI,
  onRemove,
}: {
  member: TeamMember;
  me: boolean;
  owns: boolean;
  onRole: (role: TeamMember["role"]) => void;
  onAI: (usesAI: boolean) => void;
  onRemove: () => void;
}) {
  const [removing, setRemoving] = useState(false);
  const used = member.papers_this_month;
  return (
    <li>
      <span>
        <strong>
          {member.name}
          {me && " (you)"}
        </strong>
        <small>
          {member.email}
          {used !== null && `, ${used === 0 ? "no new papers" : `${used} new ${used === 1 ? "paper" : "papers"}`} this month`}
        </small>
      </span>
      {removing ? (
        <span className="confirm" role="group" aria-label={`Remove ${member.name}?`}>
          <span>The notes they shared go too, unless they chose to leave a copy.</span>
          <button type="button" className="button small danger" autoFocus onClick={onRemove}>
            Remove
          </button>
          <button type="button" className="button small" onClick={() => setRemoving(false)}>
            Cancel
          </button>
        </span>
      ) : owns ? (
        <span className="memberActions">
          {member.uses_ai !== null && (
            <label className="usesAI">
              <input type="checkbox" checked={member.uses_ai} aria-label={`${member.name} uses AI on the team’s plan`} onChange={(event) => onAI(event.target.checked)} />
              Uses AI
            </label>
          )}
          <select aria-label={`Role of ${member.name}`} value={member.role} onChange={(event) => onRole(event.target.value as TeamMember["role"])}>
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </select>
          {!me && (
            <button type="button" className="button small" onClick={() => setRemoving(true)} aria-label={`Remove ${member.name}`}>
              Remove
            </button>
          )}
        </span>
      ) : (
        <span className="muted">{member.role === "owner" ? "Owner" : "Member"}</span>
      )}
    </li>
  );
}

function InviteForm({ team, onInvited }: { team: Team; onInvited: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<{ email: string; link: string; emailed: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const { saving, error, submit } = useSubmit(async () => {
    const invited = await client.inviteToTeam(team.id, email);
    setSent({ email: email.trim(), ...invited });
    setCopied(false);
    setEmail("");
    await onInvited();
  });
  const onThisComputer = sent && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(sent.link).hostname);
  return (
    <section aria-labelledby="team-invite">
      <h3 id="team-invite">Invite someone</h3>
      <form className="keyForm" onSubmit={submit}>
        <label>
          <span className="visuallyHidden">Their email</span>
          <input required type="email" value={email} maxLength={254} placeholder="Their email" onChange={(event) => setEmail(event.target.value)} />
        </label>
        <button className="button" disabled={saving}>
          Invite
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {sent && (
        <div className="newKey" role="status">
          <p>
            {sent.emailed ? `An email with this link is on its way to ${sent.email}.` : `Send this link to ${sent.email}.`} It works once, and
            only for that address.
          </p>
          <code className="keyText">{sent.link}</code>
          <button type="button" className="button small" onClick={() => void navigator.clipboard.writeText(sent.link).then(() => setCopied(true), () => undefined)}>
            {copied ? "Copied" : "Copy link"}
          </button>
          {onThisComputer && (
            <p className="inviteReach">
              This copy of IntuitRead runs on your computer only, so the link opens nowhere else. Teammates can join from their own
              computers once it runs on a server.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function RenameTeam({ team, onRenamed }: { team: Team; onRenamed: () => Promise<void> }) {
  const [name, setName] = useState(team.name);
  const { saving, error, submit } = useSubmit(async () => {
    await client.renameTeam(team.id, name);
    await onRenamed();
  });
  return (
    <details>
      <summary>Rename this team</summary>
      <form className="keyForm" onSubmit={submit}>
        <label>
          <span className="visuallyHidden">Name</span>
          <input required value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <button className="button" disabled={saving || !name.trim() || name.trim() === team.name}>
          Rename
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}

const ACCESS: Record<TeamAccess, string> = { edit: "Add and remove papers", view: "Only read" };

/** Making a team folder, or changing its name and who may change what is in it. */
function TeamFolderDialog({
  team,
  folder,
  onClose,
  onSaved,
}: {
  team: Team;
  folder?: TeamFolder;
  onClose: () => void;
  onSaved: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState(folder?.name ?? "");
  const [access, setAccess] = useState<TeamAccess>(folder?.access ?? "edit");
  const [people, setPeople] = useState<Record<string, TeamAccess | null>>(folder?.people ?? {});
  const { saving, error, submit } = useSubmit(async () => {
    const saved = folder
      ? await client.updateTeamFolder(folder.id, { name, access, people })
      : await client.createTeamFolder(team.id, name, access);
    await onSaved(saved.id);
  });
  // Owners can change every folder.
  const members = team.members.filter((member) => member.role !== "owner");
  return (
    <Dialog title={folder ? "Folder settings" : `New folder in ${team.name}`} className="folderDialog" onClose={onClose}>
      {!folder && <p className="folderAbout">Everyone in the team sees the papers in it, and the notes that people choose to share on them.</p>}
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Name
          <input autoFocus required value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="wide">
          Members can
          <select value={access} onChange={(event) => setAccess(event.target.value as TeamAccess)}>
            <option value="edit">{ACCESS.edit}</option>
            <option value="view">{ACCESS.view}</option>
          </select>
          <small>Everyone can share their own notes and reply, either way.</small>
        </label>
        {folder &&
          members.map((member) => (
            <label key={member.user_id} className="wide">
              {member.name}
              <select
                value={people[member.user_id] ?? ""}
                onChange={(event) => setPeople({ ...people, [member.user_id]: (event.target.value || null) as TeamAccess | null })}
              >
                <option value="">Same as the others</option>
                <option value="edit">{ACCESS.edit}</option>
                <option value="view">{ACCESS.view}</option>
              </select>
            </label>
          ))}
        <FormFoot error={error}>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={saving || !name.trim()}>
            {folder ? "Save" : "Create folder"}
          </button>
        </FormFoot>
      </form>
    </Dialog>
  );
}

/** The papers of one's own library, from every workspace, to share some of them in a team folder. */
function PickDialog({ folder, onClose, onPicked }: { folder: TeamFolder; onClose: () => void; onPicked: (paperIds: string[]) => void }) {
  const papers = libraryPapers.use() ?? [];
  const folders = folderStore.use() ?? [];
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = papers.filter((paper) => words.every((word) => `${paper.title} ${paper.authors.join(" ")} ${paper.year ?? ""}`.toLowerCase().includes(word)));
  return (
    <Dialog title={`Share papers in ${folder.name}`} className="folderDialog pickDialog" onClose={onClose}>
      <label className="searchField">
        <Search />
        <span className="visuallyHidden">Search your papers</span>
        <input type="search" autoFocus placeholder="Search your papers" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <ul className="pickPapers" aria-label="Your papers">
        {shown.map((paper) => (
          <li key={paper.id}>
            <label>
              <input
                type="checkbox"
                checked={picked.includes(paper.id)}
                onChange={(event) => setPicked(event.target.checked ? [...picked, paper.id] : picked.filter((id) => id !== paper.id))}
              />
              <span>
                <MathText text={paper.title} />
                <small>{[authorLine(paper.authors, paper.year), folderPath(folders, paper.folder_id)[0]?.name ?? "Unfiled"].filter(Boolean).join(" · ")}</small>
              </span>
            </label>
          </li>
        ))}
        {!shown.length && <li className="hint">{papers.length ? "None of your papers match." : "You have no papers yet. Add one to a workspace first."}</li>}
      </ul>
      <div className="detailsActions">
        <button type="button" className="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={!picked.length} onClick={() => onPicked(picked)}>
          {picked.length ? `Share ${paperCount(picked.length)}…` : "Share"}
        </button>
      </div>
    </Dialog>
  );
}

const NEW_IN = "new:";

/** Putting papers of one's own in a team folder. */
const ABOUT = {
  share: "Your notes, highlights, chats and reading progress stay private. You choose later, paper by paper, which notes the team sees.",
  review:
    "The team gets a copy: the search, every paper with its rating, and your keep and skip calls with your name. You then screen that copy together. Your own review stays as it is, and its chat stays private.",
};

function ShareDialog({
  what,
  teams: all,
  onClose,
  onShared,
}: {
  what: Extract<TeamPopup, { kind: "share" | "shareReview" }>;
  teams: Team[];
  onClose: () => void;
  onShared: (folderId: string) => Promise<void>;
}) {
  const { name: suggested = "", folderId = undefined } = what.kind === "share" ? what : {};
  // The team whose workspace is open comes first.
  const teams = [...all].sort((a, b) => Number(b.id === what.teamId) - Number(a.id === what.teamId));
  const open = teams.flatMap((team) => team.folders.filter((folder) => folder.can_edit));
  const first = open.find((folder) => !what.teamId || folder.team_id === what.teamId);
  // A whole folder of one's own starts a team folder of the same name.
  const [place, setPlace] = useState(folderId ?? (suggested || !first ? `${NEW_IN}${teams[0].id}` : first.id));
  const [name, setName] = useState(suggested);
  const [withPdf, setWithPdf] = useState(false);
  const [why, setWhy] = useState("");
  const single = what.kind === "share" && what.paperIds.length === 1;
  const makes = place.startsWith(NEW_IN);
  const { saving, error, submit } = useSubmit(async () => {
    let target = place;
    if (makes) {
      target = (await client.createTeamFolder(place.slice(NEW_IN.length), name, "edit")).id;
      // Trying again after an error must not make the folder twice.
      setPlace(target);
    }
    if (what.kind === "share") await client.addTeamPapers(target, what.paperIds, withPdf, single ? why : "");
    else await client.shareReview(target, what.id);
    await onShared(target);
  });
  return (
    <Dialog
      title={`Share ${what.kind === "share" ? paperCount(what.paperIds.length) : "this review"} with a team`}
      className="folderDialog"
      onClose={onClose}
    >
      <p className="folderAbout">{what.kind === "share" ? ABOUT.share : ABOUT.review}</p>
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Folder
          <select value={place} onChange={(event) => setPlace(event.target.value)}>
            {teams.map((team) => (
              <optgroup key={team.id} label={team.name}>
                {team.folders
                  .filter((folder) => folder.can_edit)
                  .map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                <option value={`${NEW_IN}${team.id}`}>New folder in {team.name}</option>
              </optgroup>
            ))}
          </select>
        </label>
        {makes && (
          <label className="wide">
            Name of the new folder
            <input required value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        {single && (
          <label className="wide">
            Why it matters to the team (optional)
            <input value={why} maxLength={500} placeholder="For example, the method our second experiment builds on" onChange={(event) => setWhy(event.target.value)} />
          </label>
        )}
        {what.kind === "share" && <label className="wide checkLine">
          <input type="checkbox" checked={withPdf} onChange={(event) => setWithPdf(event.target.checked)} />
          <span>
            Share the PDFs too. I may pass them on to this team.
            <small>
              Many publishers don’t allow this. Without it, teammates see each paper’s details and shared notes, and read it with a PDF of
              their own. Papers on arXiv need no tick: teammates’ copies are downloaded from there.
            </small>
          </span>
        </label>}
        <FormFoot error={error}>
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={saving || (makes && !name.trim())}>
            Share
          </button>
        </FormFoot>
      </form>
    </Dialog>
  );
}
