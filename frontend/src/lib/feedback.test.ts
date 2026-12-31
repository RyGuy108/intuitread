import { expect, test, vi } from "vitest";

import { appName, asText, cleaned, errorLine, issueUrl, noteError, recentErrors, screenName, sendFeedback, titleOf, validEmail, type Feedback } from "./feedback";

const details = { app: "Desktop app 0.1.3", screen: "A paper", browser: "Firefox", window: "1280 × 800", theme: "dark", errors: ["TypeError: x is undefined (reader.js:12)"] };
const report: Feedback = { kind: "bug", message: "  The Cite button does nothing.\nI clicked it twice. ", email: " ada@example.org ", details };

const answering = (status: number, body: string) => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

test("a report counts as sent only when the receiver says it has it", async () => {
  expect(await sendFeedback(report, "https://inbox.test", answering(200, '{"received":true}'))).toBe(true);
  // A website that answers every address with a page, or with other JSON, is not the receiver.
  expect(await sendFeedback(report, "https://inbox.test", answering(200, "<html></html>"))).toBe(false);
  expect(await sendFeedback(report, "https://inbox.test", answering(200, '{"ok":true}'))).toBe(false);
  expect(await sendFeedback(report, "https://inbox.test", answering(429, '{"received":true}'))).toBe(false);
  expect(await sendFeedback(report, "https://inbox.test", vi.fn(async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch)).toBe(false);
});

test("nothing is sent from a copy that has sending turned off", async () => {
  const fetcher = answering(200, '{"received":true}');
  expect(await sendFeedback(report, "", fetcher)).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});

test("what is sent is trimmed, without cookies or the page's address", async () => {
  const fetcher = answering(200, '{"received":true}');
  await sendFeedback(report, "https://inbox.test", fetcher);
  const [, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
  expect(JSON.parse(init.body as string)).toEqual({ kind: "bug", message: "The Cite button does nothing.\nI clicked it twice.", email: "ada@example.org", details });
  expect(init.credentials).toBe("omit");
  expect(init.referrerPolicy).toBe("no-referrer");
});

test("an empty email and left-out details are not sent", () => {
  expect(cleaned({ kind: "idea", message: "More themes", email: "  " })).toEqual({ kind: "idea", message: "More themes" });
});

test("the email is optional, and checked when given", () => {
  expect(validEmail("")).toBe(true);
  expect(validEmail("ada@example.org")).toBe(true);
  expect(validEmail("ada@example")).toBe(false);
  expect(validEmail("not an address")).toBe(false);
});

test("the screen is named without the paper or notebook it shows", () => {
  expect(screenName("/")).toBe("Library");
  expect(screenName("/papers/2f1c-secret-id")).toBe("A paper");
  expect(screenName("/notebooks/77")).toBe("A notebook");
  expect(screenName("/notebooks")).toBe("Notebooks");
});

test("the desktop app says which release it is", () => {
  expect(appName("Mozilla/5.0 Chrome/140 Electron/38 IntuitRead/0.1.3")).toBe("Desktop app 0.1.3");
  expect(appName("Mozilla/5.0 Firefox/140")).toBe("Browser");
});

test("errors are kept short, without addresses, and only the last five", () => {
  expect(errorLine("Failed to load http://localhost:8000/api/v1/papers/abc", "http://localhost:3000/_next/chunk.js?v=1", 7)).toBe("Failed to load [address] (chunk.js:7)");
  expect(errorLine("x".repeat(500)).length).toBe(301);
  for (let n = 1; n <= 7; n += 1) noteError(`error ${n}`);
  noteError("error 7"); // the same again
  expect(recentErrors()).toEqual(["error 3", "error 4", "error 5", "error 6", "error 7"]);
});

test("the report as text has the message, the reply address and the details", () => {
  expect(asText(report)).toBe(
    [
      "Bug report for IntuitRead",
      "",
      "The Cite button does nothing.\nI clicked it twice.",
      "",
      "Reply to: ada@example.org",
      "",
      "App: Desktop app 0.1.3",
      "Screen: A paper",
      "Browser: Firefox",
      "Window: 1280 × 800",
      "Theme: dark",
      "Recent errors: TypeError: x is undefined (reader.js:12)",
    ].join("\n"),
  );
});

test("a GitHub issue is filled in, without the email, since anyone can read it", () => {
  const url = new URL(issueUrl(report));
  expect(url.origin + url.pathname).toBe("https://github.com/RyGuy108/intuitread/issues/new");
  expect(url.searchParams.get("title")).toBe("The Cite button does nothing.");
  expect(url.searchParams.get("labels")).toBe("bug");
  expect(url.searchParams.get("body")).toContain("I clicked it twice.");
  expect(url.searchParams.get("body")).toContain("- App: Desktop app 0.1.3");
  expect(url.href).not.toContain("ada");
  expect(new URL(issueUrl({ kind: "idea", message: "More themes" })).searchParams.has("labels")).toBe(false);
});

test("a very long report still fits in a GitHub address", () => {
  const url = issueUrl({ kind: "other", message: "é ".repeat(2500), details });
  expect(url.length).toBeLessThanOrEqual(7000);
  expect(new URL(url).searchParams.get("body")).toContain("- App: Desktop app 0.1.3");
});

test("a long first line is cut for the title", () => {
  expect(titleOf("a".repeat(100)).length).toBe(78);
  expect(titleOf("\n  Short one\nmore")).toBe("Short one");
});
