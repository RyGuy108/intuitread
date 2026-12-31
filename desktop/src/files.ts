import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Large PDFs do not belong among the settings that Windows copies between a company's computers.
if (process.platform === "win32" && process.env.LOCALAPPDATA && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", join(process.env.LOCALAPPDATA, "IntuitRead"));
}

const inUserData = (name: string) => join(app.getPath("userData"), name);

/** Everything the reader has. What is in it is described in backend/app/desktop.py. */
export const libraryFolder = () => inUserData("library");
export const settingsFile = () => join(libraryFolder(), "settings.txt");
export const logFile = () => inUserData("server.log");
/** Tells the MCP server how to reach the app while it is open. */
export const connectionFile = () => inUserData("connection.json");

/** The Python and the website that scripts/stage.mjs prepared. */
export const serverFolder = () => (app.isPackaged ? join(process.resourcesPath, "server") : join(app.getAppPath(), "stage"));
export const pythonProgram = () =>
  process.platform === "win32" ? join(serverFolder(), "python/python.exe") : join(serverFolder(), "python/bin/python3.12");
/**
 * Python as it is wherever the app was installed: nothing of the reader's own Python counts, nothing
 * is written in the app's folder, and text is UTF-8 on Windows too.
 */
export const PYTHON_ARGS = ["-P", "-s", "-E", "-B", "-X", "utf8", "-m"];

/** The environment without settings meant for other programs, such as an API key or a PYTHONPATH. */
export function plainEnvironment(): Record<string, string> {
  const other = /^(PYTHON|ANTHROPIC|OPENAI|OPENALEX|SEMANTIC_SCHOLAR|CROSSREF|DATABASE_URL|SMTP|AI_|APP_|API_|ACCOUNTS|SIGN_UPS|WRITE_API_KEY|CORS_|STORAGE_DIR|NODE_|PORT$|HOSTNAME$)/i;
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !other.test(entry[0])));
}

/** Replaces the file in one step. Only its owner can read it. */
export function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.tmp`;
  writeFileSync(partial, text, { mode: 0o600 });
  renameSync(partial, path);
}

export interface Place {
  bounds: { x: number; y: number; width: number; height: number };
  maximized?: boolean;
  onTop?: boolean;
}

/** Small things the app itself remembers. */
interface Remembered {
  bounds?: Place["bounds"];
  maximized?: boolean;
  /** Where each popped-out paper or notebook was, by its name, the last used at the end. */
  places?: Record<string, Place>;
  /** The page of each window that was popped out when the app was quit, by the window's name. */
  poppedOut?: Record<string, string>;
  /** The colour of the reader's theme, for the window before the page is there. */
  background?: string;
  /** The Docker version was looked for, or asked about, when the app was first opened. */
  askedAboutDocker?: boolean;
  skippedUpdate?: string;
}

let remembered: Remembered | null = null;

export function recall(): Remembered {
  if (remembered) return remembered;
  try {
    remembered = existsSync(inUserData("app.json")) ? (JSON.parse(readFileSync(inUserData("app.json"), "utf8")) as Remembered) : {};
  } catch {
    remembered = {};
  }
  return remembered;
}

export function remember(changes: Remembered): void {
  remembered = { ...recall(), ...changes };
  try {
    writePrivate(inUserData("app.json"), JSON.stringify(remembered));
  } catch {
    // It is asked, or set, again next time.
  }
}
