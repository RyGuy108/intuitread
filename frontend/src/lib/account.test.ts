import { describe, expect, it } from "vitest";

import { initials, mustSignIn } from "./account";

const none = { on: false, user: null, available: true, takes_over: true, can_turn_off: false, owner: true, invited_only: false, sends_mail: false, google: false };

describe("accounts", () => {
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
