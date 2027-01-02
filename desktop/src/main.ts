import { app, BrowserWindow, dialog, Menu, shell } from "electron";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";

import { MCP_SWITCH, offerClaude, runMcpServer } from "./claude";
import { bringOverFromDocker, offerDockerOnce, showLibraryFolder } from "./docker";
import { connectionFile, libraryFolder, settingsFile, writePrivate } from "./files";
import { openFront, TOKEN_HEADER, type Front } from "./front";
import { LINKS_URL, pageOf } from "./links";
import { buildMenu } from "./menu";
import { Backend, LibraryError, log, Website } from "./servers";
import { checkForUpdates, keepUpToDate } from "./updates";
import { ask, closePopouts, currentWindow, isQuitting, mainWindow, openWindow, popOutAgain, raise, setUpSession, showPoppedOut } from "./window";

const token = randomBytes(32).toString("hex");
let front: Front;
/** The library is open, and its pages can be shown. */
let ready = false;
let quitting = false;
/** The reader asked to quit, and the windows are saving before they close. */
let leaving = false;
/** The library itself. At "/" a new window goes on where the last one was. */
const LIBRARY = "/?fresh=1";
/** PDFs opened with the app before it was ready for them. */
const waiting: string[] = [];
/** A link opened with the app before it was ready for it. */
let waitingLink: string | null = null;

const backend: Backend = new Backend(token, () => front.url, (error) => void cannotGoOn(error, () => backend.start()));
const website: Website = new Website((error) => void cannotGoOn(error, () => website.start()));

/** The PDFs among what the app was started with. Linux gives them as addresses of files. */
const pdfsIn = (argv: string[]) =>
  argv
    .slice(1)
    .map((each) => (each.startsWith("file://") ? fileURLToPath(each) : each))
    .filter(isPdf);
const linkIn = (argv: string[]) => argv.map(pageOf).find((page) => page !== null) ?? null;
const isPdf = (path: string) => extname(path).toLowerCase() === ".pdf" && existsSync(path);
const api = (path: string, init: RequestInit = {}) => fetch(`${front.url}/api/v1${path}`, { ...init, headers: { ...init.headers, [TOKEN_HEADER]: token } });

function showWindow(path?: string): void {
  if (isQuitting()) return;
  if (path && showPoppedOut(front, path)) return;
  const window = mainWindow();
  if (!window) return void openWindow(front, path);
  // Loading the paper that is there would lose the place in it. The library has to show what is new.
  if (path && (path === "/" || path === LIBRARY || window.webContents.getURL() !== front.url + path)) void window.loadURL(front.url + path).catch(() => {});
  raise(window);
}

/** Adds PDFs to the library. One is opened; several are shown in the library. */
async function addPdfs(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const added: string[] = [];
  const failed: string[] = [];
  for (const path of paths) {
    try {
      const form = new FormData();
      form.set("file", new Blob([await readFile(path)], { type: "application/pdf" }), basename(path));
      const answer = await api("/papers/upload", { method: "POST", body: form });
      const said = (await answer.json()) as { id: string; detail?: unknown };
      if (!answer.ok) throw new Error(typeof said.detail === "string" ? said.detail : "it could not be read");
      added.push(said.id);
    } catch (error) {
      failed.push(`${basename(path)}: ${(error as Error).message}`);
    }
  }
  if (added.length) showWindow(added.length === 1 && !failed.length ? `/papers/${added[0]}` : LIBRARY);
  if (failed.length) await ask({ type: "warning", message: "Not every PDF was added", detail: failed.join("\n") });
}

function openPdfs(paths: string[]): void {
  if (front) void addPdfs(paths);
  else waiting.push(...paths);
}

function openLink(page: string): void {
  if (ready) showWindow(page);
  else waitingLink = page;
}

async function choosePdfs(): Promise<void> {
  const { filePaths } = await dialog.showOpenDialog({ filters: [{ name: "PDF", extensions: ["pdf"] }], properties: ["openFile", "multiSelections"] });
  await addPdfs(filePaths);
}

const library = {
  async paperCount(): Promise<number> {
    const answer = await api("/papers");
    if (!answer.ok) throw new Error("the library did not answer");
    return ((await answer.json()) as unknown[]).length;
  },
  async whileClosed(work: () => Promise<void>): Promise<void> {
    // Leaving the pages saves what was just typed, in the library it belongs to.
    const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
    await Promise.all(windows.map((window) => window.loadURL("about:blank").catch(() => {})));
    await front.saved(5_000);
    await backend.stop();
    try {
      await work();
    } finally {
      await backend.start();
      closePopouts();
      for (const window of windows) {
        if (window.isDestroyed()) continue;
        void window
          .loadURL(front.url)
          .then(() => window.webContents.navigationHistory.clear())
          .catch(() => {});
      }
    }
  },
};

