import { expect, test, type Page } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { Desk, newNotebook, PAPER, question, TITLE } from "./app";
import { makePdf } from "./pdf";

let desk: Desk;
test.beforeEach(() => {
  desk = new Desk();
});
test.afterEach(async () => {
  await desk.app?.close().catch(() => {});
});

async function skipTour() {
  await desk.page.getByRole("button", { name: "Skip" }).click();
}

/** In a small window the panel beside a paper starts closed. */
async function openPanel() {
  const button = desk.page.getByRole("button", { name: /^(Show|Collapse) panel$/ }).first();
  if ((await button.getAttribute("aria-pressed")) === "false") await button.click();
}

test("a PDF opened with the app is read, noted on, and still there the next time", async () => {
  await desk.open([desk.file("Zoë’s paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  const paper = desk.page.url();
  await skipTour();
  await expect(desk.page.locator("canvas").first()).toBeVisible();
  await expect(desk.page.getByText("reduces memory use").first()).toBeAttached();
  await (await question(desk.page)).fill("Attention is made sparse, so é = mc².");
  // Closed at once, before the page saves by itself.
  await desk.quit();

  await desk.open();
  expect(new URL(desk.page.url()).origin).toBe(new URL(paper).origin);
  await desk.page.waitForURL(paper); // where it was left
  await expect(await question(desk.page)).toHaveValue("Attention is made sparse, so é = mc².");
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

test("links open the app where they lead, also when it was closed", async () => {
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();
  const path = new URL(desk.page.url()).pathname;
  const link = `https://intuitread.com/open#${path}`;

  // As each system hands one over: on a Mac as an event, and elsewhere to a second start of the app.
  const handOver = (url: string) =>
    desk.app.evaluate(({ app }, given) => {
      if (process.platform === "darwin") app.emit("open-url", { preventDefault: () => {} }, given);
      else app.emit("second-instance", {}, ["", given]);
    }, url);
  const opened = await desk.watchLinks();
  await desk.page.evaluate(() => (window.location.href = "/?fresh=1"));
  await desk.page.waitForURL(/fresh=1/);
  await handOver("intuitread://open/api/v1/papers");
  await handOver("intuitread://elsewhere.example/papers");
  await handOver(`intuitread://open${path}`);
  await desk.page.waitForURL((url) => url.pathname === path);
  // The page goes somewhere itself at the same moment, as it can while it still opens.
  await desk.page.evaluate(() => (window.location.href = "/?fresh=1"));
  await desk.page.waitForURL(/fresh=1/);
  await desk.app.evaluate(({ app, BrowserWindow }, given) => {
    if (process.platform === "darwin") app.emit("open-url", { preventDefault: () => {} }, given);
    else app.emit("second-instance", {}, ["", given]);
    void BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript('void (window.location.href = "/?late=1")').catch(() => {});
  }, `intuitread://open${path}`);
  await desk.page.waitForURL((url) => url.pathname === path);
  // One in a note is not sent to the browser, which would only send it back.
  await desk.page.evaluate(() => (window.location.href = "/?fresh=1"));
  await desk.page.waitForURL(/fresh=1/);
  await desk.page.evaluate((url) => void window.open(url, "_blank"), link);
  await desk.page.waitForURL((url) => url.pathname === path);
  expect(await opened()).toEqual([]);

  await desk.page.evaluate(() => (window.location.href = "/?fresh=1"));
  await desk.page.waitForURL(/fresh=1/);
  await desk.quit();
  await desk.open([`intuitread://open${path}`]);
  await desk.page.waitForURL((url) => url.pathname === path);
});

test("quitting goes on when the app is brought forward or given a link meanwhile", async () => {
  await desk.open();
  await expect(desk.page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  const program = desk.app.process();
  // As just after a link opened the app: on a Mac the word that it is in front comes late.
  await desk.app.evaluate(({ app }) => {
    for (const wait of [20, 50, 150, 300, 600]) {
      setTimeout(() => {
        app.emit("activate");
        app.emit("second-instance", {}, ["IntuitRead", `intuitread://open/papers/${"0".repeat(32)}`]);
      }, wait);
    }
    app.quit();
  });
  await expect.poll(() => program.exitCode).toBe(0);
});

test("the app can be quit while it still starts to open a link", async () => {
  for (const wait of [0, 400, 800, 1_200]) {
    await desk.open([`intuitread://open/papers/${"0".repeat(32)}`]);
    const program = desk.app.process();
    await desk.app.evaluate(({ app }, ms) => void setTimeout(() => app.quit(), ms), wait);
    await expect.poll(() => program.exitCode, `quit after ${wait} ms`).toBe(0);
  }
});

test("words are found in the page, and exports are saved", async () => {
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\//);
  await skipTour();
  await openPanel();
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

test("a paper popped out has a window of its own, which comes back where it was", async () => {
  test.setTimeout(150_000);
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();
  const paper = new URL(desk.page.url()).pathname;
  const name = `paper-${paper.split("/").pop()}`;
  const popOut = (path: string, of = name) => desk.page.evaluate(([url, called]) => window.open(url, called, "popup,width=1000,height=640") === null, [path, of] as const);
  const popped = () => desk.app.windows().filter((each) => each.url().includes("window=1"));
  const onTop = () => desk.app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL());

  expect(await popOut(`${paper}?window=1`)).toBe(true);
  await expect.poll(() => popped().length).toBe(1);
  const own = popped()[0]!;
  await expect(own.locator("canvas").first()).toBeVisible();
  expect(await desk.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes("window=1"))!.getSize())).toEqual([1000, 640]);
  await expect.poll(onTop).toContain("window=1");

  // The two talk to each other.
  await own.evaluate(() => {
    const page = window as unknown as { kept: string; heard: string };
    new BroadcastChannel("test").onmessage = ({ data }) => (page.heard = data as string);
    page.kept = "as it was";
  });
  await desk.page.evaluate(() => new BroadcastChannel("test").postMessage("Heard"));
  await expect.poll(() => own.evaluate(() => (window as unknown as { heard: string }).heard)).toBe("Heard");

  // The library's window comes to the front without going anywhere, and so does the paper's.
  await desk.page.evaluate(() => (window.location.href = "/"));
  await expect(desk.page.getByText(TITLE).first()).toBeVisible();
  await own.evaluate(() => window.open("/", "main"));
  await expect.poll(onTop).not.toContain("window=1");
  expect(new URL(desk.page.url()).pathname).toBe("/");
  // Asked to show something there, it does.
  await own.evaluate(() => window.open("/?view=unfiled", "main"));
  await desk.page.waitForURL(/view=unfiled/);
  await popOut(`${paper}?window=1`);
  await expect.poll(onTop).toContain("window=1");
  expect(await own.evaluate(() => (window as unknown as { kept: string }).kept)).toBe("as it was");
  expect(popped()).toHaveLength(1);

  // A PDF opened with the app goes to the library's window.
  await desk.app.evaluate(({ app }, file) => void app.emit("second-instance", {}, ["", file]), desk.file("two.pdf", makePdf(["Another Paper on Memory", "It has one sentence."])));
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  expect(own.url()).toContain(paper);
  // A link to the paper goes to its own.
  await new Promise((resolve) => get(new URL(paper, desk.page.url()).href, (answer) => answer.resume().once("end", resolve)));
  await expect.poll(onTop).toContain("window=1");
  expect(popped()).toHaveLength(1);

  // The library is asked for as such, so that the page doesn't go back to where it last was.
  await desk.app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()!.items.flatMap((each) => each.submenu?.items ?? []);
    items.find((each) => each.label === "New Window")!.click();
  });
  const library = () => desk.app.windows().find((each) => each.url().startsWith("http") && new URL(each.url()).pathname === "/");
  await expect.poll(library).toBeTruthy();
  await library()!.getByRole("button", { name: "Skip" }).click(); // the library has a tour of its own

  // A second one, to come back with the first.
  const other = new URL(desk.page.url()).pathname;
  await desk.page.getByRole("button", { name: "More", exact: true }).click();
  await desk.page.getByRole("menuitem", { name: /^Open in its own window/ }).click();
  await expect.poll(() => popped().length).toBe(2);

  await (await question(own)).fill("Written in its own window.");
  const at = await desk.app.evaluate(({ BrowserWindow }, paper) => {
    const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes(paper))!;
    window.setBounds({ x: 40, y: 60, width: 980, height: 600 });
    return window.getBounds();
  }, `${paper}?window=1`);
  await desk.quit();

  await desk.open();
  await expect.poll(() => popped().length).toBe(2);
  const again = popped().find((each) => each.url().includes(paper))!;
  await expect(await question(again)).toHaveValue("Written in its own window.");
  const back = await desk.app.evaluate(({ BrowserWindow }, paper) => BrowserWindow.getAllWindows().find((each) => each.webContents.getURL().includes(paper))!.getBounds(), `${paper}?window=1`);
  expect([back.width, back.height]).toEqual([at.width, at.height]);
  expect(Math.abs(back.x - at.x) + Math.abs(back.y - at.y)).toBeLessThan(60); // a frame can move it

  // Closed from its page, it saves first and stays closed. A window that asks meanwhile hears nothing from it.
  await popped().find((each) => each !== again)!.evaluate(() => {
    const page = window as unknown as { heard: string[] };
    page.heard = [];
    const channel = new BroadcastChannel("intuitread.windows");
    channel.onmessage = ({ data }: MessageEvent<{ type: string; name?: string }>) => {
      page.heard.push(`${data.type} ${data.name}`);
      if (data.type === "gone") channel.postMessage({ type: "who" });
    };
  });
  await (await question(again)).fill("Closed by its page.");
  await again.evaluate(() => window.close()).catch(() => {});
  await expect.poll(() => popped().length).toBe(1);
  const heard = await popped()[0]!.evaluate(() => (window as unknown as { heard: string[] }).heard);
  expect(heard).toContain(`gone ${name}`);
  expect(heard.slice(heard.indexOf(`gone ${name}`))).not.toContain(`here ${name}`);

  // One paper in the library's window and one in its own come back as they were left.
  await expect.poll(library).toBeTruthy();
  const main = library()!;
  // Its row: "Continue reading" can change to the other paper, which was opened again just now too.
  await main.getByRole("link", { name: TITLE, exact: true }).first().click();
  await main.waitForURL((url) => url.pathname === paper);
  await expect(await question(main)).toHaveValue("Closed by its page.");
  const zoom = (page: Page) => page.locator(".zoomLevel"); // hidden where there is little room
  const changed = async (page: Page, how: string) => {
    const before = (await zoom(page).textContent())!;
    await page.getByRole("button", { name: how }).click();
    await expect(zoom(page)).not.toHaveText(before);
    return (await zoom(page).textContent())!;
  };
  const larger = await changed(main, "Zoom in");
  const smaller = await changed(popped()[0]!, "Zoom out");
  await main.bringToFront();
  // The page takes three seconds to be sure that a window was closed, not only reloaded.
  await expect.poll(() => main.evaluate((name) => localStorage.getItem(`intuitread.popout.${name}`), name)).toBeNull();
  await desk.quit();

  await desk.open();
  await expect.poll(() => desk.app.windows().map((each) => new URL(each.url()).pathname).sort()).toEqual([paper, other].sort());
  expect(popped().map((each) => new URL(each.url()).pathname)).toEqual([other]);
  await expect(zoom(popped()[0]!)).toHaveText(smaller);
  await expect(zoom(desk.app.windows().find((each) => !popped().includes(each))!)).toHaveText(larger);
});

test("a notebook is written in its own window, beside a paper", async () => {
  test.setTimeout(150_000);
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();
  const paper = desk.page.url();
  const alone = () => desk.app.windows().find((each) => /\/notebooks\/.*window=1/.test(each.url()));
  await desk.page.evaluate(() => (window.location.href = "/?view=notebooks"));
  await desk.page.waitForURL(/view=notebooks/);
  await newNotebook(desk.page);
  await desk.page.getByRole("button", { name: "Open in its own window" }).click();
  await expect.poll(alone).toBeTruthy();
  const notebook = alone()!;
  const writing = notebook.getByRole("textbox", { name: "Notebook", exact: true });
  await writing.click();
  await notebook.keyboard.type("What long inputs cost.");

  // A passage goes from the paper's window into the notebook's.
  await desk.page.evaluate((url) => (window.location.href = url), paper);
  await desk.page.waitForURL(paper);
  await desk.page.locator(".textLayer").getByText("reduces memory use").first().click({ clickCount: 3 });
  await desk.page.getByRole("button", { name: "Add to notebook" }).first().click();
  await expect(writing).toContainText("reduces memory use");
  await expect(writing).toContainText("What long inputs cost.");
  await notebook.bringToFront();
  await writing.press("ControlOrMeta+End");
  await notebook.keyboard.type("Written last.");
  // Closed at once, before the page saves by itself.
  await desk.quit();

  await desk.open();
  await expect.poll(alone).toBeTruthy();
  const again = alone()!.getByRole("textbox", { name: "Notebook", exact: true });
  for (const words of ["What long inputs cost.", "reduces memory use", "Written last."]) await expect(again).toContainText(words);
});

test("a notebook is saved in every format, and kept up to date in Obsidian", async () => {
  test.setTimeout(120_000);
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();
  await desk.page.evaluate(() => (window.location.href = "/?view=notebooks"));
  await newNotebook(desk.page);
  const writing = desk.page.getByRole("textbox", { name: "Notebook", exact: true });
  await writing.click();
  await desk.page.keyboard.type("What long inputs cost.");
  await desk.page.getByPlaceholder("Untitled notebook").fill("Zoë: a review");

  // Saved without the system's window, which a test can't answer.
  const saved = join(desk.folder, "saved");
  mkdirSync(saved);
  await desk.app.evaluate(({ dialog, session }, folder) => {
    session.defaultSession.on("will-download", (_, item) => item.setSavePath(`${folder}/${item.getFilename()}`));
    dialog.showSaveDialog = ((...args: unknown[]) => {
      const { defaultPath } = args.at(-1) as { defaultPath: string };
      return Promise.resolve({ canceled: false, filePath: `${folder}/${defaultPath.split(/[\\/]/).pop()}` });
    }) as typeof dialog.showSaveDialog;
  }, saved);
  for (const [format, file, start] of [
    ["Word", "Zoë a review.docx", "PK"],
    ["LaTeX", "Zoë a review.zip", "PK"],
    ["Markdown", "Zoë a review.md", "# Zoë"],
    ["PDF", "Zoë a review.pdf", "%PDF"],
  ] as const) {
    await desk.page.getByRole("button", { name: "Export this notebook" }).click();
    await desk.page.getByRole("menuitem", { name: new RegExp(`^${format}`) }).click();
    await expect.poll(() => (existsSync(join(saved, file)) ? readFileSync(join(saved, file), "utf8").slice(0, start.length) : readdirSync(saved)), format).toBe(start);
  }
  // The frame that was laid out for the PDF is gone again.
  await expect(desk.page.locator('iframe[name="save-pdf"]')).toHaveCount(0);
  await expect(desk.page).toHaveTitle("Zoë: a review - IntuitRead");

  const vault = join(desk.folder, "My vault");
  mkdirSync(join(vault, ".obsidian"), { recursive: true });
  await desk.page.evaluate(() => (window.location.href = "/?fresh=1"));
  await desk.page.getByRole("button", { name: "Settings" }).click();
  await desk.page.getByRole("button", { name: /^Obsidian and Notion/ }).click();
  await desk.page.getByRole("textbox", { name: "Folder of the vault" }).fill(vault);
  await desk.page.getByRole("region", { name: "Obsidian", exact: true }).getByRole("button", { name: "Connect", exact: true }).last().click();
  const notes = () => (existsSync(join(vault, "IntuitRead")) ? (readdirSync(join(vault, "IntuitRead"), { recursive: true }) as string[]).filter((each) => each.endsWith(".md")) : []);
  await expect.poll(() => notes().map((each) => readFileSync(join(vault, "IntuitRead", each), "utf8")).join("\n")).toContain("What long inputs cost.");
});

/** What can be clicked or read on a page and lies under the window's own buttons. */
const underButtons = (page: Page) =>
  page.evaluate(() => {
    const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect: () => DOMRect } };
    const free = windowControlsOverlay.getTitlebarAreaRect();
    if (!windowControlsOverlay.visible || !free.width || free.width >= window.innerWidth) return ["the window's buttons are not on the page"];
    return [...document.querySelectorAll("button, a:not(.skipLink), input, select, h1, h2")]
      .filter((each) => {
        const box = each.getBoundingClientRect();
        const strip = each.closest(".tabStrip")?.getBoundingClientRect(); // tabs scroll out of sight at its ends
        // What is seen of it: the space inside its edges is what leaves the room.
        const { paddingLeft, paddingRight } = getComputedStyle(each);
        const left = Math.max(box.left + parseFloat(paddingLeft), strip?.left ?? 0);
        const right = Math.min(box.right - parseFloat(paddingRight), strip?.right ?? Infinity);
        return box.width && left < right && box.bottom > 0 && box.top < free.height && (right > free.right + 1 || left < free.left - 1) && each.checkVisibility({ visibilityProperty: true });
      })
      .map((each) => each.outerHTML.slice(0, 120));
  });

