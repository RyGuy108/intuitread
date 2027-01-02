// The version that people have now becomes this one, and their papers and notes are still there.
// INTUITREAD_APP names the program of the installed older version, and INTUITREAD_RELEASE the folder
// with the new installers. The app updates itself where it can; elsewhere INTUITREAD_INSTALL is what
// a person would do, as a command.
import { expect, test } from "@playwright/test";
import { execFileSync, execSync } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { version } from "../package.json";
import { Desk, PAPER, TITLE } from "./app";
import { open } from "./installed";

const program = process.env.INTUITREAD_APP ?? "";
const release = process.env.INTUITREAD_RELEASE ?? "";
const install = process.env.INTUITREAD_INSTALL ?? "";
const NOTE = "Written in the version before.";

test.skip(!program || !release, "INTUITREAD_APP and INTUITREAD_RELEASE do not name two versions");

test("an update keeps papers and notes", async () => {
  test.setTimeout(700_000);
  const desk = new Desk();
  const github = await standIn();
  const downloads = join(process.platform === "win32" ? process.env.LOCALAPPDATA! : join(homedir(), ".cache"), "intuitread-updater");
  rmSync(downloads, { recursive: true, force: true });

  const before = await open(program, desk, [desk.file("paper.pdf", PAPER), ...(install ? [] : github.args)]);
  try {
    await before.page.waitForURL(/\/papers\/[0-9a-f]{32}$/, { timeout: 120_000 });
    expect(await before.page.evaluate(() => navigator.userAgent)).not.toContain(`/${version} `);
    await before.page.getByRole("button", { name: "Skip" }).click();
    // Versions up to 0.1.3 had a summary of one's own on a paper, which is still there to read.
    const fold = before.page.locator("summary", { hasText: "My summary" });
    if (!(await fold.evaluate((summary) => (summary.parentElement as HTMLDetailsElement).open))) await fold.click();
    await before.page.getByRole("textbox", { name: "My summary" }).fill(NOTE);
    // It is there once the download is whole and is the file that the release says it is.
    if (!install) await expect.poll(() => existsSync(join(downloads, "pending/update-info.json")), { timeout: 240_000 }).toBe(true);
    await before.quit();
  } finally {
    if (before.app.exitCode === null) before.app.kill("SIGKILL");
    console.log(github.asked.join("\n"));
    console.log(readFileSync(join(desk.folder, "data/server.log"), "utf8").split("\n").filter((line) => /update|rror/.test(line)).join("\n"));
  }

  if (install) execSync(install, { stdio: "inherit" });
  // The file is taken from there and put in place after the app has gone. On GitHub's Windows
  // computers that takes about three minutes.
  else await expect.poll(installing, { timeout: 420_000, intervals: [3_000] }).toBe("done");

  const after = await open(program, desk);
  try {
    expect(await after.page.evaluate(() => navigator.userAgent)).toContain(`/${version} `);
    // Versions up to 0.1.2 open the library, later ones the paper that was left.
    const paper = after.page.locator("summary", { hasText: "Your earlier summary" });
    const skip = after.page.getByRole("button", { name: "Skip" });
    // On a small screen the panel beside the paper starts folded.
    const folded = after.page.getByRole("button", { name: "Open Overview" });
    await expect(paper.or(skip).or(folded).first()).toBeVisible();
    if (await skip.isVisible()) {
      await skip.click();
      await after.page.getByText(TITLE).first().click();
      await expect(paper.or(folded).first()).toBeVisible();
    }
    if (await folded.isVisible()) await folded.click();
    const earlier = after.page.locator("details", { hasText: "Your earlier summary" }).last();
    if (!(await earlier.evaluate((details) => (details as HTMLDetailsElement).open))) await earlier.locator("summary").click();
    await expect(earlier).toContainText(NOTE);
    await expect(after.page.locator("canvas").first()).toBeVisible();
    await after.quit();
  } finally {
    if (after.app.exitCode === null) after.app.kill("SIGKILL");
    github.close();
  }
});

/** What the new version still waits for, or "done". */
function installing(): string {
  if (process.platform === "win32") {
    const running = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }).split("\n").filter((line) => /IntuitRead/i.test(line));
    if (running.length) return `still running: ${running.join(" ")}`;
  }
  return existsSync(program) ? "done" : `no ${program}`;
}

/** Answers as GitHub does once the new version is out. The older app is as it was released, so it is
 *  its network that is told where GitHub is. */
async function standIn(): Promise<{ args: string[]; asked: string[]; close: () => void }> {
  const keys = mkdtempSync(join(tmpdir(), "keys-"));
  const [key, cert] = [join(keys, "key.pem"), join(keys, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=github.com", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const page = `https://github.com/RyGuy108/intuitread/releases/tag/v${version}`;
  const asked: string[] = [];
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    const path = new URL(request.url!, "https://github.com").pathname;
    const { range } = request.headers;
    asked.push(`${request.method} ${request.headers.host}${path} ${range ?? ""}`);
    const latest = JSON.stringify({ tag_name: `v${version}`, html_url: page });
    if (path.endsWith("/releases/latest")) return void response.setHeader("content-type", "application/json").end(latest);
    if (path.endsWith("/releases.atom")) {
      return void response.end(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="alternate" type="text/html" href="${page}"/><title>IntuitRead ${version}</title><content type="html">New</content></entry></feed>`);
    }
    const name = path.split(`/releases/download/v${version}/`)[1];
    if (!name || !readdirSync(release).includes(name)) return void response.writeHead(404).end();
    const file = join(release, name);
    const { size } = statSync(file);
    const part = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (!part) return void createReadStream(file).pipe(response.writeHead(200, { "content-length": size }));
    const [start, end] = [Number(part[1]), Math.min(Number(part[2]), size - 1)];
    createReadStream(file, { start, end }).pipe(
      response.writeHead(206, { "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}` }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    args: ["--no-proxy-server", "--ignore-certificate-errors", `--host-resolver-rules=MAP api.github.com ${at}, MAP github.com ${at}`],
    asked,
    close: () => server.close(),
  };
}
