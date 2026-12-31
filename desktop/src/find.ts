// Find in Page, which a browser has and Electron leaves to the app: a small bar at the top right, under the page's own.

import { WebContentsView, type BrowserWindow } from "electron";
import { join } from "node:path";

const SIZE = { width: 340, height: 44 };

export class Finder {
  private bar: WebContentsView | null = null;

  constructor(private readonly window: BrowserWindow) {
    window.webContents.on("found-in-page", (_, { activeMatchOrdinal, matches }) =>
      this.bar?.webContents.send("found", activeMatchOrdinal, matches),
    );
    // Another page has other words.
    window.webContents.on("did-navigate", () => this.close());
    window.webContents.on("did-navigate-in-page", () => this.close());
    window.on("resize", () => this.place());
    window.on("closed", () => this.bar?.webContents.close());
  }

  open(): void {
    if (!this.bar) {
      const bar = new WebContentsView({ webPreferences: { sandbox: true, preload: join(__dirname, "find-preload.js") } });
      this.bar = bar;
      bar.webContents.on("ipc-message", (_, channel, text: string, forward: boolean, again: boolean) => {
        if (channel === "close" || (channel === "find" && !text)) this.window.webContents.stopFindInPage("clearSelection");
        if (channel === "close") this.close();
        // `findNext` starts a new search, whatever its name says.
        else if (channel === "find" && text) this.window.webContents.findInPage(text, { forward, findNext: !again });
      });
      void bar.webContents.loadFile(join(__dirname, "find.html"));
      this.window.contentView.addChildView(bar);
      this.place();
    }
    this.bar.webContents.focus();
    this.bar.webContents.send("focus");
  }

  next(forward: boolean): void {
    if (this.bar) this.bar.webContents.send("next", forward);
    else this.open();
  }

  close(): void {
    const bar = this.bar;
    if (!bar || this.window.isDestroyed()) return;
    this.bar = null;
    this.window.webContents.stopFindInPage("keepSelection");
    this.window.contentView.removeChildView(bar);
    bar.webContents.close();
    this.window.webContents.focus();
  }

  private place(): void {
    const { width } = this.window.getContentBounds();
    this.bar?.setBounds({ x: Math.max(0, width - SIZE.width - 16), y: 56, ...SIZE });
  }
}
