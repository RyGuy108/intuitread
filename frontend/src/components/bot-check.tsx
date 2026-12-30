"use client";

import { useEffect, useRef, useState } from "react";

// https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface Turnstile {
  render: (into: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widget: string) => void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | null = null;

/** Loaded only on a page that needs it. */
function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("no turnstile")));
    script.onerror = () => reject(new Error("not loaded"));
    document.head.append(script);
  }).catch((error) => {
    loading = null; // so that opening the form again tries again
    throw error;
  });
  return loading;
}

/** Cloudflare's check that a person makes the account. What it gives works once: a new `key` makes a new one. */
export function BotCheck({ siteKey, onToken }: { siteKey: string; onToken: (token: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let widget: string | undefined;
    let left = false;
    load().then(
      (turnstile) => {
        if (left || !box.current) return;
        widget = turnstile.render(box.current, {
          sitekey: siteKey,
          size: "flexible",
          theme: document.documentElement.dataset.theme === "dark" ? "dark" : "light",
          callback: (token: string) => {
            setFailed(false);
            onToken(token);
          },
          "expired-callback": () => onToken(null),
          "error-callback": () => {
            setFailed(true);
            onToken(null);
            return true;
          },
        });
      },
      () => !left && setFailed(true),
    );
    return () => {
      left = true;
      if (widget) window.turnstile?.remove(widget);
      onToken(null);
    };
  }, [siteKey, onToken]);

  return (
    <div className="botCheck">
      <div ref={box} />
      {failed && (
        <p className="error" role="alert">
          The check that you’re not a bot didn’t load. If you use an ad blocker, turn it off for this page and reload.
        </p>
      )}
    </div>
  );
}
