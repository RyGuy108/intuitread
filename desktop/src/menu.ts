import { app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions } from "electron";

import { logFile } from "./files";
import { finderOf, openOutside } from "./window";

interface Actions {
  openPdf: () => void;
  newWindow: () => void;
  fromDocker: () => void;
  showLibrary: () => void;
  openSettings: () => void;
  claude: () => void;
  updates: () => void;
}

const ON_TOP = "on-top";
// The menu is one for all windows, so its tick follows the one in front.
app.on("browser-window-focus", (_, window) => {
  const item = Menu.getApplicationMenu()?.getMenuItemById(ON_TOP);
  if (item) item.checked = window.isAlwaysOnTop();
});

const mac = process.platform === "darwin";

export function buildMenu(actions: Actions): Menu {
  const current = () => BrowserWindow.getFocusedWindow() ?? undefined;
  const history = (move: "goBack" | "goForward") => () => current()?.webContents.navigationHistory[move]();
  const finder = () => {
    const window = current();
    return window && finderOf(window);
  };
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const updates: MenuItemConstructorOptions = { label: "Check for Updates…", click: actions.updates };
  return Menu.buildFromTemplate([
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [{ role: "about" }, updates, separator, { role: "services" }, separator, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, separator, { role: "quit" }],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "Add PDFs…", accelerator: "CmdOrCtrl+O", click: actions.openPdf },
        { label: "New Window", accelerator: "CmdOrCtrl+N", click: actions.newWindow },
        separator,
        { label: "Bring Over Library from Docker…", click: actions.fromDocker },
        { label: "Show Library Folder", click: actions.showLibrary },
        { label: "Open Settings File", click: actions.openSettings },
        separator,
        mac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        separator,
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "selectAll" },
        separator,
        { label: "Find in Page…", accelerator: "CmdOrCtrl+F", click: () => finder()?.open() },
        { label: "Find Next", accelerator: "CmdOrCtrl+G", click: () => finder()?.next(true) },
        { label: "Find Previous", accelerator: "CmdOrCtrl+Shift+G", click: () => finder()?.next(false) },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Back", accelerator: mac ? "Cmd+[" : "Alt+Left", click: history("goBack") },
        { label: "Forward", accelerator: mac ? "Cmd+]" : "Alt+Right", click: history("goForward") },
        { role: "reload" },
        separator,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        separator,
        { role: "togglefullscreen" },
        {
          id: ON_TOP,
          label: "Keep Window on Top",
          type: "checkbox",
          click: (item) => current()?.setAlwaysOnTop(item.checked),
        },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions]),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        // The page shows the popup (frontend/src/lib/feedback.ts).
        {
          label: "Send Feedback…",
          click: () => void current()?.webContents.executeJavaScript('window.dispatchEvent(new CustomEvent("intuitread:feedback"))').catch(() => {}),
        },
        { label: "Use from Claude…", click: actions.claude },
        { label: "IntuitRead on GitHub", click: () => openOutside("https://github.com/RyGuy108/intuitread") },
        { label: "Show Log File", click: () => shell.showItemInFolder(logFile()) },
        ...(mac ? [] : [separator, updates, { role: "about" } as MenuItemConstructorOptions]),
      ],
    },
  ]);
}
