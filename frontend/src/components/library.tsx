"use client";

import Link from "next/link";
import { forgetHandedDraft, handedDraft } from "@/lib/notebook-draft";
import { notebooks } from "@/lib/notebook-store";
import { useRouter, useSearchParams } from "next/navigation";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { fetchPdfAhead, loadViewerAhead, readyPaper, whenIdle } from "@/lib/ahead";
import {
  client,
  type Account,
  type Connection,
  exportUrl,
  folderExportUrl,
  READING_STATUS,
  type DraftCheckRequest,
  type DuplicateGroup,
  type Folder,
  type PaperSummary,
  type ReviewRequest,
  type ReadingMap,
  type ReadingStatus,
  type SearchScope,
  type Team,
  type WebLink,
} from "@/lib/api";
import { useAccount } from "@/lib/account";
import { authorLine } from "@/lib/format";
import { keepSame, rowsToReach, useGrowingList } from "@/lib/growing-list";
import { laterComponent, loadTheRest } from "@/lib/later";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { tourSeen } from "@/lib/tour";
import { useOnReturn } from "@/lib/use-on-return";
import { leftPlace, scrollWhenReady, takeLibraryScroll } from "@/lib/workspace";
import { BLOCKED, canOpenWindows, openPaperWindow } from "@/lib/windows";
import { matchesWebLink, websiteCount } from "@/lib/web-links";
import {
  ArrowRight,
  BookIcon,
  ChevronDown,
  ChipIcon,
  Close,
  DocIcon,
  Download,
  FolderIcon,
  GlobeIcon,
  HelpIcon,
  MenuIcon,
  More,
  PeopleIcon,
  Pencil,
  Plus,
  QuoteIcon,
  RouteIcon,
  Search,
  Stack,
  SyncIcon,
  Tray,
  Upload,
  NotebookIcon,
} from "./icons";
import { AccountButton } from "./account-button";
import { CreditMeter } from "./credits";
import { DuplicatePapers } from "./duplicate-papers";
import { LibraryCode } from "./library-code";
import { OftenCitedPapers } from "./often-cited";
import { FeatureLink } from "./feature-link";
import { InsidePapers, useInsideSearch } from "./inside-papers";
import { ThemePicker } from "./theme-picker";
import { InlineInput } from "./inline-controls";
import type { ReferencesOf } from "./references-dialog";
import { FolderTopicDialog } from "./research-topic";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { MySummary } from "./my-summary";
import { NewFolderDialog } from "./new-folder-dialog";
import type { TeamPopup } from "./team-dialogs";
import { TeamFolderView, TeamList } from "./team-folder";
import { paperCount, SelectAll, SelectionBar, usePaperSelection } from "./paper-selection";
import { exportNotes } from "@/lib/export-notes";
import { AskButton, ListChat, WithListChat } from "./list-chat";
import { PastChanges } from "./past-changes";
import { LIBRARY_TOUR, Tour } from "./tour";
import { AddedAt, WhySavedForm } from "./why-saved";
import { WebLinkDialog, WebLinkList, type WebLinkDraft } from "./web-links";

// Not on screen when the page opens, so the page doesn't wait for their code.
const TeamMapDetail = laterComponent(() => import("./team-lists").then((code) => code.TeamMapDetail));
const TeamReviewDetail = laterComponent(() => import("./team-lists").then((code) => code.TeamReviewDetail));
const TeamPopups = laterComponent(() => import("./team-dialogs").then((code) => code.TeamPopups));
const DraftCheckDetail = laterComponent(() => import("./draft-check").then((code) => code.DraftCheckDetail));
const DraftChecksHome = laterComponent(() => import("./draft-check").then((code) => code.DraftChecksHome));
const NotebooksHome = laterComponent(() => import("./notebooks-home").then((code) => code.NotebooksHome));
const ReviewDetail = laterComponent(() => import("./literature-review").then((code) => code.ReviewDetail));
const ReviewsHome = laterComponent(() => import("./literature-review").then((code) => code.ReviewsHome));
const ReadingMapDetail = laterComponent(() => import("./reading-maps").then((code) => code.ReadingMapDetail));
const ReadingMapsHome = laterComponent(() => import("./reading-maps").then((code) => code.ReadingMapsHome));
const ZoteroImport = laterComponent(() => import("./zotero-import").then((code) => code.ZoteroImport));
const ReferencesDialog = laterComponent(() => import("./references-dialog").then((code) => code.ReferencesDialog));
const ConnectionsDialog = laterComponent(() => import("./connections-dialog").then((code) => code.ConnectionsDialog));
const ModelSettingsDialog = laterComponent(() => import("./model-settings").then((code) => code.ModelSettingsDialog));

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

type SortKey = "map" | "opened" | "added" | "title" | "year";
const SORTS: Record<SortKey, string> = {
  map: "Reading order",
  opened: "Last opened",
  added: "Date added",
  title: "Title",
  year: "Year",
};

function compareBy(key: SortKey, a: PaperSummary, b: PaperSummary): number {
  if (key === "title") return a.title.localeCompare(b.title);
  if (key === "year") return (b.year ?? 0) - (a.year ?? 0);
  if (key === "opened") {
    // Never-opened papers go last, newest first among them.
    const left = a.last_opened_at ?? "";
    const right = b.last_opened_at ?? "";
    if (left !== right) return right.localeCompare(left);
  }
  return b.created_at.localeCompare(a.created_at);
}

const FOLDER_STARTERS = [
  "What do these papers agree on, and where do they disagree?",
  "What method does each paper use, and what does it assume?",
  "What limitations do the authors admit to?",
];

export type View =
  | { kind: "all" }
  | { kind: "unfiled" }
  | { kind: "folder"; id: string }
  | { kind: "teamFolder"; id: string; lists?: boolean; notes?: string }
  | { kind: "teamReview"; id: string }
  | { kind: "teamMap"; id: string }
  | { kind: "websites" }
  | { kind: "maps"; topic?: string }
  | { kind: "map"; id: string }
  | { kind: "reviews" }
  | { kind: "review"; id: string }
  | { kind: "drafts" }
  | { kind: "notebooks" }
  | { kind: "draft"; id: string; claim?: number };

function viewFromParams(params: URLSearchParams): View {
  const folder = params.get("folder");
  if (folder) return { kind: "folder", id: folder };
  const teamFolder = params.get("team-folder");
  if (teamFolder) return { kind: "teamFolder", id: teamFolder, lists: params.get("show") === "lists", notes: params.get("notes") ?? undefined };
  const teamReview = params.get("team-review");
  if (teamReview) return { kind: "teamReview", id: teamReview };
  const teamMap = params.get("team-map");
  if (teamMap) return { kind: "teamMap", id: teamMap };
  const map = params.get("map");
  if (map) return { kind: "map", id: map };
  const review = params.get("review");
  if (review) return { kind: "review", id: review };
  const draft = params.get("draft");
  if (draft) return { kind: "draft", id: draft, claim: Number(params.get("claim")) || undefined };
  const view = params.get("view");
  if (view === "drafts") return { kind: "drafts" };
  if (view === "notebooks") return { kind: "notebooks" };
  if (view === "reviews") return { kind: "reviews" };
  if (view === "unfiled") return { kind: "unfiled" };
  if (view === "websites") return { kind: "websites" };
  if (view === "maps") return { kind: "maps", topic: params.get("topic") ?? undefined };
  return { kind: "all" };
}

function viewToQuery(view: View): string {
  if (view.kind === "folder") return `?folder=${view.id}`;
  if (view.kind === "teamFolder") return `?team-folder=${view.id}${view.lists ? "&show=lists" : ""}`;
  if (view.kind === "teamReview") return `?team-review=${view.id}`;
  if (view.kind === "teamMap") return `?team-map=${view.id}`;
  if (view.kind === "map") return `?map=${view.id}`;
  if (view.kind === "unfiled") return "?view=unfiled";
  if (view.kind === "websites") return "?view=websites";
  if (view.kind === "maps") return "?view=maps";
  if (view.kind === "reviews") return "?view=reviews";
  if (view.kind === "review") return `?review=${view.id}`;
  if (view.kind === "drafts") return "?view=drafts";
  if (view.kind === "notebooks") return "?view=notebooks";
  if (view.kind === "draft") return `?draft=${view.id}`;
  return "";
}

interface Seen {
  user: string | undefined;
  folders: Folder[];
  papers: PaperSummary[];
  maps: ReadingMap[];
  links: WebLink[];
  /** How far down the page was scrolled when it was left. */
  scrolled?: number;
}
let seen: Seen | null = null;

/** The lists as this person last saw them on this page, or null. */
const lastSeen = (account: Account | null) => (seen && account && seen.user === account.user?.id ? seen : null);

