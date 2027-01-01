"use client";

import Link from "next/link";
import { openFeedback } from "@/lib/feedback";
import { forgetHandedDraft, handedDraft } from "@/lib/notebook-draft";
import { changeNotebook, folders as folderStore, libraryPapers, notebooks, startNotebook } from "@/lib/notebook-store";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { fetchPdfAhead, loadViewerAhead, whenIdle } from "@/lib/ahead";
import {
  client,
  type Account,
  type Connection,
  folderExportUrl,
  READING_STATUS,
  type DraftCheckRequest,
  type DuplicateGroup,
  type Folder,
  type NotebookSummary,
  type Paper,
  type PaperSummary,
  type ReviewRequest,
  type ReadingStatus,
  type SearchScope,
  type Team,
  type WebLink,
} from "@/lib/api";
import { useAccount } from "@/lib/account";
import { folderPath, researchOf } from "@/lib/folder-path";
import { relativeDay } from "@/lib/format";
import { holds, isPlace, leftLibraryAt, viewFromParams, viewToQuery, workspaceOf, type LibraryTab, type Place, type View } from "@/lib/library-view";
import { keepSame, rowsToReach, useGrowingList } from "@/lib/growing-list";
import { laterComponent, loadTheRest } from "@/lib/later";
import { libraryItems, type SortKey } from "@/lib/library-items";
import { setLibraryLayout, useLibraryLayout, type LibraryLayout } from "@/lib/library-layout";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { recentItems } from "@/lib/recent-items";
import { tourSeen } from "@/lib/tour";
import { useOnReturn } from "@/lib/use-on-return";
import { leftPlace, scrollWhenReady, takeLibraryScroll } from "@/lib/workspace";
import { BLOCKED, openPaperWindow } from "@/lib/windows";
import { matchesWebLink } from "@/lib/web-links";
import {
  ArrowRight,
  BookIcon,
  ChevronDown,
  ChevronRight,
  ChipIcon,
  ColumnsIcon,
  Close,
  DocIcon,
  Download,
  FolderIcon,
  GlobeIcon,
  GridIcon,
  ListIcon,
  FeedbackIcon,
  HelpIcon,
  MenuIcon,
  More,
  PeopleIcon,
  Pencil,
  Plus,
  QuoteIcon,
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
import { LibraryColumns } from "./library-columns";
import { LibraryCode } from "./library-code";
import { OftenCitedPapers } from "./often-cited";
import { WorkspaceTabs } from "./open-tabs";
import { FeatureLink } from "./feature-link";
import { FolderNotebooks, NOTEBOOK_DRAG, notebooksIn } from "./folder-notebooks";
import { InsidePapers, useInsideSearch } from "./inside-papers";
import { ThemePicker } from "./theme-picker";
import { InlineInput } from "./inline-controls";
import type { ReferencesOf } from "./references-dialog";
import { FolderTopicDialog } from "./research-topic";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { NewFolderDialog } from "./new-folder-dialog";
import type { TeamPopup } from "./team-dialogs";
import { TeamFolderView, TeamList } from "./team-folder";
import { PAPER_DRAG, PaperCard, PaperRow, startPaperDrag, useDrop, type Drops, type RowActions } from "./paper-list";
import { paperCount, SelectAll, SelectionBar, usePaperSelection } from "./paper-selection";
import { exportNotes } from "@/lib/export-notes";
import { AskButton, ListChat, WithListChat } from "./list-chat";
import { PastChanges } from "./past-changes";
import { RecentList } from "./recent-list";
import { LIBRARY_TOUR, Tour } from "./tour";
import { WhySavedForm } from "./why-saved";
import { DeleteFolderDialog, PlaceTabs, QuestionBar, SearchField, WorkspaceList } from "./workspaces";
import { LINK_DRAG, WebLinkDialog, WebsiteCard, WebsiteRow, type LinkActions, type WebLinkDraft } from "./web-links";

// Not on screen when the page opens, so the page doesn't wait for their code.
const TeamReviewDetail = laterComponent(() => import("./team-lists").then((code) => code.TeamReviewDetail));
const TeamPopups = laterComponent(() => import("./team-dialogs").then((code) => code.TeamPopups));
const DraftCheckDetail = laterComponent(() => import("./draft-check").then((code) => code.DraftCheckDetail));
const DraftChecksHome = laterComponent(() => import("./draft-check").then((code) => code.DraftChecksHome));
const ReviewDetail = laterComponent(() => import("./literature-review").then((code) => code.ReviewDetail));
const ReviewsHome = laterComponent(() => import("./literature-review").then((code) => code.ReviewsHome));
const NotebooksHome = laterComponent(() => import("./notebooks-home").then((code) => code.NotebooksHome));
const ZoteroImport = laterComponent(() => import("./zotero-import").then((code) => code.ZoteroImport));
const ReferencesDialog = laterComponent(() => import("./references-dialog").then((code) => code.ReferencesDialog));
const ConnectionsDialog = laterComponent(() => import("./connections-dialog").then((code) => code.ConnectionsDialog));
const ModelSettingsDialog = laterComponent(() => import("./model-settings").then((code) => code.ModelSettingsDialog));

const SORTS: Record<SortKey, string> = {
  opened: "Last opened",
  added: "Date added",
  title: "Title",
  year: "Year",
};

const LAYOUTS: Array<[LibraryLayout, string, React.ReactNode]> = [
  ["list", "List", <ListIcon key="list" />],
  ["grid", "Grid", <GridIcon key="grid" />],
  ["columns", "Columns", <ColumnsIcon key="columns" />],
];

/** A paper that was not added as the library has it, and how to add it all the same: with a copy of its own where it is for another research. */
function owned(paper: PaperSummary, folderId: string | null, folders: Folder[], addAgain: () => Promise<unknown>) {
  const apart = !!folderId && !!paper.folder_id && researchOf(folders, paper.folder_id) !== researchOf(folders, folderId);
  return { paper, apart, addAnyway: apart ? () => client.copyPaper(paper.id, folderId) : addAgain };
}

const FOLDER_STARTERS = [
  "What do these papers agree on, and where do they disagree?",
  "What method does each paper use, and what does it assume?",
  "What limitations do the authors admit to?",
];

const NO_NOTEBOOKS: NotebookSummary[] = [];

interface Seen {
  user: string | undefined;
  folders: Folder[];
  papers: PaperSummary[];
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
  const view = useMemo(() => viewFromParams(params), [params]);
  const place = useMemo(() => (isPlace(view) ? view : null), [view]);
  const account = useAccount();
  // Coming back from a paper, the lists are shown as they were while they are read again.
  const [before] = useState(() => lastSeen(account));
  const [folders, setFolders] = useState<Folder[]>(before?.folders ?? []);
  const [papers, setPapers] = useState<PaperSummary[]>(before?.papers ?? []);
  const [links, setLinks] = useState<WebLink[]>(before?.links ?? []);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamPopup, setTeamPopup] = useState<TeamPopup | null>(null);
  // The website popup: adding one, or changing the one with an id.
  const [linkDraft, setLinkDraft] = useState<WebLinkDraft | null>(null);
  // The search is kept in the address, so that coming back from a paper finds it again.
  const [query, setQueryState] = useState(() => params.get("q") ?? "");
  const addressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The folder around the open one that a search looks in instead. */
  const [reach, setReach] = useState(() => params.get("in"));
  function searchIn(id: string) {
    const next = view.kind === "folder" && view.id !== id ? id : null;
    setReach(next);
    const address = new URLSearchParams(window.location.search);
    if (next) address.set("in", next);
    else address.delete("in");
    window.history.replaceState(null, "", `/?${address}`);
  }
  const layout = useLibraryLayout();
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
    const onBack = () => {
      const address = new URLSearchParams(window.location.search);
      setQuery(address.get("q") ?? "");
      setReach(address.get("in"));
    };
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      if (addressTimer.current) clearTimeout(addressTimer.current);
    };
  }, [setQuery]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(before !== null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [sort, setSort] = useState<SortKey>("opened");
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // The new-folder popup: where the folder starts out, and the papers to move into it.
  const [creatingFolder, setCreatingFolder] = useState<{ parent: string | null; paperIds: string[]; workspace?: boolean } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [topicOpen, setTopicOpen] = useState(false);
  const [deletingFolder, setDeletingFolder] = useState(false);
  const [adding, setAdding] = useState<"link" | "zotero" | null>(null);
  const [link, setLink] = useState("");
  // Papers just added that the library already had, and how to add each again all the same.
  const [duplicates, setDuplicates] = useState<Array<{ paper: PaperSummary; addAnyway: () => Promise<unknown>; apart: boolean }>>([]);
  // A paper that was just put in another folder too, or was there already.
  const [copied, setCopied] = useState<{ paper: PaperSummary; there: boolean } | null>(null);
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

  const go = useCallback(
    (next: View) => {
      setRenaming(false);
      setQuery("");
      setReach(null);
      setDrawer(null);
      setJustAdded([]);
      const address = viewToQuery(next);
      router.push(address ? `/?${address}` : "/", { scroll: false });
    },
    [router, setQuery],
  );

  const openTeamPopup = (popup: TeamPopup | null) => {
    setDrawer(null);
    setTeamPopup(popup);
  };
  /** The reviews of the workspace that one is for. */
  const toReviews = (folderId?: string | null) => {
    const id = researchOf(folders, folderId ?? null);
    go(id ? { kind: "folder", id, tab: "reviews" } : { kind: "all", tab: "reviews" });
  };
  const shareWithTeam = (paperIds: string[], name?: string) => openTeamPopup({ kind: "share", paperIds, name });
  function openReviews() {
    setReviewDraft(null);
    go({ kind: "all", tab: "reviews" });
  }
  /** The same workspace or folder, at another tab. */
  const goTab = (tab: LibraryTab) => {
    setReviewDraft(null);
    if (place) go({ ...place, tab });
  };
  const canShare = !!(account?.user || account?.available);
  const openTeam = view.kind === "teamFolder" ? teams.find((t) => t.folders.some((f) => f.id === view.id)) : undefined;
  const openTeamFolder = view.kind === "teamFolder" ? openTeam?.folders.find((f) => f.id === view.id) : undefined;

  const fetchAll = useCallback(async () => {
    const [folderList, paperList, linkList] = await Promise.all([
      client.folders(),
      client.papers(),
      client.webLinks(),
      // All at once, so that the list doesn't move when they come.
      notebooks.refresh().catch(() => undefined),
    ]);
    // Mostly nothing changed since they were last read, and then nothing is drawn again.
    setFolders((now) => keepSame(now, folderList));
    setPapers((now) => keepSame(now, paperList));
    // The tabs over a folder go by the same lists.
    folderStore.set(() => folderList);
    libraryPapers.set(() => paperList as Paper[]);
    setLinks((now) => keepSame(now, linkList));
  }, []);

  useEffect(() => {
    if (loaded && !loadFailed) seen = { user: account?.user?.id, folders, papers, links };
  }, [loaded, loadFailed, account, folders, papers, links]);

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

  // The tour points at a tool in the sidebar, which may be closed.
  const showForTour = useCallback(
    (target: string | undefined) => setDrawer(target === "literature-review" ? "tour" : null),
    [],
  );

  const around = useMemo(() => (view.kind === "folder" ? folderPath(folders, view.id) : []), [folders, view]);
  // What is listed: the page that is open, or while searching a folder around it.
  const wider = query.trim() && around.some(({ id }) => id === reach) ? reach : null;
  const within = useMemo((): Place => (wider ? { kind: "folder", id: wider } : (place ?? { kind: "all" })), [wider, place]);
  /** What is found is papers, notebooks and websites, whichever tab it is looked for in. */
  const tab = query.trim() && place?.tab !== "notebooks" ? "papers" : (place?.tab ?? "papers");

  // Search matches titles, authors, venue and why a paper was saved as you type; no round trip needed.
  const matching = useMemo(() => {
    const here = holds(folders, within);
    let list = papers.filter((p) => here(p.folder_id));
    if (statusFilter) list = list.filter((p) => p.reading_status === statusFilter);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) {
      list = list.filter((p) => {
        const haystack = `${p.title} ${p.authors.join(" ")} ${p.venue ?? ""} ${p.year ?? ""} ${p.saved_note}`.toLowerCase();
        return words.every((word) => haystack.includes(word));
      });
    }
    return list;
  }, [folders, papers, within, statusFilter, query]);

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
    folder_id: within.kind === "folder" ? within.id : undefined,
    unfiled: within.kind === "unfiled" || undefined,
    status: statusFilter ?? undefined,
  };
  const inside = useInsideSearch(query, scope);
  const insideCount = inside.results?.total_papers ?? 0;
  const workspace = useMemo(() => workspaceOf(folders, view), [folders, view]);
  const address = useMemo(() => {
    const params = new URLSearchParams(viewToQuery(view));
    if (query.trim()) params.set("q", query.trim());
    if (wider) params.set("in", wider);
    return params.toString();
  }, [view, query, wider]);
  useEffect(() => {
    if (loaded) leftLibraryAt(address, workspace);
  }, [loaded, address, workspace]);

  // Websites have no reading status, so picking one leaves them out.
  const linksHere = useMemo(() => {
    if (statusFilter) return [];
    const here = holds(folders, within);
    const list = links.filter((l) => here(l.folder_id));
    return query.trim() ? list.filter((l) => matchesWebLink(l, query)) : list;
  }, [links, folders, within, statusFilter, query]);
  const items = useMemo(() => libraryItems(matching, linksHere, sort), [matching, linksHere, sort]);
  const visible = useMemo(() => items.flatMap((item) => (item.kind === "paper" ? [item.paper] : [])), [items]);

  // Like websites, notebooks have no reading status.
  const notebooksHere = useMemo(() => {
    if (statusFilter || !writing) return [];
    return notebooksIn(writing, within.kind === "folder" ? [within.id, ...descendants(folders, within.id)] : within.kind === "unfiled" ? [null] : null, query);
  }, [writing, folders, within, statusFilter, query]);
  const showsNotebooks = loaded && !!writing && !folderGone && !statusFilter && (query.trim() ? notebooksHere.length > 0 : papers.length > 0 || writing.length > 0);

  const showsPapers = !!place && tab === "papers";
  const recent = useMemo(() => {
    if (tab !== "recent" || !place) return [];
    const here = holds(folders, place);
    return recentItems(papers.filter((p) => here(p.folder_id)), (writing ?? []).filter((n) => here(n.folder_id)));
  }, [tab, place, folders, papers, writing]);
  const visibleIds = useMemo(() => visible.map((p) => p.id), [visible]);
  const listScope = JSON.stringify([viewToQuery(view), query, statusFilter, wider]);
  // What a search finds is a list: it is from many folders.
  const inColumns = layout === "columns" && !query.trim() && !folderGone && papers.length + links.length + folders.length > 0;
  const columnItems = useMemo(
    () => (inColumns ? libraryItems(papers.filter((p) => !statusFilter || p.reading_status === statusFilter), statusFilter ? [] : links, sort) : []),
    [inColumns, papers, links, statusFilter, sort],
  );
  const innerFolders = useMemo(
    () => folders.filter((f) => f.parent_id === (view.kind === "folder" ? view.id : null)).sort((a, b) => a.name.localeCompare(b.name)),
    [folders, view],
  );
  const showsInner = !query.trim() && !inColumns && !folderGone && innerFolders.length > 0 && (view.kind === "folder" || (view.kind === "all" && layout === "grid"));
  const selection = usePaperSelection(visibleIds, listScope, showsPapers && !inColumns);
  // Come back to after the app was closed, the page is scrolled to where it was.
  const [returnScroll] = useState(() => (typeof window === "undefined" ? 0 : takeLibraryScroll()));
  const [firstRows] = useState(() => {
    const scrolled = before?.scrolled || returnScroll;
    return scrolled ? rowsToReach(scrolled, window.innerHeight) : undefined;
  });
  useEffect(() => (loaded ? scrollWhenReady(returnScroll) : undefined), [loaded, returnScroll]);
  useEffect(() => leftPlace, []);
  const rowsDrawn = useGrowingList(loaded ? items.length : 0, listScope, firstRows);

  const showsTour =
    view.kind === "all" && tab === "papers" && loaded && !loadFailed && (tour === "open" || (tour === "auto" && !tourSeen("library")));

  const options = useMemo(() => folderOptions(folders), [folders]);
  const folderName = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? "—") : "Unfiled");

  const resume = useMemo(() => {
    const here = holds(folders, place ?? { kind: "all" });
    return papers
      .filter((p) => p.last_opened_at && p.reading_status !== "read" && here(p.folder_id))
      .sort((a, b) => (b.last_opened_at ?? "").localeCompare(a.last_opened_at ?? ""))[0];
  }, [papers, folders, place]);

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
    setCopied(null);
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

  const newNotebook = (folderId: string | null, back = "") =>
    void run("Starting a notebook…", async () => router.push(`/notebooks/${(await startNotebook("", folderId)).id}${back}`));
  const moveNotebook = (id: string, folderId: string | null) =>
    void run("Moving…", async () => changeNotebook(await client.updateNotebook(id, { folder_id: folderId })));

  /** What can be dropped on a folder, or on Unfiled. */
  const filedIn = (folderId: string | null): Drops => ({
    [PAPER_DRAG]: (ids) => void movePapers(ids, folderId),
    [NOTEBOOK_DRAG]: ([id]) => moveNotebook(id, folderId),
    [LINK_DRAG]: ([id]) => void run("Moving…", () => client.updateWebLink(id, folderId ? { folder_id: folderId } : { move_to_root: true })),
  });

  const newFolder = (parent: string | null = null, paperIds: string[] = []) => setCreatingFolder({ parent, paperIds });
  const newWorkspace = () => {
    setDrawer(null);
    setCreatingFolder({ parent: null, paperIds: [], workspace: true });
  };

  /** Throws if the folder can't be made, so the popup can say why. */
  async function createFolder(name: string, parent: string | null) {
    const folder = await client.createFolder(name, parent);
    const ids = creatingFolder?.paperIds ?? [];
    if (ids.length) await movePapers(ids, folder.id);
    else await load();
    if (creatingFolder?.workspace) go({ kind: "folder", id: folder.id, tab: "recent" });
  }

  /** Throws if it can't be saved, so the popup can say why. */
  async function saveLink(draft: WebLinkDraft, newFolderName: string | null) {
    const folderId = newFolderName ? (await client.createFolder(newFolderName, workspace ?? null)).id : draft.folderId;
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
    if (!draft.id && folderId !== targetFolder) go(folderId ? { kind: "folder", id: folderId } : { kind: "unfiled" });
  }

  const addWebsite = (url = "") => setLinkDraft({ id: null, url, title: "", note: "", folderId: targetFolder });

  const linkActions: LinkActions = {
    edit: (l) => setLinkDraft({ id: l.id, url: l.url, title: l.title ?? "", note: l.note, folderId: l.folder_id }),
    read: (l) => void readLink(l.id),
    remove: (l) => void run("Deleting…", () => client.deleteWebLink(l.id)),
    addPaper: async (l, paper) => {
      const added = await client.importLink(paper.link, l.folder_id);
      if (added.details_pending) awaitDetails(added.id);
      await load();
      void refreshPaperTitles();
      return added.id;
    },
  };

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
          if (added.already_in_library) known.push(owned(added, targetFolder, folders, () => client.upload(file, targetFolder, { allow_duplicate: true })));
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
      drag: (event, id) => startPaperDrag(event, selection.ids.has(id) ? [...selection.ids] : [id], papers),
      move: (id, folderId) =>
        void run("Moving…", () => client.updatePaper(id, folderId ? { folder_id: folderId } : { move_to_root: true })),
      moveToNew: (id) => newFolder(workspace ?? null, [id]),
      copy: (id, folderId) =>
        void run("Adding…", async () => {
          const { already_in_library: there, ...paper } = await client.copyPaper(id, folderId);
          setCopied({ paper, there });
        }),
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
  const heading = view.kind === "all" ? (tab === "notebooks" ? "Notebooks" : tab === "reviews" ? "Literature review" : "All papers") : view.kind === "unfiled" ? "Unfiled" : (folderView?.name ?? "Folder");
  /** An outermost folder is a workspace. */
  const isWorkspace = !!folderView && !folderView.parent_id;
  const above = around.slice(0, -1);

  const resumeCard = resume && !adding && (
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
          {resume.folder_id && `${folderName(resume.folder_id)} · `}
          {resume.last_page ? `Page ${resume.last_page} of ${resume.page_count}` : `${resume.page_count} pages`}
          {resume.last_opened_at && ` · opened ${relativeDay(resume.last_opened_at)}`}
        </span>
      </span>
      <span className="resumeAction">
        Resume reading <ArrowRight />
      </span>
    </Link>
  );
  const search = (
    <SearchField
      value={query}
      onChange={typeQuery}
      label={place?.tab === "notebooks" ? "Search notebooks" : isWorkspace ? "Search workspace" : view.kind === "folder" ? "Search folder" : "Search titles, authors or inside papers"}
    />
  );
  const startActions = (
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
  );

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
        <WorkspaceList folders={folders} current={workspace} onOpen={(id) => go({ kind: "folder", id, tab: "recent" })} onNew={newWorkspace} takesIn={filedIn} />
        <ul className="navList">
          <NavButton active={view.kind === "all" && tab === "papers"} onClick={() => go({ kind: "all" })} icon={<Stack />} label="All papers" count={known ? papers.length : undefined} />
          <NavButton
            active={view.kind === "unfiled"}
            onClick={() => go({ kind: "unfiled" })}
            takes={filedIn(null)}
            icon={<Tray />}
            label="Unfiled"
            count={known ? [...papers, ...links].filter((each) => !each.folder_id).length : undefined}
          />
        </ul>

        <div className="sectionHead">
          <h2 id="find-papers-heading">Find papers</h2>
        </div>
        <ul className="navList" aria-labelledby="find-papers-heading">
          <NavButton
            active={(view.kind === "all" && tab === "reviews") || view.kind === "review"}
            onClick={openReviews}
            icon={<Search />}
            label="Literature review"
            hint="The papers on a question"
            tour="literature-review"
          />
        </ul>

        <div className="sectionHead">
          <h2 id="write-heading">Write</h2>
        </div>
        <ul className="navList" aria-labelledby="write-heading">
          <NavButton
            active={view.kind === "all" && tab === "notebooks"}
            onClick={() => go({ kind: "all", tab: "notebooks" })}
            icon={<NotebookIcon />}
            label="Notebooks"
            hint="Write beside your notes"
            count={writing?.length || undefined}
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

        {/* Those of the open workspace or, outside of one, all of them. */}
        <div className="sectionHead">
          <h2>{workspace ? `Folders in ${around[0]?.name ?? "this workspace"}` : "Folders"}</h2>
          <button className="iconButton" onClick={() => newFolder(workspace ?? null)} aria-label="New folder" title="New folder">
            <Plus />
          </button>
        </div>
        <FolderTree
          folders={folders}
          parentId={workspace ?? null}
          selected={view.kind === "folder" ? view.id : null}
          // Clicking the open folder again leaves it, for its workspace.
          onSelect={(id) => go(workspace && view.kind === "folder" && view.id === id ? { kind: "folder", id: workspace } : { kind: "folder", id })}
          onNewSubfolder={newFolder}
          takesIn={filedIn}
        />
        {loaded && !loadFailed && !folders.some((folder) => folder.parent_id === (workspace ?? null)) && (
          <p className="sidebarHint">{workspace ? "No folders in this workspace yet." : "No folders yet."} Make one to keep the papers on a topic together.</p>
        )}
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
          <button
            className="navLink"
            onClick={() => {
              setDrawer(null);
              openFeedback();
            }}
          >
            <FeedbackIcon />
            Send feedback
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
      <WorkspaceTabs workspace={workspace} folderId={targetFolder} address={address} onError={setError} />

      {view.kind === "teamFolder" &&
        (openTeam && openTeamFolder ? (
          <TeamFolderView
            key={`${view.id}${view.lists ? "-lists" : ""}`}
            team={openTeam}
            folder={openTeamFolder}
            view={view.lists ? "lists" : undefined}
            notesOf={view.notes}
            onOpenReview={(id) => go({ kind: "teamReview", id })}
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
      {view.kind === "review" && (
        <section className="libraryMain">
          <ReviewDetail
            key={view.id}
            reviewId={view.id}
            onBack={toReviews}
            onRunAgain={(request) => {
              setReviewDraft(request);
              toReviews(request.folder_id);
            }}
            onDeleted={toReviews}
            onLibraryChanged={reload}
            onShare={canShare ? () => openTeamPopup({ kind: "shareReview", id: view.id }) : undefined}
          />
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

      {place && (
        <WithListChat
          open={asking}
          label={isWorkspace ? "Ask this workspace" : "Ask this folder"}
          chat={
            view.kind === "folder" && (
              <ListChat
                key={view.id}
                path={`folders/${view.id}`}
                open={asking}
                papers={folderPapers}
                intro={
                  folderPapers.length
                    ? `Ask one question of ${folderPapers.length === 1 ? "the paper" : `all ${folderPapers.length} papers`} in ${isWorkspace ? "this workspace" : "this folder"}, and of your notes and highlights in them. Every claim links to its passage.`
                    : `This ${isWorkspace ? "workspace" : "folder"} has no papers yet. Once it does, you can ask about them here.`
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
                label={isWorkspace ? "Workspace name" : "Folder name"}
                initial={heading}
                onCancel={() => setRenaming(false)}
                onSubmit={(name) => {
                  setRenaming(false);
                  void run("Renaming…", () => client.renameFolder(view.id, name));
                }}
              />
            ) : (
              <div className="headingPath">
                {above.length > 0 && (
                  <nav className="headingTrail" aria-label="Folders around this one">
                    {above.map((folder) => (
                      <button key={folder.id} type="button" onClick={() => go({ kind: "folder", id: folder.id, tab: folder.parent_id ? undefined : "recent" })}>
                        {folder.name}
                      </button>
                    ))}
                  </nav>
                )}
                <h1 id="library-heading">
                  {heading} {known && showsPapers && (!query.trim() || items.length > 0) && <span className="headingCount">{items.length}</span>}
                </h1>
              </div>
            )}
            {view.kind === "folder" && !renaming && (
              <Menu
                label={isWorkspace ? "Workspace actions" : "Folder actions"}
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
                    label: isWorkspace ? "Delete workspace…" : "Delete folder…",
                    hint: isWorkspace ? "What is in it moves to Unfiled" : "What is in it moves up a level",
                    danger: true,
                    onSelect: () => setDeletingFolder(true),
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
            {canAsk && <AskButton label={isWorkspace ? "Ask this workspace" : "Ask this folder"} open={asking} onToggle={() => setAsking(!asking)} />}
            {view.kind !== "folder" && <PastChanges onUndone={reload} />}
            <span data-tour="add-paper">
              <Menu
                label="Add a paper, website or notebook"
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
                  {
                    label: "New notebook",
                    hint: "To write in, with your notes beside you",
                    icon: <NotebookIcon />,
                    onSelect: () => newNotebook(targetFolder),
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
          {folderView && <QuestionBar folder={folderView} folders={folders} onEdit={() => setTopicOpen(true)} />}
          {view.kind === "folder" && <PlaceTabs tab={tab} onTab={goTab} search={search} />}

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
                      ? [owned(added, targetFolder, folders, () => client.importLink(wanted, targetFolder, { allow_duplicate: true }))]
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

          {copied && (
            <p className="duplicateNote" role="status">
              <span>
                <strong>
                  <MathText text={copied.paper.title} />
                </strong>{" "}
                {copied.there
                  ? `is already there, in ${folderName(copied.paper.folder_id)}.`
                  : `is now in ${folderName(copied.paper.folder_id)} too. Notes you make there stay there.`}
              </span>
              <Link className="button small" href={`/papers/${copied.paper.id}`}>
                Open it there
              </Link>
              <button className="iconButton small" aria-label="Dismiss" onClick={() => setCopied(null)}>
                <Close />
              </button>
            </p>
          )}

          {duplicates.map(({ paper, addAnyway, apart }) => (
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
                {apart ? `Add it to ${heading} too, with its own notes` : "Add a second copy"}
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

          {(busy || (error && adding !== "link")) && !showsPapers && (
            <p className="placeStatus">
              {busy ? (
                <span className="status" role="status">
                  {busy}
                </span>
              ) : (
                <span className="error" role="alert">
                  {error}{" "}
                  <button type="button" className="textButton" onClick={() => setError(null)}>
                    Dismiss
                  </button>
                </span>
              )}
            </p>
          )}

          {tab === "recent" &&
            (!loaded ? (
              <p className="emptyState small" role="status">
                Loading your library…
              </p>
            ) : (
              <>
                {resumeCard}
                {recent.length > 0 ? (
                  <RecentList items={recent} back={`?${new URLSearchParams({ back: address })}`} folderName={folderName} options={options} canShare={canShare} actions={rowActions} onError={setError} />
                ) : (
                  <div className="emptyState">
                    <h2>{folderGone ? "This workspace is no longer there" : "Nothing here yet"}</h2>
                    <p>{folderGone ? "What was in it is under Unfiled." : "Add a paper, or start a notebook. You can also drop PDFs on this page."}</p>
                    {!folderGone && startActions}
                  </div>
                )}
              </>
            ))}

          {tab === "notebooks" && (
            <NotebooksHome search={view.kind !== "folder" && search} folders={folders} place={place} query={query} loaded={loaded} onError={setError} onNew={(folderId) => newNotebook(folderId, `?${new URLSearchParams({ back: address })}`)} onFolder={(id) => go({ kind: "folder", id, tab: "notebooks" })} takesIn={filedIn} />
          )}

          {tab === "reviews" && (
            <ReviewsHome
              key={`${viewToQuery(place)} ${reviewDraft ? JSON.stringify(reviewDraft) : ""}`}
              prefill={reviewDraft}
              folders={folders}
              place={place}
              onOpen={(id) => {
                setReviewDraft(null);
                go({ kind: "review", id, folder: targetFolder ?? undefined });
              }}
            />
          )}

          {showsPapers && (
            <>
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

          {view.kind === "all" && !query && resumeCard}

          <div className="listToolbar">
            {view.kind !== "folder" && search}
            {query.trim() && visible.length > 0 && insideCount > 0 && (
              // The passages are below the list, which may be long.
              <button
                className="textButton"
                onClick={() => document.getElementById("inside-papers")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                Found inside {paperCount(insideCount)}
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
            <div className="layoutSwitch" role="group" aria-label="Show papers as">
              {LAYOUTS.map(([value, label, icon]) => (
                <button key={value} type="button" aria-pressed={layout === value} aria-label={label} title={label} onClick={() => setLibraryLayout(value)}>
                  {icon}
                </button>
              ))}
            </div>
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
              items={(Object.keys(SORTS) as SortKey[]).map((key) => ({
                label: SORTS[key],
                checked: sort === key,
                onSelect: () => setSort(key),
              }))}
            />
          </div>

          {query.trim() && around.length > 1 && (
            <div className="searchReach" role="group" aria-label="Search in">
              <span>Search in</span>
              {[...around].reverse().map((folder) => (
                <button key={folder.id} type="button" aria-pressed={folder.id === (wider ?? targetFolder)} onClick={() => searchIn(folder.id)}>
                  <FolderIcon /> {folder.name}
                </button>
              ))}
            </div>
          )}

          {showsInner && (
            <ul className="folderTiles" aria-label={view.kind === "folder" ? "Folders in this one" : "Folders"}>
              {innerFolders.map((folder) => {
                const inside = [folder.id, ...descendants(folders, folder.id)];
                return (
                  <FolderTile
                    key={folder.id}
                    name={folder.name}
                    count={[...papers, ...links].filter((each) => each.folder_id && inside.includes(each.folder_id)).length}
                    takes={filedIn(folder.id)}
                    onOpen={() => go({ kind: "folder", id: folder.id })}
                  />
                );
              })}
            </ul>
          )}

          {showsNotebooks && !inColumns && (!!query.trim() || !isWorkspace) && (
            <FolderNotebooks
              key={viewToQuery(view)}
              list={notebooksHere}
              folderId={view.kind === "folder" ? view.id : null}
              folderName={folderName}
              searching={!!query.trim()}
              onNew={() => newNotebook(targetFolder)}
              onError={setError}
            />
          )}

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
          ) : inColumns ? (
            <LibraryColumns
              folders={folders}
              items={columnItems}
              papers={papers}
              notebooks={writing ?? NO_NOTEBOOKS}
              folderId={targetFolder}
              onFolder={(id) => go(id ? { kind: "folder", id } : { kind: "all" })}
              takesIn={filedIn}
              folderName={folderName}
              options={options}
              canShare={canShare}
              actions={rowActions}
              linkActions={linkActions}
            />
          ) : items.length === 0 ? (
            papers.length + links.length === 0 ? (
              <div className="emptyState">
                <h2>No papers yet</h2>
                <p>Add one you want to understand. You can also drop PDFs on this page.</p>
                {startActions}
                <h2>Don’t have a paper yet?</h2>
                <FeatureLink
                  icon={<Search />}
                  title="Literature review"
                  text="Ask a research question and go through the papers that answer it."
                  onClick={() => (place.kind === "unfiled" ? openReviews() : goTab("reviews"))}
                />
              </div>
            ) : query && (insideCount > 0 || inside.error || notebooksHere.length > 0) ? null : (
              <p className="emptyState small" role="status">
                {query
                  ? inside.current || query.trim().length < 2
                    ? `Nothing in ${view.kind === "all" ? "your library" : "these papers"} matches “${query}”.`
                    : "Searching inside your papers…"
                  : statusFilter
                    ? `No papers marked ${READING_STATUS[statusFilter].toLowerCase()} here.`
                    : folderGone
                      ? "This folder is no longer there. Its papers are under All papers."
                      : view.kind === "unfiled"
                        ? "Every paper is in a folder."
                        : "No papers here yet. Drag some onto the folder in the sidebar, or add them while it is open."}
              </p>
            )
          ) : layout === "grid" ? (
            <ul className="paperGrid" aria-label="Papers">
              {items.slice(0, rowsDrawn).map((item) =>
                item.kind === "website" ? (
                  <WebsiteCard key={item.id} link={item.link} papers={papers} folderName={folderName(item.link.folder_id)} actions={linkActions} />
                ) : (
                  <PaperCard
                    key={item.id}
                    paper={item.paper}
                    selected={selection.ids.has(item.id)}
                    folderName={folderName(item.paper.folder_id)}
                    options={options}
                    canShare={canShare}
                    actions={rowActions}
                  />
                )
              )}
            </ul>
          ) : (
            <table className="paperTable">
              <thead>
                <tr>
                  <th scope="col" className="selectCol">
                    {visible.length > 0 && <SelectAll selection={selection} total={visible.length} />}
                  </th>
                  <th scope="col">Title</th>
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
                {items.slice(0, rowsDrawn).map((item) =>
                  item.kind === "website" ? (
                    <WebsiteRow key={item.id} link={item.link} papers={papers} folderName={folderName(item.link.folder_id)} actions={linkActions} />
                  ) : (
                    <PaperRow
                      key={item.id}
                      paper={item.paper}
                      selected={selection.ids.has(item.id)}
                      folderName={folderName(item.paper.folder_id)}
                      options={options}
                      canShare={canShare}
                      actions={rowActions}
                    />
                  )
                )}
              </tbody>
            </table>
          )}
          <InsidePapers search={inside} query={query} scope={scope} papers={papers} libraryQuery={address} />
            </>
          )}
          {selection.box && <div className="selectionBox" style={selection.box} aria-hidden />}
          <SelectionBar
            selection={selection}
            options={options}
            disabled={busy !== null}
            onMove={(folderId) => void movePapers([...selection.ids], folderId)}
            onMoveToNew={() => newFolder(workspace ?? null, [...selection.ids])}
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
      {deletingFolder && folderView && (
        <DeleteFolderDialog
          folder={folderView}
          inner={descendants(folders, folderView.id).length}
          onClose={() => setDeletingFolder(false)}
          onDelete={() => {
            setDeletingFolder(false);
            void run("Deleting…", async () => {
              await client.deleteFolder(folderView.id);
              go(folderView.parent_id ? { kind: "folder", id: folderView.parent_id } : { kind: "unfiled" });
            });
          }}
        />
      )}
      {creatingFolder && (
        <NewFolderDialog
          options={options}
          initialParent={creatingFolder.parent}
          workspace={creatingFolder.workspace}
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
  takes,
  icon,
  label,
  hint,
  count,
  tour,
}: {
  active: boolean;
  onClick: () => void;
  takes?: Drops;
  icon: React.ReactNode;
  label: string;
  /** A second line saying what it is for. */
  hint?: string;
  count?: number;
  /** The first-time guide points at it by this name. */
  tour?: string;
}) {
  const drop = useDrop(takes);
  return (
    <li data-tour={tour}>
      <button className={`${active ? "active" : ""} ${hint ? "hinted" : ""} ${drop.over ? "dropTarget" : ""}`} aria-current={active ? "page" : undefined} onClick={onClick} {...drop.handlers}>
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

/** A folder in the open one, or on the first page of the grid. */
function FolderTile({ name, count, takes, onOpen }: { name: string; count: number; takes: Drops; onOpen: () => void }) {
  const drop = useDrop(takes);
  return (
    <li>
      <button type="button" className={drop.over ? "dropTarget" : ""} onClick={onOpen} {...drop.handlers}>
        <FolderIcon />
        <span>{name}</span>
        <span className="count">{count}</span>
      </button>
    </li>
  );
}

interface FolderTreeProps {
  folders: Folder[];
  selected: string | null;
  onSelect: (id: string) => void;
  onNewSubfolder: (id: string) => void;
  takesIn: (folderId: string) => Drops;
}

function FolderTree({ parentId, ...tree }: FolderTreeProps & { parentId: string | null }) {
  const children = tree.folders.filter((f) => f.parent_id === parentId).sort((a, b) => a.name.localeCompare(b.name));
  if (!children.length) return null;
  return (
    <ul className="navList folderTree">
      {children.map((folder) => (
        <FolderBranch key={folder.id} folder={folder} {...tree} />
      ))}
    </ul>
  );
}

function FolderBranch({ folder, ...tree }: FolderTreeProps & { folder: Folder }) {
  const open = tree.selected === folder.id;
  const drop = useDrop(tree.takesIn(folder.id));
  const [folded, setFolded] = useState(false);
  const inner = tree.folders.some((each) => each.parent_id === folder.id);
  return (
    <li className="folderRow">
      <button
        className={`${open ? "active" : ""} ${drop.over ? "dropTarget" : ""}`}
        aria-current={open ? "page" : undefined}
        title={open ? "Click again to leave this folder" : undefined}
        onClick={() => tree.onSelect(folder.id)}
        {...drop.handlers}
      >
        <FolderIcon />
        <span className="navLabel">{folder.name}</span>
      </button>
      {inner && (
        <button type="button" className="iconButton small rowFold" aria-expanded={!folded} aria-label={`Folders in ${folder.name}`} onClick={() => setFolded(!folded)}>
          {folded ? <ChevronRight /> : <ChevronDown />}
        </button>
      )}
      <button className="iconButton small rowAdd" aria-label={`New folder inside ${folder.name}`} title="New folder inside" onClick={() => tree.onNewSubfolder(folder.id)}>
        <Plus />
      </button>
      {!folded && <FolderTree parentId={folder.id} {...tree} />}
    </li>
  );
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
