// The app as people get it, installed: INTUITREAD_APP names its program. What an app may be told to
// do is locked when it is packaged, so this looks at it from outside, as at any browser.
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { Desk, mySummary, PAPER, TITLE } from "./app";

const program = process.env.INTUITREAD_APP ?? "";
const extra = (process.env.INTUITREAD_APP_ARGS ?? "").split(" ").filter(Boolean);
const PORT = 21999;

test.skip(!program, "INTUITREAD_APP does not name an installed app");

async function open(desk: Desk, args: string[] = []): Promise<{ app: ChildProcess; page: Page; quit: () => Promise<void> }> {
  const env: Record<string, string | undefined> = { ...process.env, LC_ALL: "C.UTF-8" };
  const app = spawn(program, [...extra, `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(desk.folder, "data")}`, ...args], { stdio: "inherit", env });
  let browser!: Browser;
  await expect(async () => {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    expect(browser.contexts()[0]!.pages().length).toBeGreaterThan(0);
  }).toPass({ timeout: 120_000 });
  const page = browser.contexts()[0]!.pages()[0]!;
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

test("the installed app reads a PDF, keeps a note and lets Claude in", async () => {
  test.setTimeout(300_000);
  const desk = new Desk();
  const first = await open(desk, [desk.file("paper.pdf", PAPER)]);
  try {
    await first.page.waitForURL(/\/papers\/[0-9a-f]{32}$/, { timeout: 120_000 });
    await first.page.getByRole("button", { name: "Skip" }).click();
    await expect(first.page.locator("canvas").first()).toBeVisible();
    if (process.env.SCREENSHOT) await first.page.screenshot({ path: process.env.SCREENSHOT });
    await claude(desk);
    // Closed at once, before the page saves by itself.
    await (await mySummary(first.page)).fill("Kept by the installed app.");
    await first.quit();
  } finally {
    if (first.app.exitCode === null) first.app.kill("SIGKILL");
    console.log(readFileSync(join(desk.folder, "data/server.log"), "utf8").split("\n").filter((line) => !line.includes("request complete")).join("\n"));
  }

  const second = await open(desk);
  try {
    await second.page.getByRole("button", { name: "Skip" }).click();
    await second.page.getByText(TITLE).first().click();
    await expect(await mySummary(second.page)).toHaveValue("Kept by the installed app.");
    await second.quit();
  } finally {
    if (second.app.exitCode === null) second.app.kill("SIGKILL");
  }
});

/** As the settings that the app writes for Claude Desktop say. */
async function claude(desk: Desk): Promise<void> {
  const resources = [join(dirname(program), "resources"), join(dirname(program), "../Resources")].find((each) => existsSync(join(each, "server")));
  const python = resources && join(resources, "server/python", process.platform === "win32" ? "python.exe" : "bin/python3.12");
  const [command, args] = python ? [python, ["-P", "-s", "-E", "-B", "-X", "utf8", "-m", "intuitread_mcp"]] : [program, [...extra, "--mcp"]];
  const server = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, INTUITREAD_CONNECTION: join(desk.folder, "data/connection.json") } });
  const lines: AsyncIterator<string> = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  // An AppImage can say something of its own first, which Claude skips as well.
  const next = async (id: number): Promise<string> => {
    for (;;) {
      const { done, value } = await lines.next();
      if (done) throw new Error("the MCP server stopped");
      if (value.includes(`"id":${id},`)) return value;
    }
  };
  await next(1);
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "search_library", arguments: {} } });
  expect(await next(2)).toContain(TITLE);
  const gone = new Promise((resolve) => server.once("exit", resolve));
  server.stdin.end();
  await gone;
}
