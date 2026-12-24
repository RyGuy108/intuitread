"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { loadAccount, mustSignIn, useAccount, wasOpen } from "@/lib/account";

import { SignInPage } from "./sign-in";

const never = () => () => {};

/** The app, or the sign-in page where that is needed first. */
export function AccountGate({ children }: { children: React.ReactNode }) {
  const account = useAccount();
  const open = useSyncExternalStore(never, wasOpen, () => false);
  const path = usePathname();
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    loadAccount().catch(() => setUnreachable(true));
  }, []);

  if (path === "/reset" || path === "/join") return children;
  if (account) return mustSignIn(account) ? <SignInPage /> : children;
  // The pages say themselves that the server can't be reached.
  return open || unreachable ? children : null;
}
