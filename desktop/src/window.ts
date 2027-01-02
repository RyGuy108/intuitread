import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { app, BrowserWindow, clipboard, dialog, Menu, screen, session, shell, type MenuItemConstructorOptions, type WebContents } from "electron";

import { recall, remember, type Place } from "./files";
import { Finder } from "./find";
import { TOKEN_HEADER, type Front } from "./front";
import { pageOf } from "./links";

const SIZE = { width: 1360, height: 900 };
/** What a page may use without asking. Everything else is refused. */
const PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

/** Tells the page that it is being left, and waits until what it then sends has been answered. */
const SAVE_NOW = `(async () => {
  const real = window.fetch;
  const sent = [];
  window.fetch = (...args) => {
    const answer = real(...args);
    sent.push(answer);
    return answer;
  };
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await Promise.allSettled(sent);
})()`;

/** Papers and notebooks in windows of their own, by the name that the page gave each. */
const popouts = new Map<string, BrowserWindow>();
const PLACES_KEPT = 100;
const mac = process.platform === "darwin";
let leaving = false;
let stopping = false;
app.on("before-quit", () => (leaving = true));
app.on("will-quit", () => (stopping = true));
app.on("activate", () => {
  if (!isQuitting()) leaving = false;
});

/** A page that closes its own window would otherwise be gone before anything is saved. */
const CLOSE = "close-this-window";
const CLOSE_AS_THE_BUTTON_DOES = `window.close = () => void window.open("about:blank", "${CLOSE}")`;

/** The menu, which has no bar of its own on Windows and Linux: pages have a button for it, and so has Alt. */
const MENU = "app-menu";
function showMenu(window: BrowserWindow, at?: { x: number; y: number }): void {
  if (!window.isDestroyed()) Menu.getApplicationMenu()?.popup({ window, ...at });
}

/** A page has laid out what is to be a PDF in a frame of its own (frontend/src/lib/print.ts). */
const PDF = "save-pdf-now";
const PDF_FRAME = "save-pdf";
const LETTER = ["US", "CA", "MX", "PH", "CO", "CL", "VE"];
async function savePdf(window: BrowserWindow): Promise<void> {
  const frame = window.webContents.mainFrame.frames.findLast((each) => each.name === PDF_FRAME);
  if (!frame) return;
  try {
    const title = String(await frame.executeJavaScript("document.title"));
    const data = await frame.printToPDF({
      pageSize: LETTER.includes(app.getLocaleCountryCode()) ? "Letter" : "A4",
      preferCSSPageSize: true,
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    });
    const name = title.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Notebook";
    const { filePath } = await dialog.showSaveDialog(window, { defaultPath: join(app.getPath("downloads"), `${name}.pdf`), filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (filePath) await writeFile(filePath, data);
  } catch (error) {
    void ask({ type: "error", message: "The PDF could not be saved", detail: (error as Error).message });
  } finally {
    if (!frame.isDestroyed()) void frame.executeJavaScript('window.dispatchEvent(new Event("afterprint"))').catch(() => {});
  }
}

/** As high as the bar at the top of the pages, which takes the place of a title bar. */
const BAR = 48;
/** The window's buttons lie on the page's bar, and are as dark or light as its theme needs. */
const buttons = (background: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16)) as [number, number, number];
  return { color: "#00000000", symbolColor: r * 0.3 + g * 0.59 + b * 0.11 < 128 ? "#c9c9cd" : "#55555a", height: BAR };
};

const finders = new WeakMap<BrowserWindow, Finder>();
export const finderOf = (window: BrowserWindow) => finders.get(window);
const closing = new WeakSet<BrowserWindow>();
/** Its windows are saving, or are gone and the library is being closed. Nothing may open then, or the app stays. */
export const isQuitting = () => stopping || (leaving && BrowserWindow.getAllWindows().some((each) => closing.has(each)));

/** The window in front, or any other that is open or still loading. */
export function currentWindow(): BrowserWindow | undefined {
  const open = BrowserWindow.getAllWindows().filter((each) => finders.has(each) && !closing.has(each));
  return open.find((each) => each.isFocused()) ?? open[0];
}

/** A window for the library, which may go to another page. A paper or notebook that was popped out stays. */
export function mainWindow(): BrowserWindow | undefined {
  const open = BrowserWindow.getAllWindows().filter((each) => finders.has(each) && !closing.has(each) && !isPopout(each));
  return open.find((each) => each.isFocused()) ?? open[0];
}
const isPopout = (window: BrowserWindow) => [...popouts.values()].includes(window);

