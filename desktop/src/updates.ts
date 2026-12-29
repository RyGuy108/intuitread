// New versions come from the releases on GitHub. On Windows, and as an AppImage, the app installs
// them itself when it is quit. On a Mac that needs a signed app, and a .deb needs the reader's
// password, so there it says that there is one and opens the page to download it.

import { app, dialog, net } from "electron";
import { autoUpdater } from "electron-updater";

import { recall, remember } from "./files";
import { log } from "./servers";
import { openOutside } from "./window";

const LATEST = "https://api.github.com/repos/RyGuy108/intuitread/releases/latest";
const AGAIN_MS = 24 * 60 * 60 * 1000;
const byItself = process.platform === "win32" || !!process.env.APPIMAGE;

export function newer(version: string, than: string): boolean {
  const parts = (text: string) => text.replace(/^v/, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(version), parts(than)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

export async function checkForUpdates(asked: boolean): Promise<void> {
  if (!app.isPackaged) return;
  try {
    const answer = await net.fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
    // Nothing has been released yet.
    if (!answer.ok && answer.status !== 404) throw new Error(`GitHub answered ${answer.status}`);
    const release = answer.ok ? ((await answer.json()) as { tag_name: string; html_url: string }) : null;
    if (!release || !newer(release.tag_name, app.getVersion())) {
      if (asked) await dialog.showMessageBox({ message: "IntuitRead is up to date", detail: `This is version ${app.getVersion()}.` });
      return;
    }
    const version = release.tag_name.replace(/^v/, "");
    if (byItself) {
      autoUpdater.logger = null;
      const found = await autoUpdater.checkForUpdates();
      if (asked) await dialog.showMessageBox({ message: `Version ${version} is being downloaded`, detail: "It is installed when you quit IntuitRead." });
      await found?.downloadPromise;
      return;
    }
    if (!asked && recall().skippedUpdate === version) return;
    const { response } = await dialog.showMessageBox({
      message: `IntuitRead ${version} is out`,
      detail: "Download it and install it over this one. Your library stays as it is.",
      buttons: ["Download", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) openOutside(release.html_url);
    else remember({ skippedUpdate: version });
  } catch (error) {
    log().write(`update check failed: ${String(error)}\n`);
    if (asked) await dialog.showMessageBox({ type: "warning", message: "Could not look for a new version", detail: "Check your internet connection and try again." });
  }
}

export function keepUpToDate(): void {
  void checkForUpdates(false);
  setInterval(() => void checkForUpdates(false), AGAIN_MS).unref();
}
