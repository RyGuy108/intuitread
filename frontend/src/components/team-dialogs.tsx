"use client";

import { useState } from "react";

import { client, type Team, type TeamAccess, type TeamFolder, type TeamMember } from "@/lib/api";
import { useAccount } from "@/lib/account";

import { CreateAccountForm } from "./account-button";
import { Dialog } from "./dialog";
import { ConfirmButton } from "./inline-controls";
import { paperCount } from "./paper-selection";
import { FormFoot, useSubmit } from "./sign-in";
import { TeamKeysSection } from "./team-keys";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** What can be open over the library about teams. */
export type TeamPopup =
  | { kind: "new" }
  | { kind: "team"; teamId: string }
  | { kind: "folder"; teamId: string; folderId?: string }
  /** Papers of one's own to put in a team folder. */
  | { kind: "share"; paperIds: string[]; name?: string; folderId?: string }
  /** A literature review or reading map of one's own, to put in a team folder. */
  | { kind: "shareList"; list: "review" | "map"; id: string };

export function TeamPopups({
  popup,
  teams,
  onPopup,
  onChanged,
  onOpenFolder,
}: {
  popup: TeamPopup;
  teams: Team[];
  onPopup: (popup: TeamPopup | null) => void;
  /** Resolves once the list of teams is new again. */
  onChanged: () => Promise<void>;
  /** `lists`: at its reviews and maps. */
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
  const sharing = popup.kind === "share" || popup.kind === "shareList";
  if (popup.kind === "new" || (sharing && !teams.length)) {
    return <NewTeamDialog onClose={close} onMade={(team) => changed(sharing ? popup : { kind: "team", teamId: team.id })} />;
  }
  if (popup.kind === "share" || popup.kind === "shareList") {
    return (
      <ShareDialog
        what={popup}
        teams={teams}
        onClose={close}
        onShared={async (folderId) => {
          await changed(null);
          onOpenFolder(folderId, popup.kind === "shareList");
        }}
      />
    );
  }
  const team = teams.find((t) => t.id === popup.teamId);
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
    <Dialog title="New team" className="folderDialog" onClose={onClose}>
      <p className="folderAbout">
        A team shares folders of papers. Everyone keeps a library of their own, and nobody sees your notes, highlights or chats until
        you share one.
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
            Create team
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
          The papers you added stay in its folders, and you keep your
          own copies and notes.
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

const NEW_IN = "new:";

/** Putting papers of one's own in a team folder. */
const ABOUT = {
  share: "Your notes, highlights, chats and reading progress stay private. You choose later, paper by paper, which notes the team sees.",
  review:
    "The team gets a copy: the search, every paper with its rating, and your keep and skip calls with your name. You then screen that copy together. Your own review stays as it is, and its chat stays private.",
  map: "The map goes into the folder with its papers. Each person follows it in their own copies, so your notes and progress stay private.",
};

function ShareDialog({
  what,
  teams,
  onClose,
  onShared,
}: {
  what: Extract<TeamPopup, { kind: "share" | "shareList" }>;
  teams: Team[];
  onClose: () => void;
  onShared: (folderId: string) => Promise<void>;
}) {
  const { name: suggested = "", folderId = undefined } = what.kind === "share" ? what : {};
  const list = what.kind === "shareList" ? what.list : null;
  const open = teams.flatMap((team) => team.folders.filter((folder) => folder.can_edit));
  // A whole folder of one's own starts a team folder of the same name.
  const [place, setPlace] = useState(folderId ?? (suggested || !open.length ? `${NEW_IN}${teams[0].id}` : open[0].id));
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
    else if (what.list === "review") await client.shareReview(target, what.id);
    else await client.shareMap(target, what.id, withPdf);
    await onShared(target);
  });
  return (
    <Dialog
      title={`Share ${what.kind === "share" ? paperCount(what.paperIds.length) : list === "review" ? "this review" : "this reading map"} with a team`}
      className="folderDialog"
      onClose={onClose}
    >
      <p className="folderAbout">{ABOUT[list ?? "share"]}</p>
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
        {list !== "review" && <label className="wide checkLine">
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
