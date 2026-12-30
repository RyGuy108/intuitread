import { BrowserWindow, clipboard, dialog, Menu, screen, session, shell, type MenuItemConstructorOptions, type WebContents } from "electron";

import { recall, remember } from "./files";
import { Finder } from "./find";
import { TOKEN_HEADER, type Front } from "./front";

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

const finders = new WeakMap<BrowserWindow, Finder>();
export const finderOf = (window: BrowserWindow) => finders.get(window);
const closing = new WeakSet<BrowserWindow>();

/** The window in front, or any other that is open or still loading. */
export function currentWindow(): BrowserWindow | undefined {
  const open = BrowserWindow.getAllWindows().filter((each) => finders.has(each) && !closing.has(each));
  return open.find((each) => each.isFocused()) ?? open[0];
}

/**
 * A message with buttons. It belongs to a window where there is one: on a Mac everything else in the
 * app, its server too, would otherwise stand still until it is answered.
 */
export function ask(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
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

export function openWindow(front: Front, path = "/"): BrowserWindow {
  const first = BrowserWindow.getAllWindows().length === 0;
  const { bounds, maximized, background } = recall();
  const window = new BrowserWindow({
    ...SIZE,
    ...(first && bounds && onScreen(bounds) ? bounds : {}),
    minWidth: 480,
    minHeight: 420,
    show: false,
    title: "IntuitRead",
    backgroundColor: background ?? "#f7f7f6",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true },
  });
  if (first && maximized) window.maximize();
  window.once("ready-to-show", () => window.show());
  finders.set(window, new Finder(window));

  const { webContents } = window;
  const ours = (url: string) => url === front.url || url.startsWith(`${front.url}/`);
  webContents.setWindowOpenHandler(({ url }) => {
    if (ours(url)) openWindow(front, url.slice(front.url.length));
    // The ChatGPT sign-in opens an empty tab at the click, and gives it an address a moment later.
    else if (url === "" || url === "about:blank") return { action: "allow", overrideBrowserWindowOptions: { show: false } };
    else openOutside(url);
    return { action: "deny" };
  });
  webContents.on("did-create-window", (tab) => {
    const follow = (event: { preventDefault: () => void; url: string }) => {
      event.preventDefault();
      openOutside(event.url);
      setImmediate(() => !tab.isDestroyed() && tab.destroy());
    };
    tab.webContents.on("will-navigate", follow);
    tab.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  webContents.on("will-navigate", (event) => {
    if (ours(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  webContents.on("context-menu", (_, params) => contextMenu(webContents, params)?.popup({ window }));
  webContents.on("did-change-theme-color", (_, color) => color && remember({ background: color }));
  webContents.on("render-process-gone", (_, { reason }) => reason !== "clean-exit" && !window.isDestroyed() && webContents.reload());

  let saved = false;
  window.on("close", (event) => {
    if (!window.isMinimized() && !window.isFullScreen()) remember({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
    if (saved || webContents.isCrashed()) return;
    // The page saves what was just typed when it is told that it is being left.
    event.preventDefault();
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
    if (process.platform === "darwin") add({ label: "Look Up", click: () => contents.showDefinitionForSelection() });
  }
  return items.length ? Menu.buildFromTemplate(items) : null;
}
