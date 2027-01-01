"use client";

import { useEffect, useRef, useState } from "react";

import type { ChatMessage } from "@/lib/api";
import { modelName } from "@/lib/paper-cost";

const ANSWERED_AT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [
    copied,
    (key, text) => {
      void navigator.clipboard?.writeText(text).then(() => {
        setCopied(key);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), 1600);
      });
    },
  ];
}

/** Says that an answer is one the reader got before, and lets them have a new one. */
export function SavedAnswer({ message, onAgain }: { message: ChatMessage; onAgain: () => void }) {
  if (!message.extra.reused_from) return null;
  return (
    <p className="hint savedAnswer">
      You asked this before. This is the answer from {ANSWERED_AT.format(new Date(message.extra.reused_from))}.{" "}
      <button type="button" className="textButton" onClick={onAgain}>
        Ask again
      </button>
    </p>
  );
}

/** Says that the chosen model left an answer to another one. */
export function StandIn({ model }: { model?: string }) {
  if (!model) return null;
  return (
    <p className="hint">
      Written by {modelName(model)}: the safety check of the model you chose stopped it, which happens now and then with harmless papers.
    </p>
  );
}

export function NoAnswer({ reason, onRetry, onDrop }: { reason: string; onRetry: () => void; onDrop: () => void }) {
  return (
    <>
      <p className="error" role="alert">
        {reason}
      </p>
      <p className="turnStatus">
        <button type="button" className="textButton" onClick={onRetry}>
          Try again
        </button>
        <button type="button" className="textButton" onClick={onDrop}>
          Remove
        </button>
      </p>
    </>
  );
}
