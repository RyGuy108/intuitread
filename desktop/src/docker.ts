// Brings over the library of the Docker version. The copy is made beside the library that is open,
// and takes its place only when it is complete. The Docker version is only read from, and the
// library that was open is kept in a folder of its own.

import { app, dialog, shell } from "electron";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";

import { libraryFolder, recall, remember } from "./files";
import { log, startPython, type Said } from "./servers";
import { currentWindow } from "./window";

/** Apps opened from the Dock or the Start menu do not know where a terminal would find Docker. */
function dockerProgram(): string | null {
  const name = process.platform === "win32" ? "docker.exe" : "docker";
  const usual =
    process.platform === "win32"
      ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker\\Docker\\resources\\bin")]
      : ["/usr/local/bin", "/opt/homebrew/bin", join(app.getPath("home"), ".docker/bin"), "/Applications/Docker.app/Contents/Resources/bin", "/usr/bin"];
  const folders = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...usual];
  return folders.map((folder) => join(folder, name)).find((file) => existsSync(file)) ?? null;
}

const NO_DOCKER = "Docker is not installed on this computer.";

async function ask(args: string[], cwd: string, onSaid: (said: Said) => void = () => {}): Promise<Said> {
  const docker = dockerProgram();
  if (!docker) return { event: "failed", message: NO_DOCKER };
  let last: Said = { event: "failed", message: "The copy stopped before it was done. Nothing was changed." };
  // Docker's own settings say which Docker it is, so the PATH and the rest are passed on.
  const child = startPython("app.from_docker", ["--docker", docker, ...args], cwd, {}, (said) => {
    if (said.event === "copying") onSaid(said);
    else last = said;
  });
  await new Promise((resolve) => child.on("close", resolve).on("error", resolve));
  return last;
}

const papers = (count: number) => (count === 1 ? "1 paper" : `${count} papers`);
const DOING: Record<string, string> = { notes: "Copying papers and notes…", files: "Copying PDFs…", finishing: "Finishing…" };

interface App {
  /** How many papers are in the library that is open. */
  paperCount: () => Promise<number>;
  /** Closes the library, does the work, and opens whichever library is then in its place. */
  whileClosed: (work: () => Promise<void>) => Promise<void>;
}

let busy = false;

/** On Windows a virus scanner can hold a new file for a moment. */
async function move(from: string, to: string): Promise<void> {
  for (let tried = 0; ; tried++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (tried >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

export async function bringOverFromDocker(host: App): Promise<void> {
  if (busy) return;
  busy = true;
  const window = currentWindow();
  const show = (options: Electron.MessageBoxOptions) => (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  const copy = join(app.getPath("userData"), "library-from-docker");
  try {
    window?.setProgressBar(2);
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(copy, { recursive: true });
    const found = await ask(["--look"], copy);
    if (found.event !== "found") {
      await show({ type: "warning", message: "No library was brought over", detail: found.message });
      return;
    }
    const here = await host.paperCount();
    const { response } = await show({
      type: "question",
      message: `Bring over ${papers(found.papers!)} from the Docker version?`,
      detail:
        "Your PDFs, notes, chats, folders, reviews and settings are copied. The Docker version keeps its own library and is not changed. " +
        "After this the two are separate: what you do in one does not appear in the other." +
        (here ? `\n\nThis takes the place of the library in this app, which has ${papers(here)}. That one is kept in a folder of its own.` : ""),
      buttons: ["Bring Over", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
    const title = window?.getTitle();
    const done = await ask([], copy, (said) => window?.setTitle(`IntuitRead: ${DOING[said.what!] ?? "Copying…"}`));
    if (title) window?.setTitle(title);
    if (done.event !== "done") {
      await show({ type: "warning", message: "The library could not be brought over", detail: `${done.message}\n\nNothing was changed, here or in the Docker version.` });
      return;
    }
    // Kept even when it had no papers: it can have folders, a key, or a paper added a moment ago.
    const kept = join(app.getPath("userData"), `library before ${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`);
    await host.whileClosed(async () => {
      await move(libraryFolder(), kept);
      try {
        await move(copy, libraryFolder());
      } catch (error) {
        await move(kept, libraryFolder());
        throw error;
      }
    });
    const missing = done.missing ?? [];
    await show({
      type: missing.length ? "warning" : "info",
      message: `${papers(done.papers!)} brought over`,
      detail:
        (missing.length ? `The PDFs of these were already missing in the Docker version:\n${missing.slice(0, 10).join("\n")}\n\n` : "") +
        (here ? `The library that was here is in ${kept}\n\n` : "") +
        "You can go on using the Docker version, or stop it. Keep it until you have seen that everything is here.",
    });
  } catch (error) {
    log().write(`${(error as Error).stack}\n`);
    await show({
      type: "warning",
      message: "The library could not be brought over",
      detail: `${(error as Error).message}\n\nThe library in this app is as it was, and so is the Docker version. Try again in a moment.`,
    });
  } finally {
    rmSync(copy, { recursive: true, force: true });
    if (window && !window.isDestroyed()) window.setProgressBar(-1);
    busy = false;
  }
}

/** Once, when the app is new and the Docker version is there with papers in it. */
export async function offerDockerOnce(host: App): Promise<void> {
  if (recall().askedAboutDocker) return;
  if (!dockerProgram() || (await host.paperCount())) return remember({ askedAboutDocker: true });
  const place = join(app.getPath("userData"), "library-from-docker");
  mkdirSync(place, { recursive: true });
  const found = await ask(["--look"], place);
  // Docker may not be running now. Then it is looked for the next time.
  if (found.event !== "found") return;
  remember({ askedAboutDocker: true });
  if (found.papers) await bringOverFromDocker(host);
}

export const showLibraryFolder = () => void shell.openPath(libraryFolder());
