"use client";

import { useMemo, useState } from "react";

import type { Account, Connection } from "@/lib/api";
import { useCredits } from "@/lib/credits";
import { laterComponent } from "@/lib/later";
import { countTags, offeredTags, sameTag, tidyTag } from "@/lib/notebook-notes";
import { changeNoteTags, noteTags, readerNotes } from "@/lib/notebook-store";

import { CreateAccountForm } from "./account-button";
import { Dialog } from "./dialog";
import { ChipIcon, Close, CoinIcon, PaletteIcon, PeopleIcon, PersonIcon, Plus, SyncIcon, TagIcon } from "./icons";
import { Notice } from "./sign-in";
import { ThemePicker } from "./theme-picker";

const AccountSettings = laterComponent(() => import("./account-dialog").then((code) => code.AccountSettings));
const CreditDetails = laterComponent(() => import("./credits-dialog").then((code) => code.CreditDetails));
const GiveCredits = laterComponent(() => import("./give-credits").then((code) => code.GiveCredits));
const ModelForm = laterComponent(() => import("./model-settings").then((code) => code.ModelForm));
const ConnectionSettings = laterComponent(() => import("./connections-dialog").then((code) => code.ConnectionSettings));

const SUGGESTED = ["Critiques", "Observations", "Questions", "Methods", "To cite"];
/** What the server keeps. */
const MOST_TAGS = 50;

const PAGES = {
  account: { name: "Account", icon: <PersonIcon /> },
  credits: { name: "Credits", icon: <CoinIcon /> },
  appearance: { name: "Appearance", icon: <PaletteIcon /> },
  tags: { name: "Note tags", icon: <TagIcon /> },
  model: { name: "AI model", icon: <ChipIcon /> },
  connections: { name: "Obsidian and Notion", icon: <SyncIcon /> },
  give: { name: "Give credits", icon: <PeopleIcon /> },
};
export type SettingsPage = keyof typeof PAGES;
/** With a line between them in the list. */
const GROUPS: SettingsPage[][] = [["account", "credits"], ["appearance", "tags"], ["model", "connections"], ["give"]];

/** What someone sets up once: the pages by name at the left, and the open one beside them. */
export function SettingsDialog({
  account,
  connections,
  onConnections,
  page,
  onPage,
  onClose,
}: {
  account: Account | null;
  connections: Connection[];
  onConnections: (connections: Connection[]) => void;
  /** Null for the first one. */
  page: SettingsPage | null;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
}) {
  const usage = useCredits();
  const has: Record<SettingsPage, boolean> = {
    account: !!(account?.user || account?.available),
    credits: !!usage,
    appearance: true,
    tags: true,
    // Someone else's copy of IntuitRead has its model chosen by its owner.
    model: account?.owner !== false,
    connections: connections.some((each) => each.available),
    give: !!account?.admin,
  };
  const groups = GROUPS.map((group) => group.filter((each) => has[each])).filter((group) => group.length);
  const open = page && has[page] ? page : groups[0][0];
  return (
    <Dialog title="Settings" className="settingsDialog" onClose={onClose}>
      <div className="settingsBody">
        <nav className="settingsNav" aria-label="Settings">
          {groups.map((group) => (
            <ul key={group[0]}>
              {group.map((each) => (
                <li key={each}>
                  <button type="button" aria-current={each === open ? "page" : undefined} onClick={() => onPage(each)}>
                    {PAGES[each].icon}
                    <span>{PAGES[each].name}</span>
                    {each === "connections" && connections.some(({ problem }) => problem) && <span className="navProblem" role="img" aria-label="Needs attention" title="Needs attention" />}
                  </button>
                </li>
              ))}
            </ul>
          ))}
        </nav>
        {/* A new one for each page, so that it opens at its top. */}
        <section key={open} className="settingsPage" aria-labelledby="settings-page">
          <h3 id="settings-page">{PAGES[open].name}</h3>
          {open === "account" && account && <AccountPage account={account} />}
          {open === "credits" && (
            <div className="creditsDialog">
              <CreditDetails onLeave={onClose} />
            </div>
          )}
          {open === "appearance" && <ThemePicker />}
          {open === "tags" && <NoteTagSettings />}
          {open === "model" && <ModelPage />}
          {open === "give" && <GiveCredits />}
          {open === "connections" && (
            <div className="connectDialog">
              <ConnectionSettings connections={connections} onChanged={onConnections} />
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}

function AccountPage({ account }: { account: Account }) {
  const [creating, setCreating] = useState(false);
  if (account.user)
    return (
      <div className="accountDialog">
        <AccountSettings account={account} user={account.user} />
      </div>
    );
  return creating ? (
    <>
      <Notice />
      <CreateAccountForm onCancel={() => setCreating(false)} onDone={() => setCreating(false)} />
    </>
  ) : (
    <>
      <p className="folderAbout">You use IntuitRead on this computer without an account. With one, other people can have a library of their own here, and you can share papers with a team.</p>
      <button type="button" className="button" onClick={() => setCreating(true)}>
        Create an account
      </button>
    </>
  );
}

function ModelPage() {
  const [saved, setSaved] = useState(false);
  return (
    <div className="modelDialog" onChange={() => setSaved(false)}>
      <ModelForm onSaved={() => setSaved(true)} />
      {saved && (
        <p className="status" role="status">
          Saved.
        </p>
      )}
    </div>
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
    <div className="settingsTags">
      <p className="hint">Offered whenever you tag a highlight or margin note, in every workspace.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add(text.split(/[,;\n]/));
        }}
      >
        <input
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
    </div>
  );
}
