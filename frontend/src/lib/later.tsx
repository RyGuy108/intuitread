"use client";

import { useEffect, useSyncExternalStore, type ComponentType, type ReactNode } from "react";

/** Code that is loaded when it is first needed, or when the browser has nothing better to do. */
export interface Later<T> {
  load: () => Promise<T | null>;
  /** What was loaded; null before that, and "failed" when it couldn't be. */
  use: () => T | "failed" | null;
}

const waiting: Array<() => Promise<unknown>> = [];

export function later<T extends object>(fetchIt: () => Promise<T>): Later<T> {
  let state: T | "failed" | null = null;
  let loading: Promise<T | null> | null = null;
  const listeners = new Set<() => void>();
  function load() {
    loading ??= fetchIt().then(
      (loaded) => {
        state = loaded;
        listeners.forEach((listener) => listener());
        return loaded;
      },
      () => {
        state = "failed";
        loading = null; // tried again the next time it is needed
        listeners.forEach((listener) => listener());
        return null;
      },
    );
    return loading;
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }
  waiting.push(load);
  return {
    load,
    use() {
      const loaded = useSyncExternalStore(subscribe, () => state, () => null);
      useEffect(() => void load(), []);
      return loaded;
    },
  };
}

/** A component whose code is loaded later. Until then `instead` is drawn. */
export function laterComponent<P extends object>(
  fetchIt: () => Promise<ComponentType<P>>,
  instead: (props: P, failed: boolean) => ReactNode = (_, failed) =>
    failed ? <p className="error">This part of the app couldn’t be loaded. Reload the page to try again.</p> : null,
): ComponentType<P> & Pick<Later<object>, "load"> {
  const code = later(() => fetchIt().then((Component) => ({ Component })));
  return Object.assign(function Later(props: P) {
    const loaded = code.use();
    if (loaded === null || loaded === "failed") return <>{instead(props, loaded === "failed")}</>;
    return <loaded.Component {...props} />;
  }, { load: code.load });
}

/** Load everything that was put off, one after the other, so that a click needn't wait for it. */
export async function loadTheRest(): Promise<void> {
  for (const load of waiting) {
    await load();
    // Lets the browser handle a click or a scroll in between.
    await new Promise((done) => setTimeout(done, 0));
  }
}
