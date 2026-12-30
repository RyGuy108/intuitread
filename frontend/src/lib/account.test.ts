import { afterEach, describe, expect, it, vi } from "vitest";

import { initials, mustSignIn, setAccount, signedOut } from "./account";

const none = { on: false, user: null, available: true, takes_over: true, can_turn_off: false, owner: true, invited_only: false, sends_mail: false, google: false };

const signedIn = (id: string) => ({ ...none, on: true, user: { id, name: "Ada", email: "a@b.c", has_password: true, google: null } });

afterEach(() => vi.unstubAllGlobals());

describe("accounts", () => {
  it("gives someone else a fresh page, but not the same person signing in again", () => {
    const replace = vi.fn();
    vi.stubGlobal("window", { location: { replace }, localStorage: { setItem: vi.fn(), removeItem: vi.fn() } });
    setAccount(signedIn("1"));
    signedOut();
    setAccount(signedIn("1"));
    expect(replace).not.toHaveBeenCalled();
    signedOut();
    setAccount(signedIn("2"));
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("asks to sign in only where accounts are on", () => {
    expect(mustSignIn(none)).toBe(false);
    expect(mustSignIn({ ...none, on: true })).toBe(true);
    expect(mustSignIn({ ...none, on: true, user: { id: "1", name: "Ada", email: "a@b.c", has_password: true, google: null } })).toBe(false);
  });

  it("shortens names", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("  ada ")).toBe("A");
    expect(initials("Juan Carlos de la Cruz")).toBe("JC");
    expect(initials("")).toBe("?");
  });
});
