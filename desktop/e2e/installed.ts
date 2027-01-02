// The app as people get it: a program that is told nothing and looked at from outside, as at any
// browser, because what an app may be told to do is locked when it is packaged.
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Desk } from "./app";

/** What this computer needs for any opening of the app. */
export const extra = (process.env.INTUITREAD_APP_ARGS ?? "").split(" ").filter(Boolean);
const PORT = 21999;

export async function open(program: string, desk: Desk, args: string[] = []): Promise<{ app: ChildProcess; page: Page; quit: () => Promise<void> }> {
  const env: Record<string, string | undefined> = { ...process.env, LC_ALL: "C.UTF-8" };
  const app = spawn(program, [...extra, `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(desk.folder, "data")}`, ...args], { stdio: "inherit", env });
  let browser!: Browser;
  await expect(async () => {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    expect(browser.contexts()[0]!.pages().length).toBeGreaterThan(0);
  }).toPass({ timeout: 120_000 });
  const page = browser.contexts()[0]!.pages()[0]!;
  // Without one, a button that is not there is waited for until the whole test is over.
  page.setDefaultTimeout(60_000);
  const gone = new Promise<void>((resolve) => app.once("exit", () => resolve()));
  const quit = async () => {
    const { url } = JSON.parse(readFileSync(join(desk.folder, "data/connection.json"), "utf8")) as { url: string };
    // Not window.close() in the page, which leaves out the app's own part. An AppImage can run the
    // app in a process of its own, so the app is asked for its number.
    const { processInfo } = await (await browser.newBrowserCDPSession()).send("SystemInfo.getProcessInfo");
    const pid = processInfo.find((each) => each.type === "browser")!.id;
    // As the button of the window does on Windows, and as a system that shuts down does elsewhere.
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid)]);
    else process.kill(pid, "SIGTERM");
    await gone;
    await expect.poll(() => fetch(url).then(() => "open", () => "closed")).toBe("closed");
  };
  return { app, page, quit };
}
