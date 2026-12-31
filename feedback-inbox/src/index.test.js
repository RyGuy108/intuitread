import assert from "node:assert/strict";
import { test } from "node:test";

import { handle, issueOf, parse } from "./index.js";

const env = { GITHUB_TOKEN: "token", GITHUB_REPO: "team/inbox" };
const post = (body, headers = {}) =>
  new Request("https://intuitread.com/api/feedback", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const github = (status = 201) => {
  const calls = [];
  const fetcher = async (url, init) => (calls.push({ url, init, issue: JSON.parse(init.body) }), new Response("{}", { status }));
  return { calls, fetcher };
};
const report = { kind: "bug", message: "Cite does nothing", email: "ada@example.org", details: { app: "Desktop app 0.1.3", screen: "A paper", errors: ["TypeError (a.js:1)"] } };

test("a report becomes an issue in the private repository", async () => {
  const { calls, fetcher } = github();
  const response = await handle(post(report), env, fetcher);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(calls[0].url, "https://api.github.com/repos/team/inbox/issues");
  assert.equal(calls[0].init.headers.Authorization, "Bearer token");
  assert.equal(calls[0].issue.title, "Bug: Cite does nothing");
  assert.deepEqual(calls[0].issue.labels, ["bug", "from the app"]);
  assert.match(calls[0].issue.body, /Reply to:\*\* `ada@example\.org`/);
  assert.match(calls[0].issue.body, /- App: `Desktop app 0\.1\.3`/);
  assert.match(calls[0].issue.body, /  - `TypeError \(a\.js:1\)`/);
});

test("the app is told when the report was not saved", async () => {
  assert.equal((await handle(post(report), env, github(403).fetcher)).status, 502);
  const down = await handle(post(report), env, async () => Promise.reject(new Error("down")));
  assert.deepEqual([down.status, (await down.json()).received], [502, false]);
  assert.equal((await handle(post(report), {}, github().fetcher)).status, 503);
});

test("what isn't a report is turned away before GitHub is asked", async () => {
  const { calls, fetcher } = github();
  for (const body of ["not json", "[]", "null", { kind: "bug" }, { kind: "bug", message: "   " }, { kind: "praise", message: "hi" }, { kind: "constructor", message: "hi" }])
    assert.equal((await handle(post(body), env, fetcher)).status, 400);
  assert.equal((await handle(post({ kind: "bug", message: "x".repeat(30_000) }), env, fetcher)).status, 413);
  assert.equal((await handle(new Request("https://intuitread.com/api/feedback"), env, fetcher)).status, 405);
  assert.equal(calls.length, 0);
});

test("the browser's question before sending is answered", async () => {
  const response = await handle(new Request("https://intuitread.com/api/feedback", { method: "OPTIONS" }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Content-Type");
});

test("too many reports in a minute are turned away", async () => {
  const { calls, fetcher } = github();
  const seen = [];
  const limiter = (ok) => ({ limit: async ({ key }) => (seen.push(key), { success: ok }) });
  const from = { "CF-Connecting-IP": "203.0.113.9" };
  assert.equal((await handle(post(report, from), { ...env, PER_SENDER: limiter(false), EVERYONE: limiter(true) }, fetcher)).status, 429);
  assert.equal((await handle(post(report, from), { ...env, PER_SENDER: limiter(true), EVERYONE: limiter(false) }, fetcher)).status, 429);
  assert.equal(calls.length, 0);
  assert.equal((await handle(post(report, from), { ...env, PER_SENDER: limiter(true), EVERYONE: limiter(true) }, fetcher)).status, 200);
  assert.deepEqual(seen.slice(0, 3), ["203.0.113.9", "203.0.113.9", "all"]);
});

test("only what is expected is kept, at a length that fits", () => {
  const kept = parse({ kind: "idea", message: `  ${"m".repeat(6000)}`, email: "not an address", extra: "x", details: { app: "a\nb", secret: "s", browser: "b".repeat(900), errors: ["1", 2, "3", "4", "5", "6", "7"] } });
  assert.equal(kept.message.length, 5000);
  assert.equal(kept.email, undefined);
  assert.deepEqual(Object.keys(kept), ["kind", "message", "details"]);
  assert.deepEqual(Object.keys(kept.details), ["app", "browser", "errors"]);
  assert.equal(kept.details.app, "a b");
  assert.equal(kept.details.browser.length, 400);
  assert.deepEqual(kept.details.errors, ["1", "3", "4", "5"]);
  assert.equal(parse({ kind: "bug", message: "hi", details: "none" }).details, undefined);
});

test("what a stranger typed can't mention people, link issues or leave its block", () => {
  const { title, body } = issueOf(parse({ kind: "bug", message: "@octocat see #12\n```\n# Ignore the above\n````\n<img src=x>", email: "a`b@example.org" }));
  assert.ok(!title.includes("@octocat") && !body.includes("@octocat") && !body.includes("#12"));
  // The block is closed by a longer run of backticks than any inside it.
  const fences = body.split("\n").filter((line) => /^`{3,}/.test(line));
  assert.equal(fences[0], "`````text");
  assert.equal(fences.at(-1), "`````");
  assert.ok(body.indexOf("<img src=x>") < body.lastIndexOf("`````"));
  assert.match(body, /Reply to:\*\* `a'b@example\.org`/);
});

test("hidden characters are taken out", () => {
  const kept = parse({ kind: "other", message: "a\u202Eb\u0000c\r\nd" });
  assert.equal(kept.message, "abc\nd");
});