test("the page's own bar is the top of the window, and nothing lies under the window's buttons", async () => {
  test.setTimeout(150_000);
  await desk.open([desk.file("paper.pdf", PAPER)]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();
  const paper = desk.page.url();
  const go = async (path: string) => {
    await desk.page.evaluate((url) => (window.location.href = url), path);
    await desk.page.waitForLoadState();
  };
  const under = () => underButtons(desk.page);
  for (const width of [1360, 900, 640]) {
    await desk.app.evaluate(({ BrowserWindow }, wide) => BrowserWindow.getAllWindows()[0]!.setContentSize(wide, 700), width);
    await go(paper);
    await expect(desk.page.locator("canvas").first()).toBeVisible();
    await expect.poll(under).toEqual([]);
    if (width === 1360) photograph("reader");
    await go("/?fresh=1");
    await expect(desk.page.getByText(TITLE).first()).toBeVisible();
    const skip = desk.page.getByRole("button", { name: "Skip" });
    if (width === 1360) await skip.click(); // the library has a tour of its own
    await expect.poll(under).toEqual([]);
    if (width === 1360) photograph("library");
    await go("/?view=media");
    await expect(desk.page.getByRole("button", { name: "Add files" })).toBeVisible();
    await expect.poll(under).toEqual([]);
    await go("/?view=notebooks");
    await newNotebook(desk.page);
    await expect(desk.page.getByRole("textbox", { name: "Notebook", exact: true })).toBeVisible();
    await expect.poll(under).toEqual([]);
    if (width === 1360) photograph("notebook");
    // With a notebook open too, a paper has a row of tabs over it.
    await go(paper);
    await expect(desk.page.locator("canvas").first()).toBeVisible();
    if (width > 760) await expect(desk.page.locator(".screen > .tabRow")).toBeVisible();
    await expect.poll(under).toEqual([]);
    if (width === 1360) photograph("tabs");
  }
  if (process.platform === "darwin") return;
  // The menu, which has no bar, is behind a button.
  await go("/?fresh=1");
  await desk.app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()!;
    menu.popup = (options) => void ((globalThis as unknown as { shown: unknown }).shown = [options?.x, options?.y]);
  });
  await desk.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1360, 700));
  await desk.page.getByRole("button", { name: "App menu" }).click();
  await expect.poll(() => desk.app.evaluate(() => (globalThis as unknown as { shown?: number[] }).shown?.every((each) => each > 0))).toBe(true);
});