/** A page that is still opening can go somewhere itself just then, which drops what was asked for. */
export async function visit(window: BrowserWindow, url: string): Promise<void> {
  const { webContents } = window;
  let there = false;
  const arrived = (_: unknown, at: string) => void (there ||= at === url);
  webContents.on("did-navigate", arrived);
  for (let tried = 0; tried < 3 && !there && !window.isDestroyed() && !isQuitting(); tried++) {
    await webContents.loadURL(url).catch(() => {});
    if (!there && !window.isDestroyed() && webContents.isLoadingMainFrame()) {
      await new Promise<void>((resolve) => {
        webContents.once("did-stop-loading", resolve);
        webContents.once("destroyed", resolve);
      });
    }
  }
  if (!window.isDestroyed()) webContents.off("did-navigate", arrived);
}

export function raise(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  window.show();
  // Elsewhere this would bring the first window forward, whichever that is.
  if (mac) app.focus({ steal: true });
  window.focus();
}

/**
 * A message with buttons. It belongs to a window where there is one: on a Mac everything else in the
 * app, its server too, would otherwise stand still until it is answered.
 */
export function ask(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  if (isQuitting()) return Promise.resolve({ response: options.cancelId ?? 0, checkboxChecked: false });
  const window = currentWindow();
  if (!window) return dialog.showMessageBox(options);
  if (!window.isVisible()) window.show();
  return dialog.showMessageBox(window, options);
}

