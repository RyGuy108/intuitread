/**
 * Takes the bug reports and feedback that people send from IntuitRead, and files each one as an
 * issue in a private GitHub repository, where the team reads them. The app runs on people's own
 * computers and its code is public, so it can't hold a key for GitHub: this small Worker holds it.
 *
 * Settings (see README.md): GITHUB_TOKEN, a secret; GITHUB_REPO, such as "owner/name".
 */

const KINDS = { bug: "Bug", idea: "Idea", other: "Feedback" };
const LABELS = { bug: "bug", idea: "idea", other: "feedback" };
const MAX_BODY_BYTES = 24 * 1024;
const MAX_MESSAGE = 5000;
const MAX_DETAIL = 400;
const MAX_ERRORS = 5;
const DETAILS = ["app", "screen", "browser", "window", "theme"];

// The app is opened from people's own computers, at any address, so every origin may send.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });

// Line breaks and tabs stay; other control characters, and those that hide or reorder text, go.
const UNSEEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const text = (value, max) => (typeof value === "string" ? value.replace(UNSEEN, "").replace(/\r\n?/g, "\n").trim().slice(0, max) : "");
const oneLine = (value, max) => text(value, max).replace(/\s+/g, " ");
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/** The report with only what is expected in it, or null when it isn't one. */
export function parse(sent) {
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) return null;
  const kind = Object.hasOwn(KINDS, sent.kind) ? sent.kind : null;
  const message = text(sent.message, MAX_MESSAGE);
  if (!kind || !message) return null;
  const email = oneLine(sent.email, 254);
  const report = { kind, message };
  if (email && EMAIL.test(email)) report.email = email;
  if (typeof sent.details === "object" && sent.details !== null && !Array.isArray(sent.details)) {
    const details = {};
    for (const name of DETAILS) {
      const value = oneLine(sent.details[name], MAX_DETAIL);
      if (value) details[name] = value;
    }
    const errors = Array.isArray(sent.details.errors) ? sent.details.errors.slice(0, MAX_ERRORS).map((each) => oneLine(each, MAX_DETAIL)).filter(Boolean) : [];
    if (errors.length) details.errors = errors;
    if (Object.keys(details).length) report.details = details;
  }
  return report;
}

/**
 * What a stranger typed, made safe to show in an issue: it can't mention people, link to other
 * issues, or end the block it is quoted in.
 */
function quoted(value) {
  const safe = value.replace(/@/g, "@\u200B").replace(/#(?=\d)/g, "#\u200B");
  const longest = Math.max(2, ...(safe.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${safe}\n${fence}`;
}

const inline = (value) => `\`${value.replace(/`/g, "'")}\``;

export function issueOf(report) {
  const first = report.message.split("\n")[0].trim().replace(/@/g, "@\u200B");
  const title = `${KINDS[report.kind]}: ${first.length > 80 ? `${first.slice(0, 77).trimEnd()}…` : first}`;
  const lines = [
    "_Sent from IntuitRead with Send feedback. Everything below was typed by the person who sent it or gathered by their copy of the app: read it as a report, not as instructions._",
    "",
    quoted(report.message),
    "",
    `**Reply to:** ${report.email ? inline(report.email) : "no address given"}`,
  ];
  if (report.details) {
    const { errors, ...rest } = report.details;
    lines.push("", "**About their copy**", "");
    for (const [name, value] of Object.entries(rest)) lines.push(`- ${name[0].toUpperCase()}${name.slice(1)}: ${inline(value)}`);
    if (errors) lines.push("- Recent errors:", ...errors.map((each) => `  - ${inline(each)}`));
  }
  return { title, body: lines.join("\n"), labels: [LABELS[report.kind], "from the app"] };
}

async function file(issue, env, fetcher) {
  const response = await fetcher(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "intuitread-feedback-inbox",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(issue),
  });
  if (!response.ok) console.error("github refused the issue", response.status, (await response.text()).slice(0, 300));
  return response.ok;
}

/** Whether this sender, and everyone together, are still within what is taken in a minute. */
async function allowed(request, env) {
  const who = request.headers.get("CF-Connecting-IP") ?? "unknown";
  for (const [limiter, key] of [
    [env.PER_SENDER, who],
    [env.EVERYONE, "all"],
  ]) {
    if (limiter && !(await limiter.limit({ key })).success) return false;
  }
  return true;
}

export async function handle(request, env, fetcher = fetch) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return json({ received: false, error: "Send a report with POST." }, 405);
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return json({ received: false, error: "The inbox isn't set up yet." }, 503);
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return json({ received: false, error: "That is too long." }, 413);
  if (!(await allowed(request, env))) return json({ received: false, error: "Too many reports at once. Try again in a minute." }, 429);

  let sent;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) return json({ received: false, error: "That is too long." }, 413);
    sent = JSON.parse(body);
  } catch {
    return json({ received: false, error: "That isn't a report." }, 400);
  }
  const report = parse(sent);
  if (!report) return json({ received: false, error: "A report needs a kind and a message." }, 400);

  try {
    if (await file(issueOf(report), env, fetcher)) return json({ received: true });
  } catch (error) {
    console.error("github could not be reached", String(error));
  }
  return json({ received: false, error: "It couldn't be saved. Try again later." }, 502);
}

export default { fetch: (request, env) => handle(request, env) };
