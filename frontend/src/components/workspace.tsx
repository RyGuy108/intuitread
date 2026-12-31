"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { client } from "@/lib/api";
import { recover } from "@/lib/durable";
import { closedWindows, canOpenWindows, forgetWindow, inDesktopApp, isAlone, linkTarget, onWindows, reopenWindow, type Popped } from "@/lib/windows";
import { keepPlace, knownTab, openElsewhere, placeToReturnTo, pruneSpots, returning } from "@/lib/workspace";

/** Windows that are open say so well within this time. */
const HEARD_MS = 1500;

interface WorkspaceProps {
  /** Undefined until the server has said who it is. The app is open already then. */
  user: string | null | undefined;
  children: React.ReactNode;
}

/** Opens the app where this person left it, and keeps the place from then on. */
export function Workspace(props: WorkspaceProps) {
  // In a tab that was in the app before, the browser has lost nothing.
  const [ready, setReady] = useState(knownTab);
  useEffect(() => {
    if (!ready) void recover().then(() => setReady(true));
  }, [ready]);
  return ready ? <Place {...props} /> : null;
}

function Place({ user, children }: WorkspaceProps) {
  const router = useRouter();
  const [last] = useState(() => placeToReturnTo(user));
  // The library isn't drawn meanwhile, so that it doesn't flash by on the way to a paper.
  const [going, setGoing] = useState(last !== null);
  const pathname = usePathname();
  if (going && pathname !== "/") setGoing(false); // there
  const known = useRef(user);
  useEffect(() => {
    known.current = user;
  }, [user]);

  useEffect(() => {
    let stop = () => {};
    let gone = false;
    const start = () => {
      stop = keepPlace(() => known.current);
    };
    if (!last) start();
    else
      void openElsewhere().then((elsewhere) => {
        if (gone) return;
        if (!elsewhere) {
          returning(last);
          if (last.path.startsWith("/?")) window.history.replaceState(null, "", last.path);
          else router.replace(last.path, { scroll: false });
        }
        if (elsewhere || last.path.startsWith("/?")) setGoing(false);
        start();
      });
    pruneSpots();
    return () => {
      gone = true;
      stop();
    };
  }, [last, router]);

  return (
    <>
      {!going && children}
      <Reopen />
    </>
  );
}

/** Offers the windows that were open when the browser was closed: it opens none without a click. */
function Reopen() {
  const [closed, setClosed] = useState<Array<Popped & { title: string }>>([]);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (isAlone(window.location.search)) return;
    let gone = false;
    const timer = setTimeout(async () => {
      const found = closedWindows();
      // The desktop app opens its windows again itself. What is left was closed after the last one.
      if (inDesktopApp()) return found.forEach(({ name }) => forgetWindow(name));
      if (!found.length || !canOpenWindows()) return;
      const targets = found.map((popped) => linkTarget(popped.path, window.location.origin));
      const [papers, notebooks] = await Promise.all([
        targets.some((target) => target?.paperId) ? client.papers().catch(() => null) : [],
        targets.some((target) => target?.notebookId) ? client.notebooks().catch(() => null) : [],
      ]);
      if (gone || !papers || !notebooks) return;
      const titled = found.flatMap((popped, index) => {
        const target = targets[index];
        const notebook = notebooks.find((each) => each.id === target?.notebookId);
        const title = notebook ? notebook.title || "Untitled notebook" : papers.find((paper) => paper.id === target?.paperId)?.title;
        if (title === undefined) forgetWindow(popped.name); // deleted since
        return title === undefined ? [] : [{ ...popped, title }];
      });
      setClosed(titled);
    }, inDesktopApp() ? 10_000 : HEARD_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, []);

  // One that is opened some other way meanwhile is no longer offered.
  useEffect(() => onWindows((open) => setClosed((all) => (all.some((each) => open.has(each.name)) ? all.filter((each) => !open.has(each.name)) : all))), []);

  if (!closed.length) return null;
  return (
    <div className="reopen" role="status">
      <p>
        {closed.length === 1 ? "This was open in its own window:" : "These were open in their own windows:"}
      </p>
      <ul>
        {closed.map((each) => (
          <li key={each.name}>{each.title}</li>
        ))}
      </ul>
      {blocked && <p className="hint">Your browser opens one window for each click. Allow pop-ups for IntuitRead to open them all at once.</p>}
      <div className="reopenActions">
        <button
          className="button small primary"
          onClick={() => {
            const left = closed.filter((each) => !reopenWindow(each));
            setBlocked(left.length > 0);
            setClosed(left);
          }}
        >
          {closed.length === 1 ? "Reopen it" : blocked ? "Reopen the next" : "Reopen them"}
        </button>
        <button
          className="button small"
          onClick={() => {
            for (const { name } of closed) forgetWindow(name);
            setClosed([]);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
