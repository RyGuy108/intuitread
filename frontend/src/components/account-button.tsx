"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { initials, noticeRead, setAccount, signedOut, useAccount } from "@/lib/account";
import { client } from "@/lib/api";

import { Dialog } from "./dialog";
import { FeedbackIcon, HelpIcon, PersonIcon, SettingsIcon } from "./icons";
import { Menu, type MenuEntry } from "./menu";
import { Notice, SignUpForm } from "./sign-in";

/** Making the first account of this copy of IntuitRead, which takes over the library in it. */
export function CreateAccountForm({ onCancel, onDone }: { onCancel: () => void; onDone: () => void }) {
  return (
    <>
      <p className="folderAbout">
        Your papers, notes and folders stay as they are and become your account’s. From then on this copy of IntuitRead asks people to
        sign in, and each person who makes an account gets a library of their own.
      </p>
      <p className="folderAbout">
        If Claude uses your library, it needs a key from then on. You can make one in Settings, under Account.
      </p>
      <SignUpForm
        onCancel={onCancel}
        onDone={(made) => {
          setAccount(made);
          onDone();
        }}
      />
    </>
  );
}

/** Who is signed in, at the end of the top row, with what is about the app and not about the papers. */
export function AccountButton({ onSettings, onTour, onFeedback }: { onSettings: () => void; onTour: () => void; onFeedback: () => void }) {
  const account = useAccount();
  const [creating, setCreating] = useState(false);
  if (!account) return null;
  const { user } = account;
  const help: MenuEntry[] = [
    { label: "Show the tour", icon: <HelpIcon />, onSelect: onTour },
    { label: "Send feedback", icon: <FeedbackIcon />, onSelect: onFeedback },
  ];
  const close = () => {
    setCreating(false);
    noticeRead();
  };

  return (
    <>
      <Menu
        label={user ? `Account of ${user.name}` : "Account and help"}
        title={user?.name ?? "Account and help"}
        buttonClassName={`avatarButton ${user ? "" : "nobody"}`}
        align="end"
        button={user ? <span aria-hidden>{initials(user.name)}</span> : <PersonIcon />}
        items={
          user
            ? [
                { label: "Account settings", hint: user.email ?? user.name, icon: <SettingsIcon />, onSelect: onSettings },
                "divider",
                ...help,
                "divider",
                { label: "Sign out", onSelect: () => void client.signOut().then(signedOut, () => undefined) },
              ]
            : [...(account.available ? [{ label: "Create an account", icon: <PersonIcon />, onSelect: () => setCreating(true) }, "divider" as const] : []), ...help]
        }
      />
      {/* On a narrow window the sidebar slides, and would carry a popup inside it along. */}
      {/* Or back from Google with something to say. */}
      {(creating || (account.notice && !user)) &&
        createPortal(
          <Dialog title="Create an account" className="folderDialog" onClose={close}>
            <Notice />
            <CreateAccountForm
              onCancel={close}
              onDone={() => {
                close();
                onSettings();
              }}
            />
          </Dialog>,
          document.body,
        )}
    </>
  );
}
