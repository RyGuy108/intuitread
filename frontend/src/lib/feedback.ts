/**
 * Bug reports and feedback from the people who use IntuitRead. The app mostly runs on their own
 * computers, so a report goes from the page straight to a small receiver online (`feedback-inbox/`
 * in this repository). Where that can't be reached, the same report can be posted on GitHub or
 * copied, so that nothing typed is lost.
 */

export type FeedbackKind = "bug" | "idea" | "other";

export const KINDS: Array<{ value: FeedbackKind; label: string; ask: string; placeholder: string }> = [
  {
    value: "bug",
    label: "Something is broken",
    ask: "What happened?",
    placeholder: "What you did, what you expected, and what happened instead",
  },
  { value: "idea", label: "An idea", ask: "What would help?", placeholder: "What you were trying to do, and what would make it easier" },
  { value: "other", label: "Something else", ask: "What would you like to tell us?", placeholder: "Anything about IntuitRead" },
];

export const MAX_MESSAGE = 5000;
const MAX_ERRORS = 5;
const MAX_ERROR_LENGTH = 300;

/** Where reports are sent. Set NEXT_PUBLIC_FEEDBACK_URL to "" to send none from this copy. */
export const FEEDBACK_URL = process.env.NEXT_PUBLIC_FEEDBACK_URL ?? "https://intuitread.com/api/feedback";
const ISSUES_URL = "https://github.com/RyGuy108/intuitread/issues/new";
const SEND_WITHIN_MS = 15_000;

/** What goes along with a report when the reader leaves "include details" on. Nothing from papers or notes. */
export interface FeedbackDetails {
  /** "Desktop app 0.1.3", or "Browser" for a copy that runs in one. */
  app: string;
  /** Which part of the app was open: "Library", "A paper", "A notebook"... */
  screen: string;
  browser: string;
  window: string;
  theme: string;
  /** The last few errors the page ran into. */
  errors: string[];
}

export interface Feedback {
  kind: FeedbackKind;
  message: string;
  /** Only when the reader wants an answer. */
  email?: string;
  details?: FeedbackDetails;
}

/** The part of the app a path belongs to, without the ids in it. */
export function screenName(path: string): string {
  if (path.startsWith("/papers/")) return "A paper";
  if (path === "/notebooks") return "Notebooks";
  if (path.startsWith("/notebooks/")) return "A notebook";
  if (path === "/join" || path === "/reset") return "Signing in";
  return path === "/" ? "Library" : "Another page";
}

export function appName(userAgent: string): string {
  const desktop = /IntuitRead\/([\w.-]+)/.exec(userAgent);
  return desktop ? `Desktop app ${desktop[1]}` : "Browser";
}

// The last errors of this page, for a report about something broken.
const errors: string[] = [];

/** Keeps what went wrong short, and without the addresses of this copy, which can name a paper. */
export function errorLine(message: string, source?: string, line?: number): string {
  const file = source?.split(/[?#]/)[0].split("/").pop();
  const text = `${message}${file ? ` (${file}${line ? `:${line}` : ""})` : ""}`.replace(/https?:\/\/\S+/g, "[address]");
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

export function noteError(line: string): void {
  if (!line || errors.at(-1) === line) return;
  errors.push(line);
  if (errors.length > MAX_ERRORS) errors.shift();
}

export const recentErrors = (): string[] => [...errors];

/** Starts keeping the page's errors. Returns how to stop. */
export function watchErrors(): () => void {
  const onError = (event: ErrorEvent) => noteError(errorLine(event.message, event.filename, event.lineno));
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    noteError(errorLine(reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)));
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

export function gatherDetails(): FeedbackDetails {
  return {
    app: appName(navigator.userAgent),
    screen: screenName(window.location.pathname),
    browser: navigator.userAgent,
    window: `${window.innerWidth} × ${window.innerHeight}`,
    theme: document.documentElement.dataset.theme ?? "light",
    errors: recentErrors(),
  };
}

/** The details as the reader sees them before sending, and as they read in a report. */
export function detailLines(details: FeedbackDetails): Array<[string, string]> {
  return [
    ["App", details.app],
    ["Screen", details.screen],
    ["Browser", details.browser],
    ["Window", details.window],
    ["Theme", details.theme],
    ...details.errors.map((line, index): [string, string] => [index ? "" : "Recent errors", line]),
  ];
}

const emailLike = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const validEmail = (email: string) => !email.trim() || emailLike.test(email.trim());

export function cleaned(feedback: Feedback): Feedback {
  const email = feedback.email?.trim();
  return { kind: feedback.kind, message: feedback.message.trim().slice(0, MAX_MESSAGE), ...(email ? { email } : {}), ...(feedback.details ? { details: feedback.details } : {}) };
}

/**
 * Whether the report arrived. Only the receiver's own answer counts: a page that happens to be at
 * the address, or a network that answers everything, is not it.
 */
export async function sendFeedback(feedback: Feedback, url: string = FEEDBACK_URL, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!url) return false;
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cleaned(feedback)),
      // The receiver is another website: it gets no cookies and no address of this page.
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(SEND_WITHIN_MS),
    });
    if (!response.ok) return false;
    const answer: unknown = await response.json();
    return typeof answer === "object" && answer !== null && (answer as { received?: unknown }).received === true;
  } catch {
    return false;
  }
}

