import { _electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makePdf } from "./pdf";

export const TITLE = "Sparse Attention for Long Documents";
export const PAPER = makePdf([TITLE, "Transformers struggle with long inputs because attention cost grows.", "Our method reduces memory use by a factor of eight."]);

/** Where a question is typed in the reader. What was not sent is still there the next time. */
export async function question(page: Page): Promise<Locator> {
  const box = page.getByRole("textbox", { name: "Ask about this paper" });
  // A narrow window has the side panel folded to a strip.
  const way = page.getByRole("tab", { name: "Ask", exact: true }).or(page.getByRole("button", { name: "Open Ask" }));
  await box.or(way).first().waitFor();
  if (!(await box.isVisible())) await way.first().click();
  return box;
}

/** From the list of notebooks, which may show its tour first. */
export async function newNotebook(page: Page): Promise<void> {
  const start = page.getByRole("button", { name: /^(New|Start a) notebook$/ });
  // Only once the list is there, or the page being left is the one that is asked.
  await page.waitForURL(/view=notebooks/);
  await start.waitFor();
  // The tour can come up a moment after the list, over what is being clicked. It is up already or
  // not at all, and may go by itself as the notebook opens.
  await page.evaluate(() => localStorage.setItem("intuitread.tour.library", "1"));
  const skip = page.getByRole("button", { name: "Skip" });
  await page.addLocatorHandler(skip, () => skip.click({ timeout: 2_000 }).catch(() => {}), { times: 1, noWaitAfter: true });
  await start.click();
}

export class Desk {
  /** With a space and a letter that is not in ASCII, as in many people's names. */
  readonly folder = mkdtempSync(join(tmpdir(), "Zoë Reader "));
  /** The Docker version on the computer of whoever runs the tests is left alone, except where it is tested. */
  constructor({ docker = false } = {}) {
    if (docker) return;
    mkdirSync(join(this.folder, "data"));
    writeFileSync(join(this.folder, "data/app.json"), JSON.stringify({ askedAboutDocker: true }));
  }

  app!: ElectronApplication;
  page!: Page;

  file(name: string, data: Buffer | string): string {
    writeFileSync(join(this.folder, name), data);
    return join(this.folder, name);
  }

  async open(args: string[] = []): Promise<Page> {
    this.app = await _electron.launch({
      args: [".", "--no-sandbox", `--user-data-dir=${join(this.folder, "data")}`, ...args],
      env: { ...(process.env as Record<string, string>), CI: "1", LC_ALL: "C.UTF-8" },
    });
    this.page = await this.app.firstWindow();
    this.page.setDefaultNavigationTimeout(60_000); // GitHub's Windows machines are at times very slow
    return this.page;
  }

  connection(): { url: string; token: string } {
    return JSON.parse(readFileSync(join(this.folder, "data/connection.json"), "utf8")) as { url: string; token: string };
  }

  async quit(): Promise<void> {
    await this.app.close();
    expect(existsSync(join(this.folder, "data/connection.json"))).toBe(false);
  }

  /** What the app hands to the browser is written down instead. */
  async watchLinks(): Promise<() => Promise<string[]>> {
    await this.app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = opened;
      shell.openExternal = (url) => Promise.resolve(void opened.push(url));
    });
    return () => this.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  }

  /** Answers the app's questions with this button, and keeps what they said. */
  async answer(button: string): Promise<() => Promise<string[]>> {
    await this.app.evaluate(({ dialog }, wanted) => {
      const said: string[] = [];
      (globalThis as unknown as { said: string[] }).said = said;
      dialog.showMessageBox = ((...args: unknown[]) => {
        const options = args[args.length - 1] as Electron.MessageBoxOptions;
        said.push(`${options.message}\n${options.detail ?? ""}`);
        return Promise.resolve({ response: Math.max(0, options.buttons?.indexOf(wanted) ?? 0), checkboxChecked: false });
      }) as typeof dialog.showMessageBox;
    }, button);
    return () => this.app.evaluate(() => (globalThis as unknown as { said: string[] }).said);
  }

  menu(label: string): Promise<void> {
    return this.app.evaluate(({ Menu, BrowserWindow }, wanted) => {
      for (const top of Menu.getApplicationMenu()!.items) {
        for (const item of top.submenu?.items ?? []) if (item.label === wanted) return void item.click(undefined, BrowserWindow.getAllWindows()[0]);
      }
      throw new Error(`no menu item ${wanted}`);
    }, label);
  }
}