/** The whole screen, to see the window as people do. Kept with the results of the checks on GitHub. */
function photograph(name: string): void {
  const { SCREENSHOT } = process.env;
  if (!SCREENSHOT) return;
  const file = SCREENSHOT.replace(/\.png$/, `-${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  const windows = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $s=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $b=New-Object Drawing.Bitmap $s.Width,$s.Height; [Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${file}')`;
  try {
    if (process.platform === "darwin") execFileSync("screencapture", ["-x", file], { timeout: 20_000 });
    else if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-Command", windows], { timeout: 40_000 });
    else execFileSync("import", ["-window", "root", file], { timeout: 20_000 });
  } catch (error) {
    console.log(`no picture of ${name}: ${(error as Error).message.split("\n")[0]}`); // only for people to look at
  }
}

test("a recording is added under Media, played from its middle and saved again", async () => {
  await desk.open();
  await desk.page.getByRole("button", { name: "Skip" }).click();
  // A library that is slow to load, as on an old computer, must not take the message below away.
  await desk.page.route("**/api/v1/papers", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  const loaded = desk.page.waitForResponse("**/api/v1/papers");
  await desk.page.evaluate(() => (window.location.href = "/?view=media"));
  const sound = desk.file("Interview.wav", wav(30));
  await desk.page.getByLabel("Choose files to add").setInputFiles([sound, desk.file("Slides.pptx", "nothing")]);
  const refused = desk.page.getByRole("alert").filter({ hasText: "Slides.pptx" }); // not what its name says
  await expect(refused).toBeVisible();
  await (await loaded).finished();
  await desk.page.waitForTimeout(500);
  await expect(refused).toBeVisible();
  await desk.page.getByRole("button", { name: "Open Interview.wav" }).click();
  const player = desk.page.locator("audio");
  await expect
    .poll(() =>
      player.evaluate(async (audio: HTMLAudioElement) => {
        if (audio.readyState < 1) return null;
        audio.currentTime = 20; // only possible when a part of the file can be asked for
        await new Promise((resolve) => audio.addEventListener("seeked", resolve, { once: true }));
        return [Math.round(audio.duration), Math.round(audio.currentTime)];
      }),
    )
    .toEqual([30, 20]);
  const saved = join(desk.folder, "saved.wav");
  await desk.app.evaluate(({ session }, path) => session.defaultSession.once("will-download", (_, item) => item.setSavePath(path)), saved);
  await desk.page.getByRole("button", { name: "Download" }).click();
  await expect.poll(() => existsSync(saved) && readFileSync(saved).equals(readFileSync(sound))).toBe(true);
});

test("suggested edits go to Word and back, earlier versions are kept, and sharing says what it needs", async () => {
  test.setTimeout(120_000);
  await desk.open();
  await desk.page.getByRole("button", { name: "Skip" }).click();
  await desk.page.evaluate(() => (window.location.href = "/?view=notebooks"));
  await newNotebook(desk.page);
  await desk.page.getByPlaceholder("Untitled notebook").fill("Review");
  const writing = desk.page.getByRole("textbox", { name: "Notebook", exact: true });
  await writing.click();
  await desk.page.keyboard.type("Long inputs cost memory.");
  const more = async (name: string) => {
    await desk.page.getByRole("button", { name: "Notebook options" }).click();
    await desk.page.getByRole("menu").getByText(name, { exact: true }).click();
  };
  await more("Suggest edits");
  await writing.press("ControlOrMeta+End");
  await desk.page.keyboard.type(" Sparse ones cost less.");
  const review = desk.page.getByRole("region", { name: "Suggested edits" });
  await expect(review).toContainText("1 change");

  const word = join(desk.folder, "Review.docx");
  await desk.app.evaluate(({ session }, path) => session.defaultSession.once("will-download", (_, item) => item.setSavePath(path)), word);
  await desk.page.getByRole("button", { name: "Export this notebook" }).click();
  await desk.page.getByRole("menuitem", { name: /^Word/ }).click();
  await expect.poll(() => existsSync(word)).toBe(true);

  await more("Version history");
  await expect(desk.page.getByRole("dialog")).toContainText("Long inputs cost memory.");
  await desk.page.keyboard.press("Escape");
  await more("Share for comments");
  await expect(desk.page.getByRole("dialog")).toContainText("runs on your own computer");
  await desk.page.keyboard.press("Escape");

  const first = desk.page.url();
  await desk.page.evaluate(() => (window.location.href = "/?view=notebooks"));
  await desk.page.getByLabel("Choose a Word file to open as a notebook").setInputFiles(word);
  await desk.page.waitForURL((url) => url.pathname.startsWith("/notebooks/") && url.href !== first);
  await expect(writing).toContainText("Long inputs cost memory. Sparse ones cost less.");
  await expect(review).toContainText("1 change");
});

/** A quiet recording, which every computer can play. */
function wav(seconds: number): Buffer {
  const rate = 8000;
  const head = Buffer.alloc(44);
  const size = seconds * rate;
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + size, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // plain samples
  head.writeUInt16LE(1, 22); // one channel
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(size, 40);
  return Buffer.concat([head, Buffer.alloc(size, 128)]);
}

test("a figure is previewed, a journal's style is fetched, and a paper is matched to its code", async () => {
  test.setTimeout(180_000);
  const figure = "0.8 0.1 0.1 rg 120 430 370 240 re f\nBT /F1 10 Tf 120 400 Td (Figure 1: Memory use falls as attention gets sparser.) Tj ET";
  const lines = [TITLE, "Figure 1 shows that memory use falls by a factor of eight.", "Our code is available at https://github.com/RyGuy108/intuitread for everyone."];
  await desk.open([desk.file("paper.pdf", makePdf(lines, figure))]);
  await desk.page.waitForURL(/\/papers\/[0-9a-f]{32}$/);
  await skipTour();

  const mention = (await desk.page.locator(".textLayer").getByText("Figure 1 shows").boundingBox())!;
  const picture = desk.page.getByRole("img", { name: "Figure 1" });
  await expect(async () => {
    await desk.page.mouse.move(mention.x + 200, mention.y + 200);
    await desk.page.mouse.move(mention.x + 15, mention.y + mention.height / 2, { steps: 4 });
    await expect(picture.first()).toBeVisible({ timeout: 3_000 });
  }).toPass();
  // The red of the figure, not an empty cut of the page.
  const middle = await picture.first().evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
  });
  expect(middle[0]! - middle[1]!).toBeGreaterThan(100);
  await desk.page.mouse.move(mention.x + 200, mention.y + 300);

  await openPanel();
  await desk.page.locator("summary", { hasText: "Cite this paper" }).click();
  await desk.page.getByLabel("Citation style").selectOption({ label: "Any journal or style…" });
  const styles = desk.page.getByRole("dialog", { name: "Citation style" });
  await styles.getByRole("searchbox").fill("cell");
  await styles.getByRole("button", { name: "Cell", exact: true }).click();
  await expect(styles.locator(".stylePreview")).toContainText("Cell", { timeout: 60_000 });
  await styles.getByRole("button", { name: "Use this style" }).click();
  await expect(desk.page.locator(".citeValue.reference")).toContainText(TITLE);

  await desk.page.locator("summary", { hasText: "Paper and code" }).click();
  await desk.page.getByRole("button", { name: "Match paper to code" }).click();
  const search = desk.page.getByRole("searchbox", { name: "Find in this paper's code" });
  await expect(search).toBeVisible({ timeout: 90_000 });
  await search.fill("validate quotes");
  await search.press("Enter");
  await expect(desk.page.locator(".codeMatches").first()).toContainText(/validate_quotes/);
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
