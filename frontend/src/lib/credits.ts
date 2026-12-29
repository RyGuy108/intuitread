"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { client, whenAsked, type AIStatus, type Usage } from "./api";
import { readBudget } from "./credit-budget";

// The credits used and left, shared by everything on the page that shows them.
let current: Usage | null = null;
let gain: { amount: number; at: number } | null = null;
let budget: number | null = null;
let timers: number[] = [];
let started = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Seconds after something was asked of the server at which to look again. An answer is counted when
 * it is finished, which takes seconds, or minutes for a literature review. */
const LOOK_AGAIN = [2, 6, 12, 20, 30, 45, 70, 110, 180, 300, 600];

/** How much more was used between two looks; 0 over the turn of a month. */
export function gained(before: Usage | null, now: Usage): number {
  if (!before || before.plan !== now.plan || now.people > 1) return 0;
  return Math.max(Math.round((now.used - before.used) * 100) / 100, 0);
}

export async function loadCredits(): Promise<void> {
  try {
    const found = await client.usage();
    const more = gained(current, found);
    if (more) gain = { amount: more, at: Date.now() };
    current = found;
    tell();
  } catch {
    // The meter keeps what it knew; what was asked for says what went wrong.
  }
}

function start(): void {
  if (started) return;
  started = true;
  budget = readBudget();
  void loadCredits();
  whenAsked(() => {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers = LOOK_AGAIN.map((seconds) =>
      window.setTimeout(() => {
        if (document.visibilityState === "visible") void loadCredits();
      }, seconds * 1000),
    );
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void loadCredits();
  });
}

export function setBudgetShown(next: number | null): void {
  budget = next;
  tell();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => listeners.delete(listener);
}

/** Null until the server has said. */
export const useCredits = (): Usage | null => useSyncExternalStore(subscribe, () => current, () => null);
export const useBudget = (): number | null => useSyncExternalStore(subscribe, () => budget, () => null);

/** What was just used, for a few seconds after it was counted. */
export function useGain(): number | null {
  const found = useSyncExternalStore(subscribe, () => gain, () => null);
  const [over, setOver] = useState<object | null>(null);
  useEffect(() => {
    if (!found) return;
    const timer = window.setTimeout(() => setOver(found), Math.max(found.at + 5000 - Date.now(), 0));
    return () => window.clearTimeout(timer);
  }, [found]);
  return found && over !== found ? found.amount : null;
}

/** Whether what the AI does here is counted in credits: not on a ChatGPT plan, a model of the
 * reader's own or the demo. */
export function useCounted(): boolean {
  const [status, setStatus] = useState<AIStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    client.aiStatus().then((found) => !cancelled && setStatus(found), () => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return status?.provider === "anthropic" || status?.provider === "openai";
}