const HEADINGS: Record<FeedbackKind, string> = { bug: "Bug report", idea: "Idea", other: "Feedback" };

/** The report as text, for copying or for an email. */
export function asText(feedback: Feedback): string {
  const { kind, message, email, details } = cleaned(feedback);
  const lines = [`${HEADINGS[kind]} for IntuitRead`, "", message];
  if (email) lines.push("", `Reply to: ${email}`);
  if (details) lines.push("", ...detailLines(details).map(([name, value]) => (name ? `${name}: ${value}` : `  ${value}`)));
  return lines.join("\n");
}

/** A first line that says what the report is about. */
export function titleOf(message: string): string {
  const first = message.trim().split("\n")[0].trim();
  return first.length > 80 ? `${first.slice(0, 77).trimEnd()}…` : first;
}

// GitHub refuses addresses much longer than this.
const MAX_ISSUE_URL = 7000;

/** A new issue on GitHub with the report filled in. Anyone can read it there, so it leaves the email out. */
export function issueUrl(feedback: Feedback): string {
  const { kind, message, details } = cleaned(feedback);
  const about = details ? `\n\n---\n${detailLines(details).map(([name, value]) => (name ? `- ${name}: ${value}` : `  - ${value}`)).join("\n")}` : "";
  const make = (text: string) => {
    const query = new URLSearchParams({ title: titleOf(message), body: text + about });
    if (kind === "bug") query.set("labels", "bug");
    return `${ISSUES_URL}?${query}`;
  };
  let text = message;
  let url = make(text);
  while (url.length > MAX_ISSUE_URL && text.length > 200) {
    text = `${text.slice(0, Math.floor(text.length * 0.8))}…`;
    url = make(text);
  }
  return url;
}

// What was typed is kept for this tab, so that closing the popup by accident loses nothing.
const DRAFT_KEY = "intuitread.feedback-draft";
export interface FeedbackDraft {
  kind: FeedbackKind;
  message: string;
  email: string;
}

export function loadDraft(): FeedbackDraft | null {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? "null");
    if (typeof saved !== "object" || saved === null) return null;
    const { kind, message, email } = saved as Partial<FeedbackDraft>;
    if (!KINDS.some((each) => each.value === kind) || typeof message !== "string") return null;
    return { kind: kind as FeedbackKind, message, email: typeof email === "string" ? email : "" };
  } catch {
    return null;
  }
}

export function saveDraft(draft: FeedbackDraft | null): void {
  try {
    if (draft && (draft.message.trim() || draft.email.trim())) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    else window.sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Without storage the popup starts empty.
  }
}

const OPEN = "intuitread:feedback";

/** Opens the feedback popup from anywhere in the app, and from the desktop app's Help menu. */
export function openFeedback(kind?: FeedbackKind): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: kind }));
}

export function onOpenFeedback(open: (kind?: FeedbackKind) => void): () => void {
  const listener = (event: Event) => open((event as CustomEvent<FeedbackKind | undefined>).detail);
  window.addEventListener(OPEN, listener);
  return () => window.removeEventListener(OPEN, listener);
}
