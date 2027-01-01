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
import { holds, homeOf, isPlace, lastWorkspace, leftLibraryAt, viewFromParams, viewToQuery, workspaceOf, type LibraryTab, type Place, type Reach, type View } from "@/lib/library-view";
import { keepSame, rowsToReach, useGrowingList } from "@/lib/growing-list";
import { laterComponent, loadTheRest } from "@/lib/later";
import { libraryItems, type SortKey } from "@/lib/library-items";
import { setLibraryLayout, useLibraryLayout, type LibraryLayout } from "@/lib/library-layout";
import { refreshPaperTitles } from "@/lib/paper-titles";
import { recentItems } from "@/lib/recent-items";
import { chosenTopic } from "@/lib/research-topic";
import { tourSeen } from "@/lib/tour";
import { useOnReturn } from "@/lib/use-on-return";
import { leftPlace, scrollWhenReady, takeLibraryScroll } from "@/lib/workspace";
import { BLOCKED, openPaperWindow } from "@/lib/windows";
import { linkTitle, matchesWebLink } from "@/lib/web-links";
import {
  ArrowRight,
  BookIcon,
  BrandMark,
  ChevronDown,
  ChevronRight,
  ColumnsIcon,
  Close,
  DocIcon,
  Download,
  FeedbackIcon,
  FolderIcon,
  FolderPlus,
  GlobeIcon,
  GridIcon,
  ListIcon,
  MenuIcon,
  More,
  PeopleIcon,
  Pencil,
  Plus,
  QuoteIcon,
  Search,
  GearIcon,
  SyncIcon,
  Trash,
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
import { choicesFrom } from "./folder-choices";
import { FolderNotebooks, NOTEBOOK_DRAG, notebooksIn } from "./folder-notebooks";
import { InsidePapers, useInsideSearch } from "./inside-papers";
import { SettingsDialog } from "./settings-dialog";
import { InlineInput } from "./inline-controls";
import type { ReferencesOf } from "./references-dialog";
import { FolderTopicDialog, questionChanged } from "./research-topic";
import { MathText } from "./math-text";
import { Menu } from "./menu";
import { MoveDialog, PlaceIcon } from "./move-dialog";
import { NewFolderDialog } from "./new-folder-dialog";
import type { TeamPopup } from "./team-dialogs";
import { TeamFolders, TeamFolderView, TeamShared } from "./team-folder";
import { FOLDER_DRAG, PAPER_DRAG, PaperCard, PaperRow, startPaperDrag, useDrop, type Drops, type RowActions } from "./paper-list";
import { paperCount, SelectAll, SelectionBar, usePaperSelection } from "./paper-selection";
import { exportNotes } from "@/lib/export-notes";
import { AskButton, ListChat, WithListChat } from "./list-chat";
import { PastChanges } from "./past-changes";
import { RecentList } from "./recent-list";
import { libraryTour, Tour } from "./tour";
import { DeleteFolderDialog, EditWorkspaceDialog, PlaceTabs, QuestionBar, SearchField, WorkspaceSwitcher } from "./workspaces";
import { LINK_DRAG, WebLinkDialog, WebsiteCard, WebsiteRow, type LinkActions, type WebLinkDraft } from "./web-links";

// Not on screen when the page opens, so the page doesn't wait for their code.
const TeamReviewDetail = laterComponent(() => import("./team-lists").then((code) => code.TeamReviewDetail));
const TeamPopups = laterComponent(() => import("./team-dialogs").then((code) => code.TeamPopups));
const DraftCheckDetail = laterComponent(() => import("./draft-check").then((code) => code.DraftCheckDetail));
const DraftChecksHome = laterComponent(() => import("./draft-check").then((code) => code.DraftChecksHome));
const ReviewDetail = laterComponent(() => import("./literature-review").then((code) => code.ReviewDetail));
const ReviewsHome = laterComponent(() => import("./literature-review").then((code) => code.ReviewsHome));
const NotebooksHome = laterComponent(() => import("./notebooks-home").then((code) => code.NotebooksHome));
const NotebookTrash = laterComponent(() => import("./notebook-trash").then((code) => code.NotebookTrash));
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
  const account = useAccount();
  // Coming back from a paper, the lists are shown as they were while they are read again.
  const [before] = useState(() => lastSeen(account));
  const [folders, setFolders] = useState<Folder[]>(before?.folders ?? []);
  const [papers, setPapers] = useState<PaperSummary[]>(before?.papers ?? []);
  const [loaded, setLoaded] = useState(before !== null);
  const asked = useMemo(() => viewFromParams(params), [params]);
  /** The workspace to go by where the address names none. Until the lists are read there is only what was open last. */
  const last = lastWorkspace();
  const home = useMemo(
    (): Place => (loaded ? homeOf(folders, papers, last) : last ? { kind: "folder", id: last } : { kind: "unfiled" }),
    [loaded, folders, papers, last],
  );
  const view = useMemo((): Exclude<View, { kind: "home" }> => (asked.kind === "home" ? { ...home, tab: asked.tab ?? "recent" } : asked), [asked, home]);
  const place = useMemo(() => (isPlace(view) ? view : null), [view]);
  const [links, setLinks] = useState<WebLink[]>(before?.links ?? []);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamPopup, setTeamPopup] = useState<TeamPopup | null>(null);
  // The website popup: adding one, or changing the one with an id.
  const [linkDraft, setLinkDraft] = useState<WebLinkDraft | null>(null);
  // The search is kept in the address, so that coming back from a paper finds it again.
  const [query, setQueryState] = useState(() => params.get("q") ?? "");
  const addressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The folder around the open one that a search looks in instead, or "all" for every workspace. */
  const [reach, setReach] = useState(() => params.get("in"));
  function searchIn(id: string | null) {
    const next = view.kind === "folder" && view.id === id ? null : id;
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
  const [loadFailed, setLoadFailed] = useState(false);
  const [sort, setSort] = useState<SortKey>("opened");
  const [statusFilter, setStatusFilter] = useState<ReadingStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // The new-folder popup: where the folder starts out.
  const [creatingFolder, setCreatingFolder] = useState<{ parent: string | null; loose?: boolean } | null>(null);
  // What is to be moved, while it is asked where to, and then where it went.
  const [moving, setMoving] = useState<Moving | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const deletedNotebooks = [{ label: "Deleted notebooks", hint: "Kept for 30 days", icon: <Trash />, onSelect: () => setTrashOpen(true) }];
  const [moved, setMoved] = useState<Moved | null>(null);
  /** The folder whose name is being changed. */
  const [renamed, setRenaming] = useState<string | null>(null);
  const renaming = view.kind === "folder" && renamed === view.id;
  const [topicOpen, setTopicOpen] = useState(false);
  /** The workspace whose name and question are being changed. */
  const [editing, setEditing] = useState<Folder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<Folder | null>(null);
  const [adding, setAdding] = useState<"link" | "zotero" | null>(null);
  const [link, setLink] = useState("");
  // Papers just added that the library already had, and how to add each again all the same.
  const [duplicates, setDuplicates] = useState<Array<{ paper: PaperSummary; addAnyway: () => Promise<unknown> }>>([]);
  // A paper that was just put in another folder too, or was there already.
  const [copied, setCopied] = useState<{ paper: PaperSummary; there: boolean } | null>(null);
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
  const connectProblem = connections.some((each) => each.problem);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
      setRenaming(null);
      setQuery("");
      setReach(null);
      setDrawer(null);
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
    go(id ? { kind: "folder", id, tab: "reviews" } : { kind: "unfiled", tab: "reviews" });
  };
  const canShare = !!(account?.user || account?.available);
  const tourSteps = useMemo(() => libraryTour(canShare), [canShare]);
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
  const [teamsRead, setTeamsRead] = useState(false);
  const loadTeams = useCallback(
    () =>
      client
        .teams()
        .then(setTeams, () => undefined)
        .finally(() => setTeamsRead(true)),
    [],
  );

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
    (target: string | undefined) => setDrawer(target && !["add-paper", "list", "tabs", "write", "literature-review"].includes(target) ? "tour" : null),
    [],
  );

  const around = useMemo(() => (view.kind === "folder" ? folderPath(folders, view.id) : []), [folders, view]);
  // What is listed: the page that is open, or while searching a folder around it.
  const wider = query.trim() && (reach === "all" || around.some(({ id }) => id === reach)) ? reach : null;
  const within = useMemo((): Reach => (wider === "all" ? { kind: "all" } : wider ? { kind: "folder", id: wider } : (place ?? { kind: "all" })), [wider, place]);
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
  // What is no part of a workspace, such as a team's folder, leaves the one open that was.
  const viewed = useMemo(() => workspaceOf(folders, view, teams), [folders, view, teams]);
  const workspace = viewed === undefined ? (workspaceOf(folders, home) ?? null) : viewed;
  /** The open workspace, or what is in none. */
  const hub = useMemo((): Place => (workspace ? { kind: "folder", id: workspace } : { kind: "unfiled" }), [workspace]);
  /** The same workspace or folder, at another tab. */
  const goTab = (tab: LibraryTab) => {
    setReviewDraft(null);
    go({ ...(place ?? hub), tab });
  };
  /** The team that the open workspace is for. */
  const teamId = folders.find(({ id }) => id === workspace)?.team_id ?? undefined;
  const workspaceTeam = teams.find(({ id }) => id === teamId);
  const shareWithTeam = (paperIds: string[], name?: string, folderId?: string) => openTeamPopup({ kind: "share", paperIds, name, folderId, teamId });
  const isHub = (view.kind === "folder" && view.id === workspace) || view.kind === "unfiled";
  const address = useMemo(() => {
    const params = new URLSearchParams(viewToQuery(view));
    if (query.trim()) params.set("q", query.trim());
    if (wider) params.set("in", wider);
    return params.toString();
  }, [view, query, wider]);
  useEffect(() => {
    if (loaded) leftLibraryAt(address, viewed);
  }, [loaded, address, viewed]);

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
  const inColumns = layout === "columns" && !query.trim() && !folderGone && papers.length + links.length > 0;
  const columnItems = useMemo(
    () => (inColumns ? libraryItems(papers.filter((p) => !statusFilter || p.reading_status === statusFilter), statusFilter ? [] : links, sort) : []),
    [inColumns, papers, links, statusFilter, sort],
  );
  const innerFolders = useMemo(
    () => folders.filter((f) => view.kind === "folder" && f.parent_id === view.id).sort((a, b) => a.name.localeCompare(b.name)),
    [folders, view],
  );
  const showsInner = !query.trim() && !inColumns && !folderGone && innerFolders.length > 0;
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
    !!place && loaded && !loadFailed && (tour === "open" || (tour === "auto" && !tourSeen("library")));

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

  /** Put some things elsewhere, say where that is, and offer to put them back. */
  async function moveThings({ what, things }: Pick<Moving, "what" | "things">, to: string | null) {
    const going = things.filter(({ from }) => from !== to);
    if (!going.length) return;
    setBusy(`Moving ${what}…`);
    setError(null);
    setMoved(null);
    const failed: string[] = [];
    const went: Thing[] = [];
    for (const thing of going) {
      try {
        await thing.put(to);
        went.push(thing);
      } catch (caught) {
        failed.push((caught as Error).message);
      }
    }
    await load();
    void refreshPaperTitles();
    setBusy(null);
    if (failed.length) setError(going.length === 1 ? failed[0] : `${failed.length} of ${going.length} couldn’t be moved: ${failed[0]}`);
    if (went.length) setMoved({ what: failed.length ? `${went.length} of ${what}` : what, to, folder: went.some((thing) => thing.folder), things: went });
  }
  const putBack = async ({ things }: Moved) => {
    setMoved(null);
    await run("Moving back…", async () => {
      for (const { from, put } of things) await put(from);
    });
  };

  const papersToMove = (ids: string[]): Moving => {
    const list = papers.filter(({ id }) => ids.includes(id));
    return {
      what: list.length === 1 ? `“${list[0].title}”` : paperCount(list.length),
      things: list.map(({ id, folder_id }) => ({ from: folder_id, put: (to) => client.updatePaper(id, to ? { folder_id: to } : { move_to_root: true }) })),
    };
  };
  const linkToMove = (link: WebLink): Moving => ({
    what: `“${linkTitle(link)}”`,
    things: [{ from: link.folder_id, put: (to) => client.updateWebLink(link.id, to ? { folder_id: to } : { move_to_root: true }) }],
  });
  const notebookToMove = ({ id, title, folder_id }: NotebookSummary): Moving => ({
    what: `“${title || "Untitled notebook"}”`,
    things: [{ from: folder_id, put: async (to) => changeNotebook(await client.updateNotebook(id, { folder_id: to })) }],
  });
  const folderToMove = ({ id, name, parent_id }: Folder): Moving => ({
    what: `“${name}”`,
    kind: { folder: id },
    things: [{ from: parent_id, folder: true, put: (to) => client.moveFolder(id, to) }],
  });
  /** Moves the one that an ID names, if it is still there. */
  const moveOne = <T,>(one: T | undefined, toMove: (one: T) => Moving, to: string | null) => {
    if (one) void moveThings(toMove(one), to);
  };

  const newNotebook = (folderId: string | null, back = "") =>
    void run("Starting a notebook…", async () => router.push(`/notebooks/${(await startNotebook("", folderId)).id}${back}`));
  const moveNotebook = (id: string, folderId: string | null) => moveOne(writing?.find((each) => each.id === id), notebookToMove, folderId);

  /** What can be dropped on a folder, or on Unfiled. */
  const filedIn = (folderId: string | null): Drops => ({
    [PAPER_DRAG]: (ids) => void moveThings(papersToMove(ids), folderId),
    [NOTEBOOK_DRAG]: ([id]) => moveNotebook(id, folderId),
    [LINK_DRAG]: ([id]) => moveOne(links.find((each) => each.id === id), linkToMove, folderId),
    // A folder in no workspace would be one itself, which is only done from its menu.
    ...(folderId && {
      [FOLDER_DRAG]: ([id]: string[]) => {
        if (!folderPath(folders, folderId).some((folder) => folder.id === id)) moveOne(folders.find((each) => each.id === id), folderToMove, folderId);
      },
    }),
  });

  /** Without a folder that it goes in, it is a workspace. */
  const newFolder = (parent: string | null) => setCreatingFolder({ parent });
  const newWorkspace = (loose = false) => {
    setDrawer(null);
    setCreatingFolder({ parent: null, loose });
  };

  /** Throws if the folder can't be made, so the popup can say why. */
  async function createFolder(name: string, parent: string | null) {
    const folder = await client.createFolder(name, parent);
    if (creatingFolder?.loose) {
      const reviews = await client.reviews();
      const loose = (each: { folder_id: string | null }) => !each.folder_id;
      await Promise.all([
        ...(writing ?? []).filter(loose).map(async ({ id }) => changeNotebook(await client.updateNotebook(id, { folder_id: folder.id }))),
        ...links.filter(loose).map(({ id }) => client.updateWebLink(id, { folder_id: folder.id })),
        ...reviews.filter(loose).map(({ id }) => client.moveReview(id, folder.id)),
      ]);
      await runForEach(papers.filter(loose).map(({ id }) => id), "Moving…", "moved", (id) => client.updatePaper(id, { folder_id: folder.id }));
    } else await load();
    if (!parent) go({ kind: "folder", id: folder.id, tab: "recent" });
  }

  /** Throws if it can't be saved, so the popup can say why. */
  async function saveLink(draft: WebLinkDraft, newFolderName: string | null) {
    const folderId = newFolderName ? (await client.createFolder(newFolderName, researchOf(folders, linkDraft?.folderId ?? null))).id : draft.folderId;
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
    move: (l) => setMoving(linkToMove(l)),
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
    await run(`Adding ${pdfs.length === 1 ? pdfs[0].name : `${pdfs.length} PDFs`}…`, async () => {
      const known: typeof duplicates = [];
      const failed: string[] = [];
      for (const file of pdfs) {
        try {
          const added = await client.upload(file, targetFolder);
          fetchPdfAhead(added.id);
          if (added.details_pending) awaitDetails(added.id);
          if (added.already_in_library) known.push({ paper: added, addAnyway: () => client.upload(file, targetFolder, { allow_duplicate: true }) });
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
      move: (id) => setMoving(papersToMove([id])),
      copy: (id) => {
        const copy = async (to: string | null) => {
          if (!to) return;
          const { already_in_library: there, ...paper } = await client.copyPaper(id, to);
          setCopied({ paper, there });
        };
        setMoving({ ...papersToMove([id]), kind: "copy", things: papersToMove([id]).things.map(({ from }) => ({ from, put: copy })) });
      },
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
  const workspaces = folders.filter((folder) => !folder.parent_id);
  // Someone without workspaces has nothing to file yet.
  const unfiledName = workspaces.length ? "Unfiled" : "Library";
  const heading = view.kind === "unfiled" ? unfiledName : (folderView?.name ?? "Folder");
  /** The open workspace is named at the foot of the sidebar. */
  const pageTitle = view.kind === "folder" && folderView && !folderView.parent_id ? "Library" : heading;
  const isLoose = ({ folder_id }: { folder_id: string | null }) => !folder_id;
  const hasUnfiled = papers.some(isLoose) || links.some(isLoose) || !!writing?.some(isLoose);
  const inWorkspace = holds(folders, hub);
  /** An outermost folder is a workspace. */
  const isWorkspace = !!folderView && !folderView.parent_id;
  const above = around.slice(0, -1);

  /** What is under each folder in the sidebar, by folder. */
  const inFolders = folderContents(papers, writing ?? NO_NOTEBOOKS);
  function searchAll() {
    // Notebooks have a search of their own, which stays in the place.
    if (!place || place.tab === "notebooks") go({ ...(place ?? hub), tab: "recent" });
    searchIn("all");
    setDrawer(null);
    setTimeout(() => document.querySelector<HTMLInputElement>(".placeBar input")?.focus(), 0);
  }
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
      label={reach === "all" ? "Search all workspaces" : place?.tab === "notebooks" ? "Search notebooks" : isWorkspace ? "Search library" : view.kind === "folder" ? "Search folder" : `Search ${unfiledName}`}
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
      <Link className="brand libBrand" href="/">
        <BrandMark /> IntuitRead
      </Link>
      <div className="libTools">
        <button type="button" className="iconButton" aria-label="Search all workspaces" title="Search all workspaces" onClick={searchAll}>
          <Search />
        </button>
        <AccountButton
          onTour={() => {
            if (!place) go(hub);
            setDrawer(null);
            setTour("open");
          }}
          onFeedback={() => {
            setDrawer(null);
            openFeedback();
          }}
        />
      </div>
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
          <BrandMark /> IntuitRead
        </Link>
      </header>
      {drawer && <div className="drawerBackdrop" onClick={closeDrawer} aria-hidden />}
      <aside ref={sidebar} id="library-sidebar" className={`libSidebar ${drawer ? "open" : ""}`} aria-label="Library">
        <button className="iconButton drawerClose" onClick={closeDrawer} aria-label="Close menu">
          <Close />
        </button>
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
        <div className="sidebarBody">
        {workspaceTeam && (
          <TeamFolders
            team={workspaceTeam}
            selected={view.kind === "teamFolder" ? view.id : null}
            paperDrag={PAPER_DRAG}
            onSelect={(id) => go({ kind: "teamFolder", id })}
            onPopup={openTeamPopup}
          />
        )}
        {workspace ? (
          <div data-tour="folders">
            <FoldersHead title={teamId ? "Your folders" : "Folders"} takes={filedIn(workspace)} onNew={() => newFolder(workspace)} />
            <FolderTree
              folders={folders}
              parentId={workspace}
              selected={view.kind === "folder" ? view.id : null}
              // Clicking the open folder again leaves it, for its workspace.
              onSelect={(id) => go(view.kind === "folder" && view.id === id ? hub : { kind: "folder", id })}
              onNewSubfolder={newFolder}
              takesIn={filedIn}
              contents={inFolders}
              back={address}
            />
            {!folders.some((folder) => folder.parent_id === workspace) && <p className="sidebarHint">{teamId ? "Folders here are only yours, for what you don’t share." : "Make a folder to keep the papers on a topic together."}</p>}
          </div>
        ) : (
          known && (
            <p className="sidebarHint unfiledHint">
              {hasUnfiled ? "What is here is in no workspace yet. " : "A workspace keeps the folders, papers, notebooks and open tabs of one project together. "}
              <button type="button" className="textButton" onClick={() => newWorkspace(hasUnfiled)}>
                {hasUnfiled ? "Make it a workspace" : "Make a workspace"}
              </button>
            </p>
          )
        )}
        </div>

        <div className="sidebarFoot">
          <button
            type="button"
            className="navLink"
            onClick={() => {
              setDrawer(null);
              openFeedback();
            }}
          >
            <FeedbackIcon />
            Report a bug or give feedback
          </button>
          <CreditMeter />
          <div className="footRow">
            <button
              className="navLink"
              data-tour="settings"
              onClick={() => {
                setDrawer(null);
                setSettingsOpen(true);
              }}
            >
              <GearIcon />
              Settings
              {connectProblem && <span className="navProblem" role="img" aria-label="Needs attention" title="Needs attention" />}
            </button>
            {known && (
              <WorkspaceSwitcher
                workspaces={workspaces}
                current={workspace}
                name={workspaces.find(({ id }) => id === workspace)?.name ?? unfiledName}
                hasUnfiled={hasUnfiled}
                canTeam={canShare}
                takesIn={filedIn}
                onOpen={(id) => go(id ? { kind: "folder", id, tab: "recent" } : { kind: "unfiled", tab: "recent" })}
                onNew={() => newWorkspace()}
                onNewTeam={() => openTeamPopup({ kind: "new" })}
                onPeople={(id) => openTeamPopup({ kind: "team", teamId: id })}
                onEdit={() => {
                  setDrawer(null);
                  setEditing(workspaces.find(({ id }) => id === workspace) ?? null);
                }}
                onDelete={() => setDeletingFolder(workspaces.find(({ id }) => id === workspace) ?? null)}
              />
            )}
          </div>
        </div>
      </aside>
      <WorkspaceTabs workspace={workspace} folderId={targetFolder} address={address} onError={setError} />

      {/* What is not under a tab still has them over it, as the way back. */}
      {!place && <PlaceTabs tab={view.kind === "review" ? "reviews" : null} onTab={goTab} />}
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
              go(hub);
            }}
          />
        ) : (
          <section className="libraryMain">
            <p className="emptyState small" role="status">
              {loaded && teamsRead ? "This team folder is not there, or you are no longer in its team." : "Loading the folder…"}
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
            onShare={canShare ? () => openTeamPopup({ kind: "shareReview", id: view.id, teamId }) : undefined}
          />
        </section>
      )}

      {view.kind === "drafts" && (
        <section className="libraryMain">
          <DraftChecksHome
            key={`${draftAgain ? "again" : "new"} ${loaded ? workspace : ""}`}
            prefill={draftAgain}
            folders={choicesFrom(options, workspace).own}
            workspace={workspace}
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
                label="Folder name"
                initial={heading}
                onCancel={() => setRenaming(null)}
                onSubmit={(name) => {
                  setRenaming(null);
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
                  {pageTitle} {known && showsPapers && (!query.trim() || items.length > 0) && <span className="headingCount">{items.length}</span>}
                </h1>
              </div>
            )}
            {view.kind === "unfiled" && tab === "notebooks" && <Menu label="More for these notebooks" buttonClassName="iconButton" button={<More />} items={deletedNotebooks} />}
            {view.kind === "folder" && !renaming && (
              <Menu
                label={isWorkspace ? "Workspace actions" : "Folder actions"}
                buttonClassName="iconButton"
                button={<More />}
                items={[
                  ...(folderView?.team_id
                    ? [{ label: "People and settings…", hint: "Its name, and who is in the team", icon: <PeopleIcon />, onSelect: () => openTeamPopup({ kind: "team", teamId: folderView.team_id! }) }]
                    : [isWorkspace && folderView ? { label: "Edit workspace", hint: "Its name and research question", icon: <Pencil />, onSelect: () => setEditing(folderView) } : { label: "Rename", icon: <Pencil />, onSelect: () => setRenaming(view.id) }]),
                  ...(isWorkspace && !folderView?.team_id ? [] : [{
                    label: "Research question…",
                    hint: "What you want to find out with its papers",
                    icon: <BookIcon />,
                    onSelect: () => setTopicOpen(true),
                  }]),
                  { label: "New folder inside", icon: <Plus />, onSelect: () => newFolder(view.id) },
                  ...(folderView && !isWorkspace
                    ? [{ label: "Move…", hint: "Into another folder, or to another workspace", icon: <FolderIcon />, onSelect: () => setMoving(folderToMove(folderView)) }]
                    : []),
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
                  { heading: "Export" },

                  {
                    label: "Reference list",
                    hint: "In any style, or as BibTeX, RIS or CSV",
                    icon: <QuoteIcon />,
                    disabled: !folderPapers.length,
                    onSelect: () => setReferences({ name: heading, ids: folderPapers.map((p) => p.id) }),
                  },
                  {
                    label: "Notes for Obsidian",
                    hint: "A .zip: unzip it into your vault",
                    disabled: !canExport,
                    onSelect: () => void (window.location.href = folderExportUrl(view.id, "obsidian")),
                  },
                  {
                    label: "Notes for Notion",
                    hint: "A .zip: in Notion, type /zip on a page",
                    disabled: !canExport,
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
                  ...(folderView?.team_id
                    ? []
                    : [
                        "divider" as const,
                        {
                          label: isWorkspace ? "Delete workspace…" : "Delete folder…",
                          hint: isWorkspace ? "What is in it moves to Unfiled" : "What is in it moves up a level",
                          icon: <Trash />,
                          danger: true,
                          onSelect: () => setDeletingFolder(folderView ?? null),
                        },
                      ]),
                  ...(tab === "notebooks" ? ["divider" as const, ...deletedNotebooks] : []),
                ]}
              />
            )}
            <span className="headerSpacer" />
            {canAsk && <AskButton label={isWorkspace ? "Ask this workspace" : "Ask this folder"} open={asking} onToggle={() => setAsking(!asking)} />}
            {isHub && <PastChanges onUndone={reload} />}
            <span data-tour="add-paper" className="addSplit">
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  setError(null);
                  setAdding(adding === "link" ? null : "link");
                }}
              >
                <Plus /> Add
              </button>
              <Menu
                label="More ways to add: a PDF, website, notebook or draft"
                buttonClassName="button primary"
                align="end"
                button={<ChevronDown />}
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
                  "divider",
                  {
                    label: "Check a draft",
                    hint: "Its claims against your papers",
                    icon: <Pencil />,
                    onSelect: () => {
                      setDraftAgain(null);
                      go({ kind: "drafts" });
                    },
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
          <PlaceTabs tab={tab} onTab={goTab} search={search} />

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
                <button className="button" type="button" onClick={() => fileInput.current?.click()}>
                  <Upload /> Upload PDF
                </button>
                <button className="iconButton" type="button" aria-label="Cancel" title="Cancel" onClick={() => setAdding(null)}>
                  <Close />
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
              <p className="hint">{targetFolder ? `It goes into ${folderView?.name ?? heading}.` : "It goes to Unfiled."}</p>
            </form>
          )}
          {adding === "zotero" && (
            <ZoteroImport
              parentId={targetFolder}
              onClose={() => setAdding(null)}
              onImported={(folderId) => {
                void load();
                go({ kind: "folder", id: folderId });
              }}
            />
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

          {tab === "recent" && isHub && workspaceTeam && (
            <TeamShared team={workspaceTeam} paperDrag={PAPER_DRAG} onSelect={(id) => go({ kind: "teamFolder", id })} onPopup={openTeamPopup} />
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
                  <RecentList items={recent} back={`?${new URLSearchParams({ back: address })}`} folderName={folderName} canShare={canShare} actions={rowActions} onMove={moveNotebook} onError={setError} />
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
            <NotebooksHome folders={folders} place={place} query={query} loaded={loaded} onError={setError} onNew={(folderId) => newNotebook(folderId, `?${new URLSearchParams({ back: address })}`)} onFolder={(id) => go({ kind: "folder", id, tab: "notebooks" })} onMove={moveNotebook} takesIn={filedIn} />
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
          {isHub && !query && !adding && (
            <DuplicatePapers
              groups={copies.filter(({ copies: [first] }) => inWorkspace(first.paper.folder_id))}
              folderName={folderName}
              onMerged={async () => {
                await load();
                void refreshPaperTitles();
              }}
            />
          )}

          {view.kind === "folder" && !query && !adding && (
            <OftenCitedPapers
              key={view.id}
              folderId={view.id}
              papers={papers}
              onAdded={() => void load()}
            />
          )}

          {view.kind === "folder" && !query && !adding && (
            <LibraryCode
              key={`code ${view.id}`}
              folderId={view.id}
              papers={papers}
            />
          )}

          <div className="listToolbar">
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

          {query.trim() && (around.length > 1 || workspaces.length + Number(hasUnfiled) > 1) && (
            <div className="searchReach" role="group" aria-label="Search in">
              <span>Search in</span>
              {[...around].reverse().map((folder) => (
                <button key={folder.id} type="button" aria-pressed={folder.id === (wider ?? targetFolder)} onClick={() => searchIn(folder.id)}>
                  <PlaceIcon folder={folder} /> {folder.name}
                </button>
              ))}
              {view.kind === "unfiled" && (
                <button type="button" aria-pressed={!wider} onClick={() => searchIn(null)}>
                  <Tray /> Unfiled
                </button>
              )}
              {workspaces.length + Number(hasUnfiled) > 1 && (
                <button type="button" aria-pressed={wider === "all"} onClick={() => searchIn("all")}>
                  All workspaces
                </button>
              )}
            </div>
          )}

          {showsInner && (
            <ul className="folderTiles" aria-label="Folders in this one">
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

          {showsNotebooks && !inColumns && (!!query.trim() || !isHub) && (
            <FolderNotebooks
              key={viewToQuery(view)}
              list={notebooksHere}
              folderId={view.kind === "folder" ? view.id : null}
              folderName={folderName}
              searching={!!query.trim()}
              onNew={() => newNotebook(targetFolder)}
              onMove={moveNotebook}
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
              onFolder={(id) => go(id ? { kind: "folder", id } : { kind: "unfiled" })}
              takesIn={filedIn}
              folderName={folderName}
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
                  onClick={() => goTab("reviews")}
                />
              </div>
            ) : query && (insideCount > 0 || inside.error || notebooksHere.length > 0) ? null : (
              <p className="emptyState small" role="status">
                {query
                  ? inside.current || query.trim().length < 2
                    ? `Nothing in ${within.kind === "all" ? "your library" : "these papers"} matches “${query}”.`
                    : "Searching inside your papers…"
                  : statusFilter
                    ? `No papers marked ${READING_STATUS[statusFilter].toLowerCase()} here.`
                    : folderGone
                      ? "This folder is no longer there. Its papers moved up a level."
                      : view.kind === "unfiled"
                        ? "Every paper is in a workspace."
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
                    canShare={canShare}
                    actions={rowActions}
                  />
                )
              )}
            </ul>
          ) : (
            <table className="paperTable" data-tour="list">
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
            disabled={busy !== null}
            onMove={() => setMoving(papersToMove([...selection.ids]))}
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
        <TeamPopups popup={teamPopup} teams={teams} onPopup={openTeamPopup}
          // Each team comes with a workspace, which has its name.
          onChanged={async () => void (await Promise.all([loadTeams(), fetchAll()]))}
          onMade={async (team) => {
            const made = (await client.folders()).find((folder) => folder.team_id === team.id);
            if (made) go({ kind: "folder", id: made.id, tab: "recent" });
          }}
          onOpenFolder={(id, lists) => go({ kind: "teamFolder", id, lists })}
        />
      )}
      {topicOpen && folderView && (
        <FolderTopicDialog
          folder={folderView}
          folders={folders}
          onSaved={() => void run("Saving question…", async () => undefined)}
          onClose={() => setTopicOpen(false)}
        />
      )}
      {editing && (
        <EditWorkspaceDialog
          folder={editing}
          onSave={async (name, question) => {
            if (name !== editing.name) await client.renameFolder(editing.id, name);
            if (question !== (editing.topic ?? "")) {
              await client.setFolderTopic(editing.id, chosenTopic(question, editing.topic !== ""));
              questionChanged();
            }
            await reload();
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {deletingFolder && (
        <DeleteFolderDialog
          folder={deletingFolder}
          inner={descendants(folders, deletingFolder.id).length}
          onClose={() => setDeletingFolder(null)}
          onDelete={() => {
            const { id, parent_id } = deletingFolder;
            const inside = holds(folders, { kind: "folder", id });
            const empty = ![...papers, ...links, ...(writing ?? [])].some((each) => inside(each.folder_id));
            setDeletingFolder(null);
            void run("Deleting…", async () => {
              await client.deleteFolder(id);
              const next = workspaces.find((folder) => folder.id !== id);
              go(parent_id ? { kind: "folder", id: parent_id } : empty && next ? { kind: "folder", id: next.id, tab: "recent" } : { kind: "unfiled" });
            });
          }}
        />
      )}
      {creatingFolder && (
        <NewFolderDialog
          options={choicesFrom(options, creatingFolder.parent).own}
          initialParent={creatingFolder.parent}
          workspace={!creatingFolder.parent}
          loose={creatingFolder.loose}
          onCreate={createFolder}
          onClose={() => setCreatingFolder(null)}
        />
      )}
      {trashOpen && <NotebookTrash onClose={() => setTrashOpen(false)} />}
      {moving && (
        <MoveDialog
          what={moving.what}
          from={moving.things.every(({ from }) => from === moving.things[0].from) ? moving.things[0].from : workspace}
          mixed={moving.things.some(({ from }) => from !== moving.things[0].from)}
          folders={folders}
          kind={moving.kind}
          onMove={(to) => (moving.kind === "copy" ? void run("Adding…", () => moving.things[0].put(to)) : void moveThings(moving, to))}
          onClose={() => setMoving(null)}
        />
      )}
      {moved && (
        <MovedNote
          key={`${moved.what} ${moved.to}`}
          moved={moved}
          folders={folders}
          onOpen={() => {
            setMoved(null);
            go(moved.to ? { kind: "folder", id: moved.to } : moved.folder ? hub : { kind: "unfiled" });
          }}
          onUndo={moved.folder && !moved.to ? undefined : () => void putBack(moved)}
          onClose={() => setMoved(null)}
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
      {settingsOpen && (
        <SettingsDialog
          onModel={
            account?.owner === false
              ? undefined
              : () => {
                  setSettingsOpen(false);
                  setModelOpen(true);
                }
          }
          onConnect={
            canConnect
              ? () => {
                  setSettingsOpen(false);
                  setConnectOpen(true);
                }
              : undefined
          }
          connectProblem={connectProblem}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {connectOpen && <ConnectionsDialog connections={connections} onChanged={setConnections} onClose={() => setConnectOpen(false)} />}
      {modelOpen && <ModelSettingsDialog onClose={() => setModelOpen(false)} />}
      {showsTour && (
        <Tour
          id="library"
          steps={tourSteps}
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

/** One thing that is moved: where it was, and how it is put somewhere. */
interface Thing {
  from: string | null;
  folder?: boolean;
  put: (folderId: string | null) => Promise<unknown>;
}
interface Moving {
  what: string;
  kind?: React.ComponentProps<typeof MoveDialog>["kind"];
  things: Thing[];
}
interface Moved {
  what: string;
  to: string | null;
  /** It is a folder, which is a workspace once it is in none. */
  folder: boolean;
  things: Thing[];
}

const NOTE_MS = 12_000;

/** Says whether something went to a folder or to another workspace, for a while. */
function MovedNote({ moved, folders, onOpen, onUndo, onClose }: { moved: Moved; folders: Folder[]; onOpen: () => void; onUndo?: () => void; onClose: () => void }) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const timer = setTimeout(() => close.current(), NOTE_MS);
    return () => clearTimeout(timer);
  }, []);
  const path = folderPath(folders, moved.to);
  const to = path.at(-1);
  const left = !!to && moved.things.some(({ from }) => researchOf(folders, from) !== path[0].id);
  return (
    <p className="duplicateNote moveNote" role="status">
      <span>
        <strong>
          <MathText text={moved.what} />
        </strong>{" "}
        moved to{" "}
        {!to ? (
          moved.folder ? "a workspace of its own" : "Unfiled"
        ) : (
          <>
            the {to.parent_id ? "folder" : "workspace"} <strong>{to.name}</strong>
            {to.parent_id && left && ` in the workspace ${path[0].name}`}
          </>
        )}
        .
      </span>
      {(to || !moved.folder) && (
        <button type="button" className="button small" onClick={onOpen}>
          Open
        </button>
      )}
      {onUndo && (
        <button type="button" className="button small" onClick={onUndo}>
          Undo
        </button>
      )}
      <button type="button" className="iconButton small" aria-label="Dismiss" onClick={onClose}>
        <Close />
      </button>
    </p>
  );
}

/** Over the folders. What is dropped on it is in the workspace, and in no folder of it. */
function FoldersHead({ title, takes, onNew }: { title: string; takes: Drops; onNew: () => void }) {
  const drop = useDrop(takes);
  return (
    <div className={`sectionHead foldersHead ${drop.over ? "dropTarget" : ""}`} {...drop.handlers}>
      <h2>{drop.over ? "Out of its folder" : title}</h2>
      <button className="iconButton" onClick={onNew} aria-label="New folder" title="New folder">
        <FolderPlus />
      </button>
    </div>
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
  /** The papers and notebooks in each folder. */
  contents: Map<string, Content[]>;
  /** The library's address, to come back to. */
  back: string;
}

/** More than this are seen by opening the folder. */
const MOST_IN_TREE = 12;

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
  const inner = tree.folders.some((each) => each.parent_id === folder.id);
  const within = tree.contents.get(folder.id) ?? [];
  const count = [folder.id, ...descendants(tree.folders, folder.id)].reduce((sum, id) => sum + (tree.contents.get(id)?.length ?? 0), 0);
  // The way to the open folder is unfolded, until the reader folds it.
  const around = !open && folderPath(tree.folders, tree.selected).some(({ id }) => id === folder.id);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const unfolded = chosen ?? around;
  return (
    <li className="folderRow">
      <button
        className={`${open ? "active" : ""} ${drop.over ? "dropTarget" : ""}`}
        aria-current={open ? "page" : undefined}
        title={open ? "Click again to leave this folder" : undefined}
        draggable
        onDragStart={(event) => event.dataTransfer.setData(FOLDER_DRAG, folder.id)}
        onClick={() => tree.onSelect(folder.id)}
        {...drop.handlers}
      >
        <FolderIcon />
        <span className="navLabel">{folder.name}</span>
        {count > 0 && <span className="count">{count}</span>}
      </button>
      <button type="button" className="iconButton small rowFold" aria-expanded={unfolded} aria-label={`What is in ${folder.name}`} onClick={() => setChosen(!unfolded)}>
        <ChevronRight />
      </button>
      <button className="iconButton small rowAdd" aria-label={`New folder inside ${folder.name}`} title="New folder inside" onClick={() => tree.onNewSubfolder(folder.id)}>
        <Plus />
      </button>
      {unfolded && (
        <>
          <FolderTree parentId={folder.id} {...tree} />
          {within.length > 0 ? (
            <ul className="treeItems" aria-label={`Papers and notebooks in ${folder.name}`}>
              {within.slice(0, MOST_IN_TREE).map((item) => (
                <li key={item.id}>
                  <Link href={`${item.href}?${new URLSearchParams({ back: tree.back })}`} title={item.title} className={item.notebook ? "ofNotebook" : ""}>
                    {item.notebook ? <NotebookIcon /> : <DocIcon />}
                    <span>
                      <MathText text={item.title} />
                    </span>
                  </Link>
                </li>
              ))}
              {within.length > MOST_IN_TREE && (
                <li>
                  <button type="button" onClick={() => !open && tree.onSelect(folder.id)}>
                    {within.length - MOST_IN_TREE} more
                  </button>
                </li>
              )}
            </ul>
          ) : (
            !inner && <p className="treeEmpty">Empty</p>
          )}
        </>
      )}
    </li>
  );
}

interface Content {
  id: string;
  title: string;
  href: string;
  notebook: boolean;
}

/** By folder, what is right in it, by name. */
function folderContents(papers: PaperSummary[], written: NotebookSummary[]): Map<string, Content[]> {
  const found = new Map<string, Content[]>();
  const put = (folderId: string | null, content: Content) => {
    if (folderId) found.set(folderId, [...(found.get(folderId) ?? []), content]);
  };
  for (const { id, title, folder_id } of papers) put(folder_id, { id, title, href: `/papers/${id}`, notebook: false });
  for (const { id, title, folder_id } of written) put(folder_id, { id, title: title || "Untitled notebook", href: `/notebooks/${id}`, notebook: true });
  for (const list of found.values()) list.sort((a, b) => a.title.localeCompare(b.title));
  return found;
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