export function Library() {
  const router = useRouter();
  const params = useSearchParams();
  const view = viewFromParams(params);
  const account = useAccount();
  // Coming back from a paper, the lists are shown as they were while they are read again.
  const [before] = useState(() => lastSeen(account));
  const [folders, setFolders] = useState<Folder[]>(before?.folders ?? []);
  const [papers, setPapers] = useState<PaperSummary[]>(before?.papers ?? []);
  const [maps, setMaps] = useState<ReadingMap[]>(before?.maps ?? []);
  const [links, setLinks] = useState<WebLink[]>(before?.links ?? []);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamPopup, setTeamPopup] = useState<TeamPopup | null>(null);
  // The website popup: adding one, or changing the one with an id.
  const [linkDraft, setLinkDraft] = useState<WebLinkDraft | null>(null);
  // The search is kept in the address, so that coming back from a paper finds it again.
  const [query, setQueryState] = useState(() => params.get("q") ?? "");
  const addressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setQuery = useCallback((next: string) => {
    setQueryState(next);
    if (addressTimer.current) clearTimeout(addressTimer.current);
    addressTimer.current = null;
  }, []);
  function typeQuery(next: string) {
    setQuery(next);
    addressTimer.current = setTimeout(() => {
      const address = new URLSearchParams(window.location.search);
      if (next.trim()) address.set("q", next.trim());
      else address.delete("q");
      window.history.replaceState(null, "", address.size ? `/?${address}` : "/");
    }, 300);
  }
  useEffect(() => {
    const onBack = () => setQuery(new URLSearchParams(window.location.search).get("q") ?? "");
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      if (addressTimer.current) clearTimeout(addressTimer.current);
    };
  }, [setQuery]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(before !== null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Null until picked: a folder saved from a reading map lists its papers in reading order.
  const [pickedSort, setSort] = useState<SortKey | null>(null);
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // The new-folder popup: where the folder starts out, and the papers to move into it.
  const [creatingFolder, setCreatingFolder] = useState<{ parent: string | null; paperIds: string[] } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [topicOpen, setTopicOpen] = useState(false);
  const [adding, setAdding] = useState<"link" | "zotero" | null>(null);
  const [link, setLink] = useState("");
  // Papers just added that the library already had, and how to add each again all the same.
  const [duplicates, setDuplicates] = useState<Array<{ paper: PaperSummary; addAnyway: () => Promise<unknown> }>>([]);
  // Papers just added, to ask why while the reader still knows.
  const [justAdded, setJustAdded] = useState<PaperSummary[]>([]);
  // An earlier literature search, opened to change and run again.
  const [reviewDraft, setReviewDraft] = useState<ReviewRequest | null>(null);
  // An earlier draft, opened to change and check again.
  const [draftAgain, setDraftAgain] = useState<DraftCheckRequest | null>(handedDraft);
  useEffect(forgetHandedDraft, []);
  const writing = notebooks.use();
  // Papers the library already has more than once.
  const [copies, setCopies] = useState<DuplicateGroup[]>([]);
  // On a narrow window the sidebar is a drawer over the page.
  const [drawer, setDrawer] = useState<"menu" | "tour" | null>(null);
  const [references, setReferences] = useState<ReferencesOf | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [connectOpen, setConnectOpen] = useState(false);
  const canConnect = connections.some((each) => each.available);
  useEffect(() => {
    // Without an answer there is only no button for it.
    client.connections().then(setConnections, () => {});
  }, []);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // "auto" opens the first-time guide once; the sidebar can open it again.
  const [tour, setTour] = useState<"auto" | "open" | "closed">("auto");

  // Kept in the address too, so that coming back from a passage finds the answer still open.
  const canAsk = view.kind === "folder" && folders.some((f) => f.id === view.id);
  const asking = canAsk && params.get("ask") === "1";
  function setAsking(open: boolean) {
    const address = new URLSearchParams(window.location.search);
    if (open) address.set("ask", "1");
    else address.delete("ask");
    window.history.replaceState(null, "", address.size ? `/?${address}` : "/");
  }

  // An old address, or a folder deleted in another tab.
  // A count of 0 for a library that didn't load reads as if the papers were gone.
  const known = loaded && !(loadFailed && !papers.length);
  const folderGone = view.kind === "folder" && loaded && !loadFailed && !folders.some((f) => f.id === view.id);
  const targetFolder = view.kind === "folder" && !folderGone ? view.id : null;
  const folderMap = targetFolder ? maps.find((m) => m.folder_id === targetFolder) : undefined;
  const sort: SortKey = pickedSort === "map" && !folderMap ? "opened" : (pickedSort ?? (folderMap ? "map" : "opened"));

  const go = useCallback(
    (next: View) => {
      setRenaming(false);
      setQuery("");
      setDrawer(null);
      setJustAdded([]);
      router.push(`/${viewToQuery(next)}`, { scroll: false });
    },
    [router, setQuery],
  );

  const openTeamPopup = (popup: TeamPopup | null) => {
    setDrawer(null);
    setTeamPopup(popup);
  };
  const shareWithTeam = (paperIds: string[], name?: string) => openTeamPopup({ kind: "share", paperIds, name });
  const canShare = !!(account?.user || account?.available);
  const openTeam = view.kind === "teamFolder" ? teams.find((t) => t.folders.some((f) => f.id === view.id)) : undefined;
  const openTeamFolder = view.kind === "teamFolder" ? openTeam?.folders.find((f) => f.id === view.id) : undefined;

  function openReviews() {
    setReviewDraft(null);
    go({ kind: "reviews" });
  }

  const fetchAll = useCallback(async () => {
    const [folderList, paperList, mapList, linkList] = await Promise.all([
      client.folders(),
      client.papers(),
      client.readingMaps(),
      client.webLinks(),
    ]);
    // Mostly nothing changed since they were last read, and then nothing is drawn again.
    setFolders((now) => keepSame(now, folderList));
    setPapers((now) => keepSame(now, paperList));
    setMaps((now) => keepSame(now, mapList));
    setLinks((now) => keepSame(now, linkList));
  }, []);

  useEffect(() => {
    if (loaded && !loadFailed) seen = { user: account?.user?.id, folders, papers, maps, links };
  }, [loaded, loadFailed, account, folders, papers, maps, links]);

  // The page is still scrolled where it was when this runs, before the next one is drawn.
  useLayoutEffect(
    () => () => {
      if (seen) seen.scrolled = window.scrollY;
    },
    [],
  );

  // Teams are apart from the library: it opens all the same when they can't be read.
  const loadTeams = useCallback(() => client.teams().then(setTeams, () => undefined), []);

  const load = useCallback(async () => {
    void loadTeams();
    try {
      await fetchAll();
      setError(null);
      setLoadFailed(false);
    } catch (caught) {
      setError((caught as Error).message);
      setLoadFailed(true);
    } finally {
      setLoaded(true);
    }
    // Only a suggestion, so the library does not wait for it or fail with it.
    client.duplicates().then(setCopies, () => setCopies([]));
  }, [fetchAll, loadTeams]);

  useOnReturn(() => {
    void fetchAll().catch(() => undefined);
    void loadTeams();
  });

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  // An upload shows up at once, under the title printed on it. Its authors, year and venue come
  // a few seconds later; the list is read again when they do.
  const [awaiting, setAwaiting] = useState<string[]>([]);
  const awaitDetails = (id: string) => setAwaiting((ids) => [...ids, id]);
  useEffect(() => {
    if (!awaiting.length) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const pending = await Promise.all(
        awaiting.map((id) => client.prep(id).then((prep) => prep.details_pending, () => false)),
      );
      const list = pending.includes(false) ? await client.papers().catch(() => null) : null;
      if (cancelled) return;
      if (list) {
        setPapers(list);
        void refreshPaperTitles();
        // With its real title and IDs, the paper may turn out to be a copy.
        client.duplicates().then(setCopies, () => undefined);
      }
      // A new list, even of the same papers, sets the next check going.
      setAwaiting((ids) => ids.filter((id) => !awaiting.includes(id) || pending[awaiting.indexOf(id)]));
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [awaiting]);

  // A website is listed at once under its address. Its title and papers follow when its page is read.
  const readingLinks = useRef(new Set<string>());
  const readLink = useCallback(async (id: string) => {
    if (readingLinks.current.has(id)) return;
    readingLinks.current.add(id);
    setLinks((all) => all.map((l) => (l.id === id ? { ...l, status: "pending" } : l)));
    // Without the server there is no telling; the link stays, and is tried again from its menu.
    const read = await client.readWebLink(id).catch(() => null);
    setLinks((all) => all.map((l) => (l.id === id ? (read ?? { ...l, status: "failed" }) : l)));
    readingLinks.current.delete(id);
  }, []);
  useEffect(() => {
    for (const { id, status } of links) {
      if (status === "pending" && !readingLinks.current.has(id)) setTimeout(() => void readLink(id), 0);
    }
  }, [links, readLink]);

  const closeDrawer = useCallback(() => {
    setDrawer(null);
    menuButton.current?.focus();
  }, []);

  useEffect(() => {
    if (drawer !== "menu") return;
    sidebar.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeDrawer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer, closeDrawer]);

  // The tour points at tools in the sidebar, which may be closed.
  const showForTour = useCallback(
    (target: string | undefined) => setDrawer(target === "literature-review" || target === "reading-maps" ? "tour" : null),
    [],
  );

  // Search matches titles, authors, venue and why a paper was saved as you type; no round trip needed.
  const visible = useMemo(() => {
    let list = papers;
    if (view.kind === "unfiled") list = papers.filter((p) => !p.folder_id);
    if (view.kind === "folder") {
      const inside = new Set([view.id, ...descendants(folders, view.id)]);
      list = papers.filter((p) => p.folder_id && inside.has(p.folder_id));
    }
    if (statusFilter) list = list.filter((p) => p.reading_status === statusFilter);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      list = list.filter((p) => {
        const haystack = `${p.title} ${p.authors.join(" ")} ${p.venue ?? ""} ${p.year ?? ""} ${p.saved_note}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      });
    }
    if (sort === "map" && folderMap) {
      // Papers in the map first, in its order; the folder's other papers after, newest first.
      const order = new Map(folderMap.papers.map((p, index) => [p.paper_id, index]));
      const rank = (p: PaperSummary) => order.get(p.id) ?? Number.MAX_SAFE_INTEGER;
      return [...list].sort((a, b) => rank(a) - rank(b) || compareBy("added", a, b));
    }
    return [...list].sort((a, b) => compareBy(sort, a, b));
  }, [folders, papers, view, sort, statusFilter, query, folderMap]);

  /** Save the folder's papers, in the order shown, as a reading map that tracks progress. */
  async function saveFolderAsMap() {
    if (view.kind !== "folder") return;
    const name = folders.find((f) => f.id === view.id)?.name ?? "Reading map";
    const items = visible.slice(0, 50).map((p) => ({ paper_id: p.id, reason: "" }));
    await run("Saving reading map…", async () => {
      const saved = await client.createReadingMap({ topic: name, folder_id: view.id, items });
      setMaps((current) => [saved, ...current]);
      setSort("map");
    });
  }

  /** The AI has changed the library from a chat. */
  const reload = () => {
    void load();
    void refreshPaperTitles();
  };

  // All of the folder's papers, whatever the list is narrowed down to: the chat reads them all.
  const folderPapers = useMemo(() => {
    if (view.kind !== "folder") return [];
    const inside = new Set([view.id, ...descendants(folders, view.id)]);
    return papers.filter((p) => p.folder_id && inside.has(p.folder_id));
  }, [folders, papers, view]);

  const scope: SearchScope = {
    folder_id: view.kind === "folder" ? view.id : undefined,
    unfiled: view.kind === "unfiled" || undefined,
    status: statusFilter ?? undefined,
  };
  const inside = useInsideSearch(query, scope);
  const insideCount = inside.results?.total_papers ?? 0;
  const libraryQuery = new URLSearchParams(viewToQuery(view));
  if (query.trim()) libraryQuery.set("q", query.trim());

  // Websites have no reading status, so picking one leaves them out.
  const visibleLinks = useMemo(() => {
    if (statusFilter && view.kind !== "websites") return [];
    let list = links;
    if (view.kind === "unfiled") list = links.filter((l) => !l.folder_id);
    if (view.kind === "folder") {
      const inside = new Set([view.id, ...descendants(folders, view.id)]);
      list = links.filter((l) => l.folder_id && inside.has(l.folder_id));
    }
    return query.trim() ? list.filter((l) => matchesWebLink(l, query)) : list;
  }, [links, folders, view, statusFilter, query]);
  // All papers lists websites only when a search finds them; they have a page of their own.
  const linksHere = view.kind === "all" && !query.trim() ? [] : visibleLinks;

  const showsPapers = view.kind === "all" || view.kind === "unfiled" || view.kind === "folder";
  const visibleIds = useMemo(() => visible.map((p) => p.id), [visible]);
  const listScope = JSON.stringify([viewToQuery(view), query, statusFilter]);
  const selection = usePaperSelection(visibleIds, listScope, showsPapers);
  // Come back to after the app was closed, the page is scrolled to where it was.
  const [returnScroll] = useState(() => (typeof window === "undefined" ? 0 : takeLibraryScroll()));
  const [firstRows] = useState(() => {
    const scrolled = before?.scrolled || returnScroll;
    return scrolled ? rowsToReach(scrolled, window.innerHeight) : undefined;
  });
  useEffect(() => (loaded ? scrollWhenReady(returnScroll) : undefined), [loaded, returnScroll]);
  useEffect(() => leftPlace, []);
  const rowsDrawn = useGrowingList(loaded ? visible.length : 0, listScope, firstRows);

  const showsTour =
    view.kind === "all" && loaded && !loadFailed && (tour === "open" || (tour === "auto" && !tourSeen("library")));

  const options = useMemo(() => folderOptions(folders), [folders]);
  const folderName = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "—") : "Unfiled");

  const resume = useMemo(
    () =>
      papers
        .filter((p) => p.last_opened_at && p.reading_status !== "read")
        .sort((a, b) => (b.last_opened_at ?? "").localeCompare(a.last_opened_at ?? ""))[0],
    [papers],
  );

  // The paper most likely to be opened next, and the viewer for it.
  const resumeId = resume?.id;
  useEffect(() => {
    if (!loaded) return;
    return whenIdle(() => {
      loadViewerAhead();
      if (resumeId) fetchPdfAhead(resumeId);
      void import("./reader").then(loadTheRest, () => undefined);
    });
  }, [loaded, resumeId]);

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(label);
    setDuplicates([]);
    setError(null);
    try {
      await action();
      await load();
      void refreshPaperTitles();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Do one thing to several papers. One that fails doesn't stop the rest, and the reader is told. */
  async function runForEach(ids: string[], label: string, failed: string, action: (id: string) => Promise<unknown>) {
    setBusy(label);
    const errors: string[] = [];
    for (const id of ids) {
      try {
        await action(id);
      } catch (caught) {
        errors.push((caught as Error).message);
      }
    }
    await load();
    void refreshPaperTitles();
    if (errors.length) setError(`${errors.length} of ${paperCount(ids.length)} couldn’t be ${failed}: ${errors[0]}`);
    setBusy(null);
  }

  /** Throws if it can't be saved, so the form can say why. */
  async function saveWhy(ids: string[], note: string) {
    for (const id of ids) {
      await client.updatePaper(id, { saved_note: note });
      setPapers((all) => all.map((p) => (p.id === id ? { ...p, saved_note: note } : p)));
    }
  }

  const movePapers = (ids: string[], folderId: string | null) =>
    runForEach(ids, `Moving ${paperCount(ids.length)}…`, "moved", (id) =>
      client.updatePaper(id, folderId ? { folder_id: folderId } : { move_to_root: true }),
    );

  const newFolder = (parent: string | null = null, paperIds: string[] = []) => setCreatingFolder({ parent, paperIds });

  /** Throws if the folder can't be made, so the popup can say why. */
  async function createFolder(name: string, parent: string | null) {
    const folder = await client.createFolder(name, parent);
    const ids = creatingFolder?.paperIds ?? [];
    if (ids.length) await movePapers(ids, folder.id);
    else await load();
  }

  /** Throws if it can't be saved, so the popup can say why. */
  async function saveLink(draft: WebLinkDraft, newFolderName: string | null) {
    const folderId = newFolderName ? (await client.createFolder(newFolderName, null)).id : draft.folderId;
    if (newFolderName) {
      setFolders(await client.folders());
      // Trying again after an error must not make the folder twice.
      setLinkDraft({ ...draft, folderId });
    }
    if (draft.id) {
      const place = folderId ? { folder_id: folderId } : { move_to_root: true };
      await client.updateWebLink(draft.id, { title: draft.title.trim() || undefined, note: draft.note, ...place });
    } else {
      const saved = await client.saveWebLink(draft.url, folderId, draft.note);
      if (saved.already_saved) throw new Error(`This page is already in ${folderId ? "that folder" : "Unfiled"}.`);
    }
    await load();
    // Show where it went, unless it is on screen already.
    if (!draft.id && view.kind !== "websites" && (view.kind === "all" || folderId !== targetFolder)) {
      go(folderId ? { kind: "folder", id: folderId } : { kind: "websites" });
    }
  }

  const addWebsite = (url = "") => setLinkDraft({ id: null, url, title: "", note: "", folderId: targetFolder });

  const linkList = (
    <WebLinkList
      links={linksHere}
      papers={papers}
      folderName={view.kind === "folder" ? null : folderName}
      onEdit={(l) => setLinkDraft({ id: l.id, url: l.url, title: l.title ?? "", note: l.note, folderId: l.folder_id })}
      onRead={(l) => void readLink(l.id)}
      onDelete={(l) => void run("Deleting…", () => client.deleteWebLink(l.id))}
      onAddPaper={async (l, paper) => {
        const added = await client.importLink(paper.link, l.folder_id);
        if (added.details_pending) awaitDetails(added.id);
        await load();
        void refreshPaperTitles();
        return added.id;
      }}
    />
  );

  async function uploadFiles(files: FileList | File[]) {
    const pdfs = Array.from(files).filter(
      (file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"),
    );
    if (!pdfs.length) {
      setError("Only PDF files can be added.");
      return;
    }
    setJustAdded([]);
    await run(`Adding ${pdfs.length === 1 ? pdfs[0].name : `${pdfs.length} PDFs`}…`, async () => {
      const known: typeof duplicates = [];
      const failed: string[] = [];
      for (const file of pdfs) {
        try {
          const added = await client.upload(file, targetFolder);
          fetchPdfAhead(added.id);
          if (added.details_pending) awaitDetails(added.id);
          if (added.already_in_library) known.push({ paper: added, addAnyway: () => client.upload(file, targetFolder, { allow_duplicate: true }) });
          else setJustAdded((all) => [...all, added]);
        } catch (caught) {
          // One file that can't be read must not keep the others out.
          failed.push(`${file.name}: ${(caught as Error).message}`);
        }
      }
      setDuplicates(known);
      if (!failed.length) return;
      if (failed.length < pdfs.length) await load();
      throw new Error(pdfs.length === 1 ? failed[0] : `${failed.length} of ${pdfs.length} PDFs couldn’t be added. ${failed.slice(0, 3).join(" · ")}`);
    });
  }

  // Handed to the rows as one thing that stays the same, so that they needn't be drawn again.
  const rowActions = useRef<RowActions | null>(null);
  useLayoutEffect(() => {
    rowActions.current = {
      toggle: selection.toggle,
      drag: (event, id) => startPaperDrag(event, selection.ids.has(id) ? [...selection.ids] : [id]),
      move: (id, folderId) =>
        void run("Moving…", () => client.updatePaper(id, folderId ? { folder_id: folderId } : { move_to_root: true })),
      moveToNew: (id) => newFolder(null, [id]),
      window: (id) => void (openPaperWindow(id) || setError(BLOCKED)),
      why: (id, note) => saveWhy([id], note),
      share: (id) => shareWithTeam([id]),
      cite: (id, title) => setReferences({ name: title, ids: [id] }),
      status: (id, status) => void run("Saving…", () => client.updatePaper(id, { reading_status: status })),
      remove: (id) => void run("Deleting…", () => client.deletePaper(id)),
    };
  });

  // Whatever the search and status filter hide: an export takes the whole folder.
  const canExport =
    view.kind === "folder" &&
    [view.id, ...descendants(folders, view.id)].some((id) => [...papers, ...links].some((item) => item.folder_id === id));
  const folderView = view.kind === "folder" ? folders.find((f) => f.id === view.id) : undefined;
  const heading =
    view.kind === "all" ? "All papers" : view.kind === "unfiled" ? "Unfiled" : (folderView?.name ?? "Folder");

  return (
    <div className="library">
      <header className="topBar">
        <button
          ref={menuButton}
          className="iconButton"
          aria-label="Menu"
          aria-expanded={!!drawer}
          aria-controls="library-sidebar"
          onClick={() => setDrawer("menu")}
        >
          <MenuIcon />
        </button>
        <Link className="brand" href="/">
          IntuitRead
        </Link>
        <ThemePicker compact />
      </header>
      {drawer && <div className="drawerBackdrop" onClick={closeDrawer} aria-hidden />}
      <aside ref={sidebar} id="library-sidebar" className={`libSidebar ${drawer ? "open" : ""}`} aria-label="Library">
        <button className="iconButton drawerClose" onClick={closeDrawer} aria-label="Close menu">
          <Close />
        </button>
        <Link className="brand" href="/">
          IntuitRead
        </Link>
        {/* Shown in the desktop app on Windows and Linux, which opens its menu for this name. */}
        <button
          className="iconButton appMenu"
          aria-label="App menu"
          title="App menu (Alt)"
          onClick={({ currentTarget }) => {
            const { left, bottom } = currentTarget.getBoundingClientRect();
            window.open("about:blank", "app-menu", `left=${Math.round(left)},top=${Math.round(bottom)}`);
          }}
        >
          <MenuIcon />
        </button>
        <ul className="navList">
          <NavButton active={view.kind === "all"} onClick={() => go({ kind: "all" })} icon={<Stack />} label="All papers" count={known ? papers.length : undefined} />
          <NavButton
            active={view.kind === "unfiled"}
            onClick={() => go({ kind: "unfiled" })}
            icon={<Tray />}
            label="Unfiled"
            count={known ? papers.filter((p) => !p.folder_id).length : undefined}
          />
          <NavButton
            active={view.kind === "websites"}
            onClick={() => go({ kind: "websites" })}
            icon={<GlobeIcon />}
            label="Websites"
            count={links.length || undefined}
          />
        </ul>

        <div className="sectionHead">
          <h2 id="find-papers-heading">Find papers</h2>
        </div>
        <ul className="navList" aria-labelledby="find-papers-heading">
          <NavButton
            active={view.kind === "reviews" || view.kind === "review"}
            onClick={openReviews}
            icon={<Search />}
            label="Literature review"
            hint="The papers on a question"
            tour="literature-review"
          />
          <NavButton
            active={view.kind === "maps" || view.kind === "map"}
            onClick={() => go({ kind: "maps" })}
            icon={<RouteIcon />}
            label="Reading maps"
            hint="A topic, in reading order"
            count={maps.length || undefined}
            tour="reading-maps"
          />
        </ul>

        <div className="sectionHead">
          <h2 id="write-heading">Write</h2>
        </div>
        <ul className="navList" aria-labelledby="write-heading">
          <NavButton
            active={view.kind === "notebooks"}
            onClick={() => go({ kind: "notebooks" })}
            icon={<NotebookIcon />}
            label="Notebooks"
            hint="Write beside your notes"
            count={writing?.length || undefined}
            tour="notebooks"
          />
          <NavButton
            active={view.kind === "drafts" || view.kind === "draft"}
            onClick={() => {
              setDraftAgain(null);
              go({ kind: "drafts" });
            }}
            icon={<Pencil />}
            label="Check a draft"
            hint="Its claims against your papers"
          />
        </ul>

        <div className="sectionHead">
          <h2>Folders</h2>
          <button
            className="iconButton"
            onClick={() => newFolder()}
            aria-label="New folder"
            title="New folder"
          >
            <Plus />
          </button>
        </div>
        <FolderTree
          folders={folders}
          parentId={null}
          selected={view.kind === "folder" ? view.id : null}
          // Clicking the open folder again closes it, back to All papers.
          onSelect={(id) => go(view.kind === "folder" && view.id === id ? { kind: "all" } : { kind: "folder", id })}
          onNewSubfolder={newFolder}
          onDropPapers={(ids, folderId) => void movePapers(ids, folderId)}
        />
        {loaded && !loadFailed && !folders.length && <p className="sidebarHint">No folders yet. Make one to keep the papers on a topic together.</p>}
        {(account?.user || account?.available) && (
          <TeamList
            teams={teams}
            selected={view.kind === "teamFolder" ? view.id : null}
            paperDrag={PAPER_DRAG}
            onSelect={(id) => go({ kind: "teamFolder", id })}
            onPopup={openTeamPopup}
          />
        )}

        <div className="sidebarFoot">
          <CreditMeter />
          <button className="navLink" onClick={() => newFolder()}>
            <FolderIcon />
            New folder
          </button>
          <button
            className="navLink"
            onClick={() => {
              if (view.kind !== "all") go({ kind: "all" });
              setDrawer(null);
              setTour("open");
            }}
          >
            <HelpIcon />
            Show the tour
          </button>
          {account?.owner !== false && (
            <button
              className="navLink"
              onClick={() => {
                setDrawer(null);
                setModelOpen(true);
              }}
            >
              <ChipIcon />
              AI model
            </button>
          )}
          {canConnect && (
            <button
              className="navLink"
              onClick={() => {
                setDrawer(null);
                setConnectOpen(true);
              }}
            >
              <SyncIcon />
              Obsidian and Notion
              {connections.some((each) => each.problem) && <span className="navProblem">Needs attention</span>}
            </button>
          )}
          <ThemePicker />
          <AccountButton />
        </div>
      </aside>

      {view.kind === "teamFolder" &&
        (openTeam && openTeamFolder ? (
          <TeamFolderView
            key={`${view.id}${view.lists ? "-lists" : ""}`}
            team={openTeam}
            folder={openTeamFolder}
            view={view.lists ? "lists" : undefined}
            notesOf={view.notes}
            onOpenList={(list, id) => go({ kind: list === "review" ? "teamReview" : "teamMap", id })}
            onPopup={openTeamPopup}
            onChanged={() => void loadTeams()}
            onDeleted={() => {
              void loadTeams();
              go({ kind: "all" });
            }}
          />
        ) : (
          <section className="libraryMain">
            <p className="emptyState small" role="status">
              {loaded ? "This team folder is not there, or you are no longer in its team." : "Loading the folder…"}
            </p>
          </section>
        ))}

      {view.kind === "teamReview" && (
        <section className="libraryMain">
          <TeamReviewDetail
            key={view.id}
            reviewId={view.id}
            onFolder={(id) => go({ kind: "teamFolder", id, lists: true })}
            onLibraryChanged={() => {
              void reload();
              void loadTeams();
            }}
          />
        </section>
      )}
      {view.kind === "teamMap" && (
        <section className="libraryMain">
          <TeamMapDetail key={view.id} mapId={view.id} onFolder={(id) => go({ kind: "teamFolder", id, lists: true })} onChanged={() => void reload()} />
        </section>
      )}

      {view.kind === "websites" && (
        <section className="libraryMain" aria-labelledby="library-heading">
          <header className="pageHeader">
            <h1 id="library-heading">
              Websites {known && <span className="headingCount">{linksHere.length}</span>}
            </h1>
            <span className="headerSpacer" />
            <button className="button primary" onClick={() => addWebsite()}>
              <Plus /> Add website
            </button>
          </header>
          {links.length > 0 && (
            <div className="listToolbar">
              <label className="searchField">
                <Search />
                <span className="visuallyHidden">Search websites</span>
                <input
                  type="search"
                  placeholder="Search titles, notes or linked papers"
                  value={query}
                  onChange={(event) => typeQuery(event.target.value)}
                />
              </label>
              {busy && (
                <span className="status" role="status">
                  {busy}
                </span>
              )}
              {error && (
                <span className="error" role="alert">
                  {error}
                </span>
              )}
            </div>
          )}
          {linksHere.length > 0 ? (
            linkList
          ) : !loaded ? (
            <p className="emptyState small" role="status">
              Loading your websites…
            </p>
          ) : loadFailed ? (
            <p className="emptyState small" role="alert">
              Couldn’t reach the IntuitRead server. Check your connection, then reload the page.
            </p>
          ) : links.length ? (
            <p className="emptyState small" role="status">
              No website matches “{query}”.
            </p>
          ) : (
            <div className="emptyState">
              <h2>No websites yet</h2>
              <p>
                Save a blog post, course or project page to the folder for its topic. IntuitRead fills in the title and lists the
                papers the page links to, so you can add them too.
              </p>
              <button className="button" onClick={() => addWebsite()}>
                <GlobeIcon /> Add website
              </button>
            </div>
          )}
        </section>
      )}

      {view.kind === "maps" && (
        <section className="libraryMain">
          <ReadingMapsHome
            maps={maps}
            initialTopic={view.topic}
            onOpen={(id) => go({ kind: "map", id })}
            onOpenFolder={(id) => go({ kind: "folder", id })}
            onChanged={load}
            onSaved={async (id) => {
              await load();
              void refreshPaperTitles();
              go({ kind: "map", id });
            }}
          />
        </section>
      )}
      {view.kind === "map" && (
        <section className="libraryMain">
          <ReadingMapDetail
            key={view.id}
            mapId={view.id}
            onBack={() => go({ kind: "maps" })}
            onShare={canShare ? (map) => openTeamPopup({ kind: "shareList", list: "map", id: map.id }) : undefined}
            onChanged={() => void load()}
            onDeleted={async () => {
              await load();
              go({ kind: "maps" });
            }}
          />
        </section>
      )}

      {view.kind === "reviews" && (
        <section className="libraryMain">
          <ReviewsHome
            key={reviewDraft ? JSON.stringify(reviewDraft) : "new"}
            prefill={reviewDraft}
            onOpen={(id) => {
              setReviewDraft(null);
              go({ kind: "review", id });
            }}
          />
        </section>
      )}
      {view.kind === "review" && (
        <section className="libraryMain">
          <ReviewDetail
            key={view.id}
            reviewId={view.id}
            onBack={() => go({ kind: "reviews" })}
            onRunAgain={(request) => {
              setReviewDraft(request);
              go({ kind: "reviews" });
            }}
            onDeleted={() => go({ kind: "reviews" })}
            onLibraryChanged={reload}
            onShare={canShare ? () => openTeamPopup({ kind: "shareList", list: "review", id: view.id }) : undefined}
          />
        </section>
      )}

      {view.kind === "notebooks" && (
        <section className="libraryMain">
          <NotebooksHome />
        </section>
      )}
      {view.kind === "drafts" && (
        <section className="libraryMain">
          <DraftChecksHome
            key={draftAgain ? "again" : "new"}
            prefill={draftAgain}
            folders={options}
            paperCount={loaded ? papers.length : null}
            onOpen={(id) => {
              setDraftAgain(null);
              go({ kind: "draft", id });
            }}
          />
        </section>
      )}
      {view.kind === "draft" && (
        <section className="libraryMain">
          <DraftCheckDetail
            key={view.id}
            checkId={view.id}
            claim={view.claim}
            folderName={(id) => folders.find((folder) => folder.id === id)?.name}
            onBack={() => go({ kind: "drafts" })}
            onCheckAgain={(request) => {
              setDraftAgain(request);
              go({ kind: "drafts" });
            }}
            onDeleted={() => go({ kind: "drafts" })}
          />
        </section>
      )}

      {showsPapers && (
        <WithListChat
          open={asking}
          label="Ask this folder"
          chat={
            view.kind === "folder" && (
              <ListChat
                key={view.id}
                path={`folders/${view.id}`}
                open={asking}
                papers={folderPapers}
                intro={
                  folderPapers.length
                    ? `Ask one question of ${folderPapers.length === 1 ? "the paper" : `all ${folderPapers.length} papers`} in this folder, and of your notes and highlights in them. Every claim links to its passage.`
                    : "This folder has no papers yet. Once it does, you can ask about them here."
                }
                sees="Looks inside every paper here, and in your notes."
                starters={folderPapers.length ? FOLDER_STARTERS : []}
                passagesBack={`folder=${view.id}&ask=1`}
                onShowPaper={(id) => router.push(`/papers/${id}?${new URLSearchParams({ back: `folder=${view.id}&ask=1` })}`)}
                onAdded={() => void load()}
                onChanged={reload}
                onClose={() => setAsking(false)}
              />
            )
          }
        >
        <section
          className={`libraryMain ${dragging ? "dragging" : ""} ${selection.ids.size ? "hasSelection" : ""}`}
          aria-labelledby="library-heading"
          {...selection.areaProps}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            setDragging(false);
            void uploadFiles(event.dataTransfer.files);
          }}
        >
          <header className="pageHeader">
            {renaming && view.kind === "folder" ? (
              <InlineInput
                label="Folder name"
                initial={heading}
                onCancel={() => setRenaming(false)}
                onSubmit={(name) => {
                  setRenaming(false);
                  void run("Renaming…", () => client.renameFolder(view.id, name));
                }}
              />
            ) : (
              <h1 id="library-heading">
                {heading} {known && <span className="headingCount">{visible.length}</span>}
              </h1>
            )}
            {view.kind === "folder" && !renaming && (
              <Menu
                label="Folder actions"
                buttonClassName="iconButton"
                button={<More />}
                items={[
                  { label: "Rename", icon: <Pencil />, onSelect: () => setRenaming(true) },
                  {
                    label: "Research question…",
                    hint: "What you want to find out with its papers",
                    icon: <BookIcon />,
                    onSelect: () => setTopicOpen(true),
                  },
                  { label: "New folder inside", icon: <Plus />, onSelect: () => newFolder(view.id) },
                  ...(canShare
                    ? [
                        {
                          label: "Share with team…",
                          hint: "Puts its papers in a team folder",
                          icon: <PeopleIcon />,
                          disabled: !folderPapers.length,
                          onSelect: () => shareWithTeam(folderPapers.map((p) => p.id), heading),
                        },
                      ]
                    : []),
                  "divider",
                  {
                    label: "Delete folder",
                    hint: "Its papers and websites move up a level",
                    danger: true,
                    onSelect: () =>
                      void run("Deleting folder…", async () => {
                        await client.deleteFolder(view.id);
                        go({ kind: "all" });
                      }),
                  },
                ]}
              />
            )}
            <span className="headerSpacer" />
            {view.kind === "folder" && !renaming && (
              <Menu
                label="Export"
                align="end"
                disabled={!canExport}
                title={canExport ? undefined : "This folder is empty"}
                button={
                  <>
                    <Download /> Export <ChevronDown />
                  </>
                }
                items={[
                  {
                    label: "Reference list",
                    hint: "In any style, or as BibTeX, RIS or CSV",
                    icon: <QuoteIcon />,
                    disabled: !folderPapers.length,
                    onSelect: () => setReferences({ name: heading, ids: folderPapers.map((p) => p.id) }),
                  },
                  "divider",
                  {
                    label: "Notes for Obsidian",
                    hint: "A .zip: unzip it into your vault",
                    onSelect: () => void (window.location.href = folderExportUrl(view.id, "obsidian")),
                  },
                  {
                    label: "Notes for Notion",
                    hint: "A .zip: in Notion, type /zip on a page",
                    onSelect: () => void (window.location.href = folderExportUrl(view.id, "notion")),
                  },
                  ...(canConnect
                    ? [
                        {
                          label: "Connect Obsidian or Notion",
                          hint: "Notes stay up to date by themselves",
                          icon: <SyncIcon />,
                          onSelect: () => setConnectOpen(true),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            {canAsk && <AskButton label="Ask this folder" open={asking} onToggle={() => setAsking(!asking)} />}
            {view.kind !== "folder" && <PastChanges onUndone={reload} />}
            <span data-tour="add-paper">
              <Menu
                label="Add a paper or website"
                buttonClassName="button primary"
                align="end"
                button={
                  <>
                    <Plus /> Add <ChevronDown />
                  </>
                }
                items={[
                  {
                    label: "Upload PDF",
                    hint: "Or drop PDFs anywhere on this page",
                    icon: <Upload />,
                    onSelect: () => fileInput.current?.click(),
                  },
                  {
                    label: "From arXiv, DOI or link",
                    hint: "Fetches the PDF and its details",
                    icon: <DocIcon />,
                    onSelect: () => {
                      setError(null);
                      setAdding("link");
                    },
                  },
                  {
                    label: "Import from Zotero",
                    hint: "A collection or your whole library",
                    icon: <Download />,
                    onSelect: () => setAdding("zotero"),
                  },
                  "divider",
                  {
                    label: "Website link",
                    hint: "A blog post, course or other page on the topic",
                    icon: <GlobeIcon />,
                    onSelect: () => addWebsite(),
                  },
                ]}
              />
            </span>
            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) void uploadFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </header>

          {adding === "link" && (
            <form
              className="addPanel"
              aria-label="Add from a link"
              onSubmit={(event) => {
                event.preventDefault();
                if (!link.trim()) return;
                void run("Importing…", async () => {
                  const wanted = link.trim();
                  const added = await client.importLink(wanted, targetFolder);
                  fetchPdfAhead(added.id);
                  if (added.details_pending) awaitDetails(added.id);
                  setDuplicates(
                    added.already_in_library
                      ? [{ paper: added, addAnyway: () => client.importLink(wanted, targetFolder, { allow_duplicate: true }) }]
                      : [],
                  );
                  setJustAdded(added.already_in_library ? [] : [added]);
                  setLink("");
                  setAdding(null);
                });
              }}
            >
              <label htmlFor="import-link">Add from arXiv, DOI or PDF link</label>
              <div className="addPanelRow">
                <input
                  id="import-link"
                  autoFocus
                  value={link}
                  onChange={(event) => setLink(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setAdding(null);
                  }}
                  placeholder="1706.03762, 10.48550/arXiv.1706.03762 or https://…/paper.pdf"
                />
                <button className="button primary" type="submit" disabled={!!busy || !link.trim()}>
                  Add
                </button>
                <button className="button" type="button" onClick={() => setAdding(null)}>
                  Cancel
                </button>
              </div>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              {error && /^https?:\/\//i.test(link.trim()) && (
                <button
                  type="button"
                  className="button small"
                  onClick={() => {
                    setAdding(null);
                    setError(null);
                    addWebsite(link.trim());
                    setLink("");
                  }}
                >
                  Save it as a website instead
                </button>
              )}
              <p className="hint">{targetFolder ? `It goes into ${heading}.` : "It goes to Unfiled."}</p>
            </form>
          )}
          {adding === "zotero" && (
            <ZoteroImport
              onClose={() => setAdding(null)}
              onImported={(folderId) => {
                void load();
                go({ kind: "folder", id: folderId });
              }}
            />
          )}

          {justAdded.length > 0 && !busy && !adding && (
            <section className="duplicateNote" aria-label="Why you saved it">
              <span role="status">
                Added{" "}
                <strong>
                  {justAdded.length === 1 ? (
                    <MathText text={papers.find((p) => p.id === justAdded[0].id)?.title ?? justAdded[0].title} />
                  ) : (
                    paperCount(justAdded.length)
                  )}
                </strong>
                . Why did you save {justAdded.length === 1 ? "it" : "them"}?
              </span>
              <WhySavedForm
                key={justAdded[0].id}
                label={`Why you saved ${justAdded.length === 1 ? "it" : "them"}`}
                cancelLabel="Skip"
                onSave={(note) => saveWhy(justAdded.map((p) => p.id), note)}
                onClose={() => setJustAdded([])}
              />
            </section>
          )}

          {duplicates.map(({ paper, addAnyway }) => (
            <p key={paper.id} className="duplicateNote" role="status">
              <span>
                <strong>
                  <MathText text={paper.title} />
                </strong>{" "}
                is already in your library, in {folderName(paper.folder_id)}, so it was not added again.
              </span>
              <Link className="button small" href={`/papers/${paper.id}`}>
                Open it
              </Link>
              <button
                className="textButton"
                disabled={busy !== null}
                onClick={() =>
                  void run("Adding a second copy…", async () => {
                    await addAnyway();
                    setDuplicates((all) => all.filter((d) => d.paper.id !== paper.id));
                  })
                }
              >
                Add a second copy
              </button>
              <button
                className="iconButton small"
                aria-label="Dismiss"
                onClick={() => setDuplicates((all) => all.filter((d) => d.paper.id !== paper.id))}
              >
                <Close />
              </button>
            </p>
          ))}

          {view.kind === "all" && !query && !adding && (
            <DuplicatePapers
              groups={copies}
              folderName={folderName}
              onMerged={async () => {
                await load();
                void refreshPaperTitles();
              }}
            />
          )}

          {(view.kind === "all" || view.kind === "folder") && !query && !adding && (
            <OftenCitedPapers
              key={view.kind === "folder" ? view.id : "all"}
              folderId={view.kind === "folder" ? view.id : null}
              papers={papers}
              onAdded={() => void load()}
            />
          )}

          {(view.kind === "all" || view.kind === "folder") && !query && !adding && (
            <LibraryCode
              key={`code ${view.kind === "folder" ? view.id : "all"}`}
              folderId={view.kind === "folder" ? view.id : null}
              papers={papers}
            />
          )}

          {view.kind === "all" && resume && !query && !adding && (
            <Link className="resumeCard" href={`/papers/${resume.id}`}>
              <span className="resumeIcon" aria-hidden>
                <DocIcon />
              </span>
              <span className="resumeText">
                <span className="resumeLabel">Continue reading</span>
                <span className="resumeTitle">
                  <MathText text={resume.title} />
                </span>
                <span className="resumeMeta">
                  {resume.last_page ? `Page ${resume.last_page} of ${resume.page_count}` : `${resume.page_count} pages`}
                  {resume.last_opened_at && ` · opened ${relativeDay(resume.last_opened_at)}`}
                </span>
              </span>
              <span className="resumeAction">
                Resume <ArrowRight />
              </span>
            </Link>
          )}

          {view.kind === "folder" && !adding && (folderMap || visible.length >= 2) && (
            <p className="mapLink">
              {folderMap ? (
                <>
                  <span>
                    <RouteIcon /> Reading map: {folderMap.papers.filter((p) => p.reading_status === "read").length} of{" "}
                    {folderMap.papers.length} read{sort === "map" ? ", listed in reading order" : ""}
                  </span>
                  <button className="textButton" onClick={() => go({ kind: "map", id: folderMap.id })}>
                    Open map
                  </button>
                </>
              ) : (
                <>
                  <span>Reading these in order?</span>
                  <button className="textButton" disabled={busy !== null || !!query || !!statusFilter} onClick={() => void saveFolderAsMap()}>
                    Save as a reading map
                  </button>
                  <span className="hint">Keeps this order and tracks what you&apos;ve read. Reorder it any time.</span>
                </>
              )}
            </p>
          )}

          <div className="listToolbar">
            <label className="searchField">
              <Search />
              <span className="visuallyHidden">Search papers and the text inside them</span>
              <input
                type="search"
                placeholder="Search titles, authors or inside papers"
                value={query}
                onChange={(event) => typeQuery(event.target.value)}
              />
            </label>
            {query.trim() && visible.length > 0 && insideCount > 0 && (
              // The passages are below the list, which may be long.
              <button
                className="textButton"
                onClick={() => document.getElementById("inside-papers")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                Found inside {paperCount(insideCount)}
              </button>
            )}
            {visible.length > 0 && linksHere.length > 0 && (
              // Below the papers, so say that they are there.
              <button
                className="textButton"
                onClick={() => document.getElementById("web-links")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                {websiteCount(linksHere.length)}
              </button>
            )}
            {busy && (
              <span className="status" role="status">
                {busy}
              </span>
            )}
            {error && adding !== "link" && !(loadFailed && papers.length === 0) && (
              <span className="error" role="alert">
                {error}
              </span>
            )}
            <span className="headerSpacer" />
            <Menu
              label="Filter by status"
              buttonClassName={`button ${statusFilter ? "selected" : ""}`}
              align="end"
              button={
                <>
                  {statusFilter ? READING_STATUS[statusFilter] : "All statuses"} <ChevronDown />
                </>
              }
              items={[
                { label: "All statuses", checked: statusFilter === null, onSelect: () => setStatusFilter(null) },
                ...(Object.keys(READING_STATUS) as ReadingStatus[]).map((status) => ({
                  label: READING_STATUS[status],
                  checked: statusFilter === status,
                  onSelect: () => setStatusFilter(status),
                })),
              ]}
            />
            <Menu
              label="Sort papers"
              buttonClassName="button"
              align="end"
              button={
                <>
                  Sort: {SORTS[sort]} <ChevronDown />
                </>
              }
              items={(Object.keys(SORTS) as SortKey[]).filter((key) => key !== "map" || folderMap).map((key) => ({
                label: SORTS[key],
                checked: sort === key,
                onSelect: () => setSort(key),
              }))}
            />
          </div>

          {!loaded ? (
            <p className="emptyState small" role="status">
              Loading your library…
            </p>
          ) : loadFailed && papers.length === 0 ? (
            <div className="emptyState" role="alert">
              <h2>Couldn’t reach the IntuitRead server</h2>
              <p>Check your connection, then try again.</p>
              <button className="button" onClick={() => void load()}>
                Try again
              </button>
            </div>
          ) : visible.length === 0 ? (
            papers.length === 0 && !linksHere.length ? (
              <div className="emptyState">
                <h2>No papers yet</h2>
                <p>Add one you want to understand. You can also drop PDFs on this page.</p>
                <div className="startActions">
                  <button className="button" onClick={() => fileInput.current?.click()}>
                    <Upload /> Upload PDF
                  </button>
                  <button
                    className="button"
                    onClick={() => {
                      setError(null);
                      setAdding("link");
                    }}
                  >
                    <DocIcon /> arXiv, DOI or link
                  </button>
                  <button className="button" onClick={() => setAdding("zotero")}>
                    <Download /> Import from Zotero
                  </button>
                </div>
                <h2>Don’t have a paper yet?</h2>
                <FeatureLink
                  icon={<Search />}
                  title="Literature review"
                  text="Ask a research question and go through the papers that answer it."
                  onClick={openReviews}
                />
                <FeatureLink
                  icon={<RouteIcon />}
                  title="Reading map"
                  text="Name a topic and get its key papers in the order to read them."
                  onClick={() => go({ kind: "maps" })}
                />
              </div>
            ) : query && (insideCount > 0 || inside.error || linksHere.length > 0) ? null : (
              <p className="emptyState small" role="status">
                {query
                  ? inside.current || query.trim().length < 2
                    ? `Nothing in ${view.kind === "all" ? "your library" : "these papers"} matches “${query}”.`
                    : "Searching inside your papers…"
                  : statusFilter
                    ? `No papers marked ${READING_STATUS[statusFilter].toLowerCase()} here.`
                    : linksHere.length
                      ? "No papers here yet, only websites."
                      : folderGone
                        ? "This folder is no longer there. Its papers are under All papers."
                        : "This folder is empty. Drag papers onto it in the sidebar, or add papers while it is open."}
              </p>
            )
          ) : (
            <table className="paperTable">
              <thead>
                <tr>
                  <th scope="col" className="selectCol">
                    <SelectAll selection={selection} total={visible.length} />
                  </th>
                  <th scope="col">Paper</th>
                  <th scope="col" className="folderCol">
                    Folder
                  </th>
                  <th scope="col" className="statusCol">
                    Status
                  </th>
                  <th scope="col" className="date">
                    Added
                  </th>
                  <th scope="col" className="date openedCol">
                    Last opened
                  </th>
                  <th scope="col" className="actionsCol">
                    <span className="visuallyHidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, rowsDrawn).map((paper) => (
                  <PaperRow
                    key={paper.id}
                    paper={paper}
                    selected={selection.ids.has(paper.id)}
                    folderName={folderName(paper.folder_id)}
                    options={options}
                    canShare={canShare}
                    actions={rowActions}
                  />
                ))}
              </tbody>
            </table>
          )}
          {linksHere.length > 0 && (
            <section id="web-links" className="webLinksSection" aria-labelledby="web-links-heading">
              <h2 id="web-links-heading">Websites</h2>
              {linkList}
            </section>
          )}
          <InsidePapers search={inside} query={query} scope={scope} papers={papers} libraryQuery={libraryQuery.toString()} />
          {selection.box && <div className="selectionBox" style={selection.box} aria-hidden />}
          <SelectionBar
            selection={selection}
            options={options}
            disabled={busy !== null}
            onMove={(folderId) => void movePapers([...selection.ids], folderId)}
            onMoveToNew={() => newFolder(null, [...selection.ids])}
            onShare={canShare ? () => shareWithTeam([...selection.ids]) : undefined}
            onCite={() => setReferences({ name: paperCount(selection.ids.size), ids: [...selection.ids] })}
            onExportNotes={() => void run("Exporting notes…", () => exportNotes(papers.filter((paper) => selection.ids.has(paper.id))))}
            onStatus={(status) =>
              void runForEach([...selection.ids], `Updating ${paperCount(selection.ids.size)}…`, "updated", (id) =>
                client.updatePaper(id, { reading_status: status }),
              )
            }
            onDelete={() => {
              selection.setConfirming(false);
              void runForEach([...selection.ids], `Deleting ${paperCount(selection.ids.size)}…`, "deleted", (id) =>
                client.deletePaper(id),
              );
            }}
          />
        </section>
        </WithListChat>
      )}
      {teamPopup && (
        <TeamPopups popup={teamPopup} teams={teams} onPopup={openTeamPopup} onChanged={loadTeams} onOpenFolder={(id, lists) => go({ kind: "teamFolder", id, lists })} />
      )}
      {topicOpen && folderView && (
        <FolderTopicDialog
          folder={folderView}
          folders={folders}
          onSaved={() => void run("Saving question…", async () => undefined)}
          onClose={() => setTopicOpen(false)}
        />
      )}
      {creatingFolder && (
        <NewFolderDialog
          options={options}
          initialParent={creatingFolder.parent}
          moving={creatingFolder.paperIds.length}
          onCreate={createFolder}
          onClose={() => setCreatingFolder(null)}
        />
      )}
      {linkDraft && (
        <WebLinkDialog
          key={linkDraft.id ?? "new"}
          initial={linkDraft}
          options={options}
          onSave={saveLink}
          onClose={() => setLinkDraft(null)}
        />
      )}
      {references && <ReferencesDialog of={references} onChanged={() => void load()} onClose={() => setReferences(null)} />}
      {connectOpen && <ConnectionsDialog connections={connections} onChanged={setConnections} onClose={() => setConnectOpen(false)} />}
      {modelOpen && <ModelSettingsDialog onClose={() => setModelOpen(false)} />}
      {showsTour && (
        <Tour
          id="library"
          steps={LIBRARY_TOUR}
          onStep={showForTour}
          onClose={() => {
            setDrawer(null);
            setTour("closed");
          }}
        />
      )}
    </div>
  );
}

function NavButton({
  active,
  onClick,
  icon,
  label,
  hint,
  count,
  tour,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  /** A second line saying what it is for. */
  hint?: string;
  count?: number;
  /** The first-time guide points at it by this name. */
  tour?: string;
}) {
  return (
    <li data-tour={tour}>
      <button className={`${active ? "active" : ""} ${hint ? "hinted" : ""}`} aria-current={active ? "page" : undefined} onClick={onClick}>
        {icon}
        <span className="navLabel">
          {label}
          {hint && <span className="navHint">{hint}</span>}
        </span>
        {count !== undefined && <span className="count">{count}</span>}
      </button>
    </li>
  );
}

const STATUS_ORDER: ReadingStatus[] = ["not_started", "in_progress", "read"];

function StatusBadge({ status }: { status: ReadingStatus }) {
  return (
    <span className={`statusBadge status-${status}`}>
      <span className="statusDot" aria-hidden />
      {READING_STATUS[status]}
    </span>
  );
}

const PAPER_DRAG = "text/x-paper";
/** The choice in a paper's folder list that makes a folder; real choices are folder IDs. */
const NEW_FOLDER = "new";

/** Dragging several papers shows how many are being carried, not just the row under the pointer. */
function startPaperDrag(event: React.DragEvent, ids: string[]) {
  event.dataTransfer.setData(PAPER_DRAG, ids.join("\n"));
  if (ids.length < 2) return;
  const label = document.createElement("div");
  label.className = "dragCount";
  label.textContent = paperCount(ids.length);
  document.body.append(label);
  event.dataTransfer.setDragImage(label, -10, -10);
  setTimeout(() => label.remove(), 0);
}

/** What can be done to one paper from its row. */
interface RowActions {
  toggle: (id: string) => void;
  /** Dragging a selected row carries the whole selection. */
  drag: (event: React.DragEvent, id: string) => void;
  move: (id: string, folderId: string | null) => void;
  /** Make a folder, then move the paper into it. */
  moveToNew: (id: string) => void;
  /** Open it in its own window. */
  window: (id: string) => void;
  /** Show its reference, to copy or save. */
  cite: (id: string, title: string) => void;
  /** Save why the paper was saved. */
  why: (id: string, note: string) => Promise<unknown>;
  /** Put it in a team folder. */
  share: (id: string) => void;
  status: (id: string, status: ReadingStatus) => void;
  remove: (id: string) => void;
}

/** Drawn again only when something about this paper changes: a library can have hundreds. */
const PaperRow = memo(function PaperRow({
  paper,
  selected,
  folderName,
  options,
  canShare,
  actions,
}: {
  paper: PaperSummary;
  selected: boolean;
  folderName: string;
  options: Array<{ folder: Folder; depth: number }>;
  /** False where there can be no teams. */
  canShare: boolean;
  actions: React.RefObject<RowActions | null>;
}) {
  const [mode, setMode] = useState<"move" | "why" | "delete" | null>(null);
  return (
    // A selected row can be dragged from anywhere. Otherwise only its title drags, and the rest of
    // the row starts a selection.
    <tr
      data-paper-id={paper.id}
      className={selected ? "selected" : ""}
      draggable={selected}
      onDragStart={(event) => actions.current?.drag(event, paper.id)}
    >
      <td className="selectCol">
        {/* The cell handles the pointer, so a drag can run down the column; this handles the keyboard. */}
        <input type="checkbox" aria-label={`Select ${paper.title}`} checked={selected} onChange={() => actions.current?.toggle(paper.id)} />
      </td>
      <td className="titleCell">
        <Link
          className="paperTitle"
          href={`/papers/${paper.id}`}
          onMouseEnter={() => readyPaper(paper.id, paper.last_page ?? 1)}
          onFocus={() => readyPaper(paper.id, paper.last_page ?? 1)}
        >
          <MathText text={paper.title} />
        </Link>
        <span className="authors">
          {authorLine(paper.authors, paper.year)}
          {paper.venue && <span className="venue">{paper.venue}</span>}
        </span>
        {mode === "why" ? (
          <WhySavedForm label={`Why you saved ${paper.title}`} initial={paper.saved_note} autoFocus onSave={async (note) => actions.current?.why(paper.id, note)} onClose={() => setMode(null)} />
        ) : (
          paper.saved_note && (
            <span className="savedNote" title={paper.saved_note}>
              {paper.saved_note}
            </span>
          )
        )}
        {paper.summary_start && <MySummary paper={paper} />}
      </td>
      <td className="folderCol">
        {mode === "move" ? (
          <label>
            <span className="visuallyHidden">Folder for {paper.title}</span>
            <select
              autoFocus
              value={paper.folder_id ?? ""}
              onBlur={() => setMode(null)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setMode(null);
              }}
              onChange={(event) => {
                setMode(null);
                if (event.target.value === NEW_FOLDER) actions.current?.moveToNew(paper.id);
                else actions.current?.move(paper.id, event.target.value || null);
              }}
            >
              <option value="">Unfiled</option>
              {options.map(({ folder, depth }) => (
                <option key={folder.id} value={folder.id}>
                  {"\u2003".repeat(depth)}
                  {folder.name}
                </option>
              ))}
              <option value={NEW_FOLDER}>New folder…</option>
            </select>
          </label>
        ) : (
          <span className={paper.folder_id ? "" : "muted"}>{folderName}</span>
        )}
      </td>
      <td className="statusCol">
        <StatusBadge status={paper.reading_status} />
      </td>
      <td className="date">
        <AddedAt at={paper.created_at} />
      </td>
      <td className="date openedCol">{paper.last_opened_at ? DATE_FORMAT.format(new Date(paper.last_opened_at)) : "—"}</td>
      <td className="actionsCol">
        {mode === "delete" ? (
          <span className="confirm" role="group" aria-label="Delete this paper and its notes?">
            <span>Delete with its notes?</span>
            <button className="button small danger" autoFocus onClick={() => actions.current?.remove(paper.id)}>
              Delete
            </button>
            <button className="button small" onClick={() => setMode(null)}>
              Cancel
            </button>
          </span>
        ) : (
          <Menu
            label={`Actions for ${paper.title}`}
            buttonClassName="iconButton small"
            button={<More />}
            align="end"
            items={[
              ...(canOpenWindows()
                ? [{ label: "Open in its own window", hint: "To read beside another paper", onSelect: () => actions.current?.window(paper.id) }, "divider" as const]
                : []),
              { label: "Move to folder…", onSelect: () => setMode("move") },
              { label: paper.saved_note ? "Edit why I saved it…" : "Add why I saved it…", onSelect: () => setMode("why") },
              ...(canShare ? [{ label: "Share with team…", onSelect: () => actions.current?.share(paper.id) }] : []),
              "divider",
              { label: "Cite…", hint: "Copy its reference, or save BibTeX or RIS", onSelect: () => actions.current?.cite(paper.id, paper.title) },
              { label: "Export notes as Markdown", onSelect: () => void (window.location.href = exportUrl(paper.id)) },
              "divider",
              ...STATUS_ORDER.map((status) => ({
                label: `Mark ${READING_STATUS[status].toLowerCase()}`,
                checked: paper.reading_status === status,
                onSelect: () => actions.current?.status(paper.id, status),
              })),
              "divider",
              { label: "Delete paper", danger: true, onSelect: () => setMode("delete") },
            ]}
          />
        )}
      </td>
    </tr>
  );
});

function FolderTree({
  folders,
  parentId,
  selected,
  onSelect,
  onNewSubfolder,
  onDropPapers,
}: {
  folders: Folder[];
  parentId: string | null;
  selected: string | null;
  onSelect: (id: string) => void;
  onNewSubfolder: (id: string) => void;
  onDropPapers: (paperIds: string[], folderId: string) => void;
}) {
  const children = folders.filter((f) => f.parent_id === parentId).sort((a, b) => a.name.localeCompare(b.name));
  const [over, setOver] = useState<string | null>(null);
  if (!children.length) return null;
  return (
    <ul className="navList folderTree">
      {children.map((folder) => (
        <li key={folder.id} className="folderRow">
          <button
            className={`${selected === folder.id ? "active" : ""} ${over === folder.id ? "dropTarget" : ""}`}
            aria-current={selected === folder.id ? "page" : undefined}
            title={selected === folder.id ? "Click again to close this folder" : undefined}
            onClick={() => onSelect(folder.id)}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(PAPER_DRAG)) {
                event.preventDefault();
                setOver(folder.id);
              }
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(event) => {
              const ids = event.dataTransfer.getData(PAPER_DRAG).split("\n").filter(Boolean);
              setOver(null);
              if (ids.length) onDropPapers(ids, folder.id);
            }}
          >
            <FolderIcon />
            <span className="navLabel">{folder.name}</span>
          </button>
          <button
            className="iconButton small rowAdd"
            aria-label={`New folder inside ${folder.name}`}
            title="New folder inside"
            onClick={() => onNewSubfolder(folder.id)}
          >
            <Plus />
          </button>
          <FolderTree
            folders={folders}
            parentId={folder.id}
            selected={selected}
            onSelect={onSelect}
            onNewSubfolder={onNewSubfolder}
            onDropPapers={onDropPapers}
          />
        </li>
      ))}
    </ul>
  );
}

function relativeDay(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return DATE_FORMAT.format(new Date(iso));
}

function descendants(folders: Folder[], id: string): string[] {
  const direct = folders.filter((f) => f.parent_id === id).map((f) => f.id);
  return direct.flatMap((child) => [child, ...descendants(folders, child)]);
}

function folderOptions(folders: Folder[], parentId: string | null = null, depth = 0) {
  return folders
    .filter((f) => f.parent_id === parentId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((folder): Array<{ folder: Folder; depth: number }> => [
      { folder, depth },
      ...folderOptions(folders, folder.id, depth + 1),
    ]);
}
