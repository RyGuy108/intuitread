"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { initials, noticeRead, setAccount, signedOut, useAccount } from "@/lib/account";
import { client } from "@/lib/api";

import { AccountDialog } from "./account-dialog";
import { Dialog } from "./dialog";
import { PersonIcon } from "./icons";
import { Menu } from "./menu";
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
        If Claude uses your library, it needs a key from then on. You can make one in Account settings, under your name in the sidebar.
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

/** Who is signed in, at the foot of the sidebar; or making an account, where there is none. */
export function AccountButton() {
  const account = useAccount();
  const [chosen, setOpen] = useState<"create" | "settings" | null>(null);
  if (!account || (!account.user && !account.available)) return null;
  // Back from Google with something to say.
  const open = chosen ?? (account.notice ? (account.user ? "settings" : "create") : null);
  const close = () => {
    setOpen(null);
    noticeRead();
  };

  return (
    <>
      {account.user ? (
        <Menu
          label={`Account of ${account.user.name}`}
          buttonClassName="navLink accountButton"
          button={
            <>
              <span className="avatar" aria-hidden>
                {initials(account.user.name)}
              </span>
              <span className="navLabel">{account.user.name}</span>
            </>
          }
          items={[
            { label: "Account settings", hint: account.user.email ?? undefined, onSelect: () => setOpen("settings") },
            "divider",
            { label: "Sign out", onSelect: () => void client.signOut().then(signedOut, () => undefined) },
          ]}
        />
      ) : (
        <button className="navLink" onClick={() => setOpen("create")}>
          <PersonIcon />
          Create an account
        </button>
      )}
      {/* On a narrow window the sidebar slides, and would carry a popup inside it along. */}
      {open === "create" &&
        createPortal(
          <Dialog title="Create an account" className="folderDialog" onClose={close}>
            <Notice />
            <CreateAccountForm onCancel={close} onDone={() => setOpen("settings")} />
          </Dialog>,
          document.body,
        )}
      {open === "settings" && account.user && createPortal(<AccountDialog account={account} user={account.user} onClose={close} />, document.body)}
    </>
  );
}