const SETTINGS = `# Extra settings for IntuitRead. Quit and open the app after changing them.
# The AI model and its key are chosen in the app, under "AI model". What is here is for the rest.
# Take away the # in front of a line to use it.

# A free key from https://openalex.org/settings/api allows ten times as many searches a day:
# OPENALEX_API_KEY=

# A free key from https://www.semanticscholar.org/product/api keeps searches from being turned away:
# SEMANTIC_SCHOLAR_API_KEY=

# Your email address gets citation details faster from Crossref, which then sees it:
# CROSSREF_MAILTO=
`;

function openSettings(): void {
  if (!existsSync(settingsFile())) writePrivate(settingsFile(), SETTINGS);
  void shell.openPath(settingsFile());
}

async function cannotGoOn(error: Error, again: () => Promise<unknown>): Promise<void> {
  if (quitting) return;
  const known = error instanceof LibraryError;
  const { response } = await ask({
    type: "error",
    message: known ? "Your library could not be opened" : "IntuitRead could not start",
    detail: known ? error.message : `${error.message}\n\nYour papers and notes are safe on this computer. Restarting it may help.`,
    buttons: ["Quit", "Show Library Folder", "Try Again"],
    defaultId: 2,
    cancelId: 0,
  });
  if (response === 0) return app.quit();
  if (response === 1) await shell.openPath(libraryFolder());
  await again().catch(() => {});
  for (const window of BrowserWindow.getAllWindows()) window.webContents.reload();
}

/** A Mac app that runs from the disk image, or from where it was downloaded, is moved by the system. */
function moveToApplications(): boolean {
  if (process.platform !== "darwin" || !app.isPackaged || process.env.CI || app.isInApplicationsFolder()) return false;
  const answer = dialog.showMessageBoxSync({
    message: "Move IntuitRead to your Applications folder?",
    detail: "It works best from there.",
    buttons: ["Move to Applications", "Not Now"],
    defaultId: 0,
    cancelId: 1,
  });
  try {
    return answer === 0 && app.moveToApplicationsFolder();
  } catch {
    return false;
  }
}

async function start(): Promise<void> {
  await app.whenReady();
  if (moveToApplications()) return;
  const started = Date.now();
  front = await openFront({ token, web: () => website.ready, backend: () => backend.ready, onLink: showWindow });
  setUpSession(front, token);
  Menu.setApplicationMenu(
    buildMenu({
      openPdf: () => void choosePdfs(),
      newWindow: () => void (isQuitting() || openWindow(front, LIBRARY)),
      fromDocker: () => void bringOverFromDocker(library).catch(report),
      showLibrary: showLibraryFolder,
      openSettings,
      claude: () => void offerClaude(),
      updates: () => void checkForUpdates(true),
    }),
  );
  void backend.start().catch(() => {}); // cannotGoOn is told
  void website.start().catch(() => {});
  openWindow(front);
  popOutAgain(front);
  writePrivate(connectionFile(), JSON.stringify({ url: front.url, token, links: LINKS_URL }));
  await backend.ready;
  if (isQuitting()) return;
  ready = true;
  log().write(`ready after ${Date.now() - started} ms\n`);
  await addPdfs(waiting.splice(0));
  if (waitingLink) showWindow(waitingLink);
  waitingLink = null;
  keepUpToDate();
  await offerDockerOnce(library);
}

const report = (error: unknown) => {
  log().write(`${error instanceof Error ? error.stack : String(error)}\n`);
};

async function stop(): Promise<void> {
  rmSync(connectionFile(), { force: true });
  await backend.stop();
  website.stop();
  front?.close();
}

if (process.argv.includes(MCP_SWITCH)) {
  runMcpServer();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_, argv) => {
    const pdfs = pdfsIn(argv);
    const link = linkIn(argv);
    if (link) openLink(link);
    else if (pdfs.length) openPdfs(pdfs);
    else if (front) showWindow();
  });
  app.on("open-file", (event, path) => {
    event.preventDefault();
    if (isPdf(path)) openPdfs([path]);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    const link = pageOf(url);
    if (link) openLink(link);
  });
  app.on("activate", () => {
    if (isQuitting()) return;
    leaving = false;
    if (!front) return;
    const window = currentWindow();
    if (window) raise(window);
    else openWindow(front);
  });
  app.on("before-quit", () => (leaving = true));
  app.on("window-all-closed", () => {
    if (leaving || process.platform !== "darwin") app.quit();
  });
  app.on("will-quit", (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void stop()
      .catch(report)
      .finally(() => app.quit());
  });
  waiting.push(...pdfsIn(process.argv));
  waitingLink ??= linkIn(process.argv);
  void start().catch(report);
}
