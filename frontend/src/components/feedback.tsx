"use client";

import { useEffect, useState } from "react";

import { useAccount } from "@/lib/account";
import {
  asText,
  detailLines,
  gatherDetails,
  issueUrl,
  KINDS,
  loadDraft,
  MAX_MESSAGE,
  onOpenFeedback,
  saveDraft,
  sendFeedback,
  validEmail,
  watchErrors,
  type Feedback,
  type FeedbackDetails,
  type FeedbackKind,
} from "@/lib/feedback";

import { Dialog } from "./dialog";

/** Listens for "Send feedback" from anywhere in the app, and shows the popup. One per page. */
export function FeedbackRoot() {
  const [open, setOpen] = useState<{ kind?: FeedbackKind } | null>(null);
  useEffect(() => watchErrors(), []);
  useEffect(() => onOpenFeedback((kind) => setOpen({ kind })), []);
  return open ? <FeedbackDialog kind={open.kind} onClose={() => setOpen(null)} /> : null;
}

type Sending = "no" | "sending" | "sent" | "failed";

function FeedbackDialog({ kind: asked, onClose }: { kind?: FeedbackKind; onClose: () => void }) {
  const account = useAccount();
  const [draft] = useState(loadDraft);
  const [kind, setKind] = useState<FeedbackKind>(asked ?? draft?.kind ?? "bug");
  const [message, setMessage] = useState(draft?.message ?? "");
  const [email, setEmail] = useState(draft?.email ?? "");
  const [emailTouched, setEmailTouched] = useState(Boolean(draft?.email));
  const [withDetails, setWithDetails] = useState(true);
  // Gathered once, when the popup opens: what is shown is what is sent.
  const [details] = useState<FeedbackDetails>(gatherDetails);
  const [state, setState] = useState<Sending>("no");
  const [copied, setCopied] = useState(false);

  // Someone signed in is answered at their own address unless they change it.
  const known = account?.user?.email ?? "";
  const replyTo = emailTouched ? email : email || known;

  useEffect(() => {
    if (state !== "sent") saveDraft({ kind, message, email: emailTouched ? email : "" });
  }, [kind, message, email, emailTouched, state]);

  const chosen = KINDS.find((each) => each.value === kind) ?? KINDS[0];
  const report: Feedback = { kind, message, email: replyTo, ...(withDetails ? { details } : {}) };
  const ready = message.trim().length > 0 && validEmail(replyTo);

  async function send() {
    if (!ready || state === "sending") return;
    setState("sending");
    const arrived = await sendFeedback(report);
    if (arrived) saveDraft(null);
    setState(arrived ? "sent" : "failed");
  }

  if (state === "sent")
    return (
      <Dialog title="Thank you" className="feedbackDialog" onClose={onClose}>
        <p className="folderAbout" role="status">
          Your {kind === "bug" ? "report" : "message"} reached us. {replyTo.trim() ? `If we have a question, we’ll write to ${replyTo.trim()}.` : "We read every one."}
        </p>
        <div className="detailsActions">
          <button type="button" className="button primary" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </Dialog>
    );

  return (
    <Dialog title="Send feedback" className="feedbackDialog" onClose={onClose}>
      <p className="folderAbout">Tell the people who make IntuitRead what is broken, missing or confusing. It goes straight to them.</p>
      <form
        className="detailsForm"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <div className="segmented feedbackKinds wide" role="radiogroup" aria-label="What it is about">
          {KINDS.map((each) => (
            <button key={each.value} type="button" role="radio" aria-checked={kind === each.value} className={kind === each.value ? "active" : ""} onClick={() => setKind(each.value)}>
              {each.label}
            </button>
          ))}
        </div>
        <label className="wide">
          {chosen.ask}
          <textarea
            autoFocus
            rows={6}
            value={message}
            maxLength={MAX_MESSAGE}
            placeholder={chosen.placeholder}
            onChange={(event) => {
              setMessage(event.target.value);
              if (state === "failed") setState("no");
            }}
          />
        </label>
        <label className="wide">
          Your email, if you’d like an answer
          <input
            type="email"
            value={replyTo}
            maxLength={254}
            placeholder="Optional"
            aria-invalid={!validEmail(replyTo)}
            onChange={(event) => {
              setEmail(event.target.value);
              setEmailTouched(true);
            }}
          />
        </label>
        <div className="wide feedbackDetails">
          <label className="feedbackCheck">
            <input type="checkbox" checked={withDetails} onChange={(event) => setWithDetails(event.target.checked)} />
            Include details about the app, which help us find the cause
          </label>
          <details>
            <summary>See what is included</summary>
            <dl>
              {detailLines(details).map(([name, value], index) => (
                <div key={index}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </details>
          <small>Nothing from your papers, notes or notebooks is sent.</small>
        </div>
        {state === "failed" && (
          <div className="error wide feedbackFailed" role="alert">
            <p>It couldn’t be sent from here. What you wrote is kept, so you can try again, or pass it on another way:</p>
            <p>
              <a className="textButton" href={issueUrl(report)} target="_blank" rel="noreferrer">
                Post it on GitHub
              </a>{" "}
              (anyone can read it there, so your email is left out), or{" "}
              <button
                type="button"
                className="textButton"
                onClick={() => void navigator.clipboard.writeText(asText(report)).then(() => setCopied(true), () => undefined)}
              >
                {copied ? "Copied" : "copy the report"}
              </button>
              .
            </p>
          </div>
        )}
        <div className="detailsActions wide">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!ready || state === "sending"}>
            {state === "sending" ? "Sending…" : state === "failed" ? "Try again" : "Send"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
