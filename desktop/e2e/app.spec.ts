import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { Desk, PAPER, TITLE } from "./app";
import { makePdf } from "./pdf";

let desk: Desk;
test.beforeEach(() => {
  desk = new Desk();
});
test.afterEach(async () => {
  await desk.app?.close().catch(() => {});
});

const summary = () => desk.page.getByRole("textbox", { name: "My summary" });

async function skipTour() {
  await desk.page.getByRole("button", { name: "Skip" }).click();
}

test("a PDF opened with the app is read, noted on, and still there the next time", async () => {
  await desk.open([desk.file("Zoë’s paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  const paper = desk.page.url();
  await skipTour();
  await expect(desk.page.locator("canvas").first()).toBeVisible();
  await expect(desk.page.getByText("reduces memory use").first()).toBeAttached();
  await summary().fill("Attention is made sparse, so é = mc².");
  // Closed at once, before the page saves by itself.
  await desk.quit();

  await desk.open();
  expect(new URL(desk.page.url()).origin).toBe(new URL(paper).origin);
  await skipTour(); // the library has one of its own
  await desk.page.getByText(TITLE).first().click();
  await expect(summary()).toHaveValue("Attention is made sparse, so é = mc².");
  // The tour was skipped the last time, which the page itself remembers.
  await expect(desk.page.getByRole("button", { name: "Skip" })).toBeHidden();
  expect(existsSync(join(desk.folder, "data/library/library.sqlite"))).toBe(true);
});

test("PDFs opened while the app runs go to the same library, and what can't be read is named", async () => {
  await desk.open();
  const said = await desk.answer("OK");
  await expect(desk.page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  const second = spawn(
    await desk.app.evaluate(() => process.execPath),
    [".", "--no-sandbox", `--user-data-dir=${join(desk.folder, "data")}`, desk.file("one.pdf", PAPER), desk.file("two.pdf", makePdf(["Another Paper on Memory", "It has one sentence."])), desk.file("broken.pdf", "nothing")],
    { stdio: "ignore" },
  );
  await new Promise((resolve) => second.on("exit", resolve));
  await expect(desk.page.getByText(TITLE).first()).toBeVisible({ timeout: 60_000 });
  await expect(desk.page.getByText("Another Paper on Memory").first()).toBeVisible();
  await expect.poll(async () => (await said()).join()).toContain("broken.pdf");
  expect(desk.app.windows()).toHaveLength(1);
});

test("links open in the browser, and so does the ChatGPT sign-in", async () => {
  await desk.open();
  const opened = await desk.watchLinks();
  await desk.page.evaluate(() => {
    window.open("https://arxiv.org/abs/1706.03762", "_blank", "noopener");
    window.open("file:///etc/passwd");
    // As in model-settings.tsx.
    const tab = window.open("", "_blank")!;
    setTimeout(() => (tab.location.href = "https://auth.openai.com/oauth"), 200);
  });
  await expect.poll(opened).toEqual(["https://arxiv.org/abs/1706.03762", "https://auth.openai.com/oauth"]);
  await expect.poll(() => desk.app.windows().length).toBe(1);
  await desk.page.evaluate(() => (window.location.href = "https://example.org/"));
  await expect.poll(opened).toContain("https://example.org/");
  expect(desk.page.url()).toContain("127.0.0.1");
});

test("only the app itself reaches the library", async () => {
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\//);
  const paper = desk.page.url();
  const { url, token } = desk.connection();
  expect((await fetch(`${url}/api/v1/papers`)).status).toBe(403);
  expect((await fetch(`${url}/api/v1/papers`, { headers: { "X-IntuitRead-App": "0".repeat(64) } })).status).toBe(403);
  expect((await fetch(`${url}/api/v1/papers`, { headers: { "X-IntuitRead-App": token } })).status).toBe(200);
  // A picture in a website can't move the window.
  expect((await fetch(url, { headers: { "Sec-Fetch-Dest": "image" } })).status).toBe(403);
  // A link to a page, as Claude gives it, opens in the app.
  await desk.page.goto(url);
  const visit = await new Promise<string>((resolve) => get(paper, (answer) => answer.setEncoding("utf8").once("data", resolve)));
  expect(visit).toContain("Opened in IntuitRead");
  await desk.page.waitForURL(paper);
});

test("words are found in the page, and exports are saved", async () => {
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\//);
  await skipTour();
  await desk.menu("Find in Page…");
  await expect.poll(() => desk.app.windows().length).toBe(2);
  const bar = desk.app.windows().find((each) => each.url().endsWith("find.html"))!;
  await bar.getByRole("textbox").fill("Overview");
  await expect(bar.getByText(/^1 of [1-9]/)).toBeVisible();
  await bar.getByRole("textbox").press("Escape").catch(() => {}); // it is gone before the key is up
  await expect.poll(() => desk.app.windows().length).toBe(1);

  const target = join(desk.folder, "notes.md");
  await desk.app.evaluate(({ session }, path) => session.defaultSession.once("will-download", (_, item) => item.setSavePath(path)), target);
  const id = desk.page.url().split("/").pop();
  await desk.page.evaluate((paper) => (window.location.href = `/api/v1/papers/${paper}/export.md`), id);
  await expect.poll(() => existsSync(target) && readFileSync(target, "utf8")).toContain(TITLE);
  expect(desk.page.url()).toContain(id);
});

test("the server is started again when it stops", async () => {
  test.skip(process.platform === "win32", "finds the server with ps");
  await desk.open();
  const { url, token } = desk.connection();
  const list = () => fetch(`${url}/api/v1/papers`, { headers: { "X-IntuitRead-App": token } }).then((answer) => answer.status);
  await expect.poll(list).toBe(200);
  const app = await desk.app.evaluate(() => process.pid);
  const server = execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" })
    .split("\n")
    .find((line) => Number(line.trim().split(/\s+/)[1]) === app && line.includes("app.desktop"))!;
  process.kill(Number(server.trim().split(/\s+/)[0]), "SIGKILL");
  await expect.poll(list, { intervals: [500] }).toBe(200);
});

test("a library that is damaged is left alone, and the reader is told", async () => {
  mkdirSync(join(desk.folder, "data/library"), { recursive: true });
  const file = join(desk.folder, "data/library/library.sqlite");
  const damaged = "not a database at all ".repeat(400);
  writeFileSync(file, damaged);
  await desk.open();
  // The message can already be on the screen, where a test can't press its buttons.
  await expect.poll(() => readFileSync(join(desk.folder, "data/server.log"), "utf8")).toContain("The library file is damaged");
  if (process.env.SCREEN) execFileSync("import", ["-window", "root", process.env.SCREEN]);
  expect(readFileSync(file, "utf8")).toBe(damaged);
  desk.app.process().kill("SIGKILL");
});

test("Claude reaches the library through the app", async () => {
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\//);
  // Only an AppImage is started by Claude itself. Elsewhere it starts the Python in the app, as here on Windows.
  const program = process.platform === "win32" ? "stage/python/python.exe" : await desk.app.evaluate(() => process.execPath);
  const args = process.platform === "win32" ? ["-P", "-s", "-E", "-B", "-X", "utf8", "-m", "intuitread_mcp"] : [".", "--no-sandbox", `--user-data-dir=${join(desk.folder, "data")}`, "--mcp"];
  const env = { ...process.env, INTUITREAD_CONNECTION: join(desk.folder, "data/connection.json") };
  const server = spawn(program, args, { env, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const next = async (id: number) => {
    for (;;) {
      const message = JSON.parse((await lines.next()).value as string) as { id?: number; result: { content?: { text: string }[] } };
      if (message.id === id) return message.result;
    }
  };
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  await next(1);
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/call", params: { name: "search_library", arguments: {} } });
  expect(JSON.stringify(await next(2))).toContain(TITLE);
  const gone = new Promise((resolve) => server.on("exit", resolve));
  server.stdin.end();
  await gone;
});
