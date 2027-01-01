"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { loadAccount, mustSignIn, useAccount, wasOpen } from "@/lib/account";

import { SignInPage } from "./sign-in";
import { Workspace } from "./workspace";

const never = () => () => {};

/** The app, or the sign-in page where that is needed first. */
export function AccountGate({ children }: { children: React.ReactNode }) {
  const account = useAccount();
  const open = useSyncExternalStore(never, wasOpen, () => false);
  const path = usePathname();
  const [unreachable, setUnreachable] = useState(false);

  // Someone with a link to one notebook is a visitor, also where they have an account.
  const visiting = path === "/shared";
  useEffect(() => {
    if (!visiting) loadAccount().catch(() => setUnreachable(true));
  }, [visiting]);

  if (visiting || path === "/reset" || path === "/join") return children;
  if (account && mustSignIn(account)) return <SignInPage />;
  // The pages say themselves that the server can't be reached.
  return account || open || unreachable ? <Workspace user={account ? (account.user?.id ?? null) : undefined}>{children}</Workspace> : null;
}