/** Before the first window: the app's own pages carry its secret, and get few permissions. */
export function setUpSession(front: Front, token: string): void {
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${front.url}/*`] }, ({ requestHeaders }, callback) =>
    callback({ requestHeaders: { ...requestHeaders, [TOKEN_HEADER]: token } }),
  );
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(contents.getURL().startsWith(`${front.url}/`) && PERMISSIONS.has(permission)),
  );
}

/** Only web pages and email addresses. A link in a PDF could name a file or another program. */
export function openOutside(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
}

const ours = (front: Front, url: string) => url === front.url || url.startsWith(`${front.url}/`);

export function openWindow(front: Front, path = "/"): BrowserWindow {
  const beside = mainWindow();
  const { bounds, maximized } = recall();
  const place = !beside && bounds && onScreen(bounds) ? bounds : beside ? besides(beside, SIZE) : SIZE;
  const window = makeWindow(front, path, place);
  if (!beside && maximized) window.maximize();
  window.once("ready-to-show", () => window.show());
  window.on("close", () => {
    if (!window.isMinimized() && !window.isFullScreen()) remember({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
  });
  return window;
}

interface PopOut {
  /** The same thing has the same name each time, such as "paper-<id>". */
  name: string;
  path: string;
  size?: Partial<Electron.Rectangle>;
  from?: BrowserWindow;
  /** Open it behind the window in front. */
  quietly?: boolean;
}

/** A window for one paper or notebook. If it has one already, that comes to the front. */
export function popOut(front: Front, { name, path, size, from, quietly }: PopOut): void {
  const open = popouts.get(name);
  // One that is closing is still saving, and the new one has to read what was saved.
  if (open && closing.has(open)) return void open.once("closed", () => popOut(front, { name, path, size, from, quietly }));
  if (open) {
    goTo(open, front.url + path);
    return raise(open);
  }
  const places = recall().places ?? {};
  const last = places[name];
  // A new one is as large as the last of its kind.
  const kind = name.split("-")[0];
  // Unless the page says where, as it does when the reader pops out a paper.
  const said = size?.x !== undefined && size.y !== undefined && size.width && size.height ? (size as Electron.Rectangle) : undefined;
  const alike = Object.keys(places).findLast((each) => each.split("-")[0] === kind);
  const wanted = (alike && places[alike]?.bounds) || { width: size?.width ?? SIZE.width, height: size?.height ?? SIZE.height };
  const free = from ? besides(from, wanted) : { width: wanted.width, height: wanted.height };
  const window = makeWindow(front, path, [last?.bounds, said].find((each) => each && onScreen(each)) ?? free);
  popouts.set(name, window);
  if (last?.maximized) window.maximize();
  if (last?.onTop) window.setAlwaysOnTop(true);
  window.once("ready-to-show", () => (quietly ? window.showInactive() : window.show()));
  const { webContents } = window;
  const keepPath = () => {
    if (!closing.has(window) && ours(front, webContents.getURL())) remember({ poppedOut: { ...recall().poppedOut, [name]: webContents.getURL().slice(front.url.length) } });
  };
  webContents.on("did-navigate", keepPath);
  webContents.on("did-navigate-in-page", (_, __, whole) => whole && keepPath());
  window.on("close", () => {
    if (!window.isMinimized() && !window.isFullScreen()) keepPlace(name, { bounds: window.getNormalBounds(), maximized: window.isMaximized(), onTop: window.isAlwaysOnTop() });
    // Quitting closes them all, and they come back the next time.
    if (!leaving) forget(name);
  });
  window.on("closed", () => popouts.delete(name));
}

/** The windows that were popped out when the app was quit. */
export function popOutAgain(front: Front): void {
  for (const [name, path] of Object.entries(recall().poppedOut ?? {})) popOut(front, { name, path, quietly: true });
}

/** Closes them for good, as when another library takes the place of theirs. */
export function closePopouts(): void {
  for (const window of popouts.values()) window.destroy();
  remember({ poppedOut: {} });
}

function forget(name: string): void {
  const { [name]: _, ...others } = recall().poppedOut ?? {};
  remember({ poppedOut: others });
}

function keepPlace(name: string, place: Place): void {
  const { [name]: _, ...others } = recall().places ?? {};
  remember({ places: Object.fromEntries([...Object.entries(others), [name, place]].slice(-PLACES_KEPT)) });
}

/** To another page only if it is another: loading the same one again would lose the place in it. */
function goTo(window: BrowserWindow, url: string): void {
  const [now, next] = [new URL(window.webContents.getURL() || "about:blank"), new URL(url)];
  if (now.origin !== next.origin || now.pathname !== next.pathname || now.search !== next.search) void window.loadURL(url).catch(() => {});
  else if (next.hash && now.hash !== next.hash) void window.webContents.executeJavaScript(`location.hash = ${JSON.stringify(next.hash)}`).catch(() => {});
}

/** Shows a page in the window that was popped out for it, or says that there is none. */
export function showPoppedOut(front: Front, path: string): boolean {
  const wanted = new URL(path, front.url);
  const window = [...popouts.values()].find((each) => !closing.has(each) && new URL(each.webContents.getURL() || "about:blank").pathname === wanted.pathname);
  if (!window) return false;
  // A link to a passage goes there; one to the paper finds it as it was left.
  if (wanted.search) {
    wanted.searchParams.set("window", "1");
    goTo(window, wanted.href);
  }
  raise(window);
  return true;
}

function makeWindow(front: Front, path: string, place: Partial<Electron.Rectangle>): BrowserWindow {
  const background = recall().background ?? "#0a0a0b"; // the dark theme, which the pages start in
  const window = new BrowserWindow({
    ...SIZE,
    ...place,
    minWidth: 480,
    minHeight: 420,
    show: false,
    title: "IntuitRead",
    backgroundColor: background,
    titleBarStyle: "hidden",
    titleBarOverlay: mac ? { height: BAR } : buttons(background),
    ...(mac ? { trafficLightPosition: { x: 16, y: 17 } } : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
  });
  finders.set(window, new Finder(window));

  const { webContents } = window;
  const follow = (url: string) => {
    const page = pageOf(url);
    if (page) front.onLink(page);
    else openOutside(url);
  };
  if (!mac) {
    window.setMenuBarVisibility(false); // its shortcuts still work
    let alone = false;
    webContents.on("before-input-event", (_, { type, key }) => {
      if (type === "keyUp" && key === "Alt" && alone) showMenu(window, { x: 12, y: BAR });
      alone = type === "keyDown" && key === "Alt";
    });
  }
  const named = (name: string) => /^[a-z]+-[\w.-]{1,100}$/i.test(name);
  webContents.on("dom-ready", () => void webContents.executeJavaScript(CLOSE_AS_THE_BUTTON_DOES).catch(() => {}));
  webContents.setWindowOpenHandler(({ url, frameName, features }) => {
    if (frameName === CLOSE) {
      setImmediate(() => !window.isDestroyed() && window.close());
      return { action: "deny" };
    }
    if (frameName === MENU) {
      const { x, y } = sizeIn(features)!;
      setImmediate(() => showMenu(window, x !== undefined && y !== undefined ? { x, y } : undefined));
      return { action: "deny" };
    }
    if (frameName === PDF) {
      void savePdf(window);
      return { action: "deny" };
    }
    if (ours(front, url)) {
      const page = url.slice(front.url.length);
      // At "/" this only asks for the library's window, where someone may be reading.
      const main = frameName === "main" && mainWindow();
      if (main) {
        if (page !== "/") goTo(main, url);
        raise(main);
      }
      else if (named(frameName)) popOut(front, { name: frameName, path: page, size: sizeIn(features), from: window });
      else openWindow(front, page);
    }
    // The ChatGPT sign-in opens an empty tab at the click, and gives it an address a moment later.
    else if (url === "" || url === "about:blank") return { action: "allow", overrideBrowserWindowOptions: { show: false } };
    else follow(url);
    return { action: "deny" };
  });
  webContents.on("did-create-window", (tab) => {
    const leave = (event: { preventDefault: () => void; url: string }) => {
      event.preventDefault();
      follow(event.url);
      setImmediate(() => !tab.isDestroyed() && tab.destroy());
    };
    tab.webContents.on("will-navigate", leave);
    tab.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  webContents.on("will-navigate", (event) => {
    if (ours(front, event.url)) return;
    event.preventDefault();
    follow(event.url);
  });
  webContents.on("context-menu", (_, params) => contextMenu(webContents, params)?.popup({ window }));
  webContents.on("did-change-theme-color", (_, color) => {
    if (!color) return;
    remember({ background: color });
    if (!mac) window.setTitleBarOverlay(buttons(color));
  });
  webContents.on("render-process-gone", (_, { reason }) => reason !== "clean-exit" && !window.isDestroyed() && webContents.reload());

  let saved = false;
  window.on("close", (event) => {
    if (saved || webContents.isCrashed()) return;
    // The page saves what was just typed when it is told that it is being left.
    event.preventDefault();
    if (closing.has(window)) return;
    closing.add(window);
    window.hide();
    // A page that hangs can't save anything, and must not keep the app from quitting.
    const enough = new Promise((resolve) => setTimeout(resolve, 5_000));
    void Promise.race([webContents.executeJavaScript(SAVE_NOW).then(() => front.saved(3_000)), enough])
      .catch(() => {})
      .finally(() => {
        // What the page itself remembers is otherwise written some seconds later.
        webContents.session.flushStorageData();
        saved = true;
        if (!window.isDestroyed()) window.destroy();
      });
  });
  void window.loadURL(front.url + path).catch(() => {});
  return window;
}

/** From what a page asks for, as in "popup,width=900,height=800,left=0,top=0". */
function sizeIn(features: string): PopOut["size"] {
  const asked = (what: string) => {
    const value = new RegExp(`(?:^|[,\\s])(?:inner)?${what}=(-?\\d+)`, "i").exec(features)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  const [width, height] = [asked("width"), asked("height")];
  return { x: asked("left"), y: asked("top"), width: width && Math.max(width, 480), height: height && Math.max(height, 420) };
}

/** To the right of a window or to its left, if there is room on that screen, or else a step over it. */
function besides(window: BrowserWindow, { width, height }: { width: number; height: number }): Electron.Rectangle {
  const at = window.getBounds();
  const { workArea } = screen.getDisplayMatching(at);
  const tall = Math.min(height, workArea.height);
  const y = Math.max(workArea.y, Math.min(at.y, workArea.y + workArea.height - tall));
  const wide = Math.min(width, workArea.width);
  if (at.x + at.width + wide <= workArea.x + workArea.width) return { x: at.x + at.width, y, width: wide, height: tall };
  if (at.x - wide >= workArea.x) return { x: at.x - wide, y, width: wide, height: tall };
  return {
    x: Math.max(workArea.x, Math.min(at.x + 32, workArea.x + workArea.width - wide)),
    y: Math.max(workArea.y, Math.min(at.y + 32, workArea.y + workArea.height - tall)),
    width: wide,
    height: tall,
  };
}

function onScreen(bounds: Electron.Rectangle): boolean {
  const { workArea } = screen.getDisplayMatching(bounds);
  const across = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x);
  return across > 100 && bounds.y >= workArea.y - 10 && bounds.y < workArea.y + workArea.height - 50;
}

function contextMenu(contents: WebContents, params: Electron.ContextMenuParams): Menu | null {
  const items: MenuItemConstructorOptions[] = [];
  const add = (...more: MenuItemConstructorOptions[]) => {
    if (items.length && more.length) items.push({ type: "separator" });
    items.push(...more);
  };
  if (params.misspelledWord) {
    add(
      ...params.dictionarySuggestions.map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
      { label: "Add to Dictionary", click: () => void contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
    );
  }
  if (/^https?:/.test(params.linkURL)) {
    add({ label: "Copy Link", click: () => clipboard.writeText(params.linkURL) });
  }
  if (params.isEditable) add({ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" });
  else if (params.selectionText.trim()) {
    add({ role: "copy" });
    if (mac) add({ label: "Look Up", click: () => contents.showDefinitionForSelection() });
  }
  return items.length ? Menu.buildFromTemplate(items) : null;
}
