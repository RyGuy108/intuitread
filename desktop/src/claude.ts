// Lets Claude use the library: the MCP server comes with the app, and Claude starts it.

import { app, clipboard, dialog } from "electron";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { connectionFile, plainEnvironment, PYTHON_ARGS, pythonProgram } from "./files";

const SERVER = [...PYTHON_ARGS, "intuitread_mcp"];
/** An AppImage is unpacked in another place each time, so there Claude starts the app itself. */
export const MCP_SWITCH = "--mcp";

function entry() {
  const env = { INTUITREAD_CONNECTION: connectionFile() };
  return process.env.APPIMAGE
    ? { command: process.env.APPIMAGE, args: [MCP_SWITCH], env }
    : { command: pythonProgram(), args: SERVER, env };
}

/** In place of the app: only the MCP server, which talks to Claude over stdin and stdout. */
export function runMcpServer(): void {
  const server = spawn(pythonProgram(), SERVER, {
    env: { ...plainEnvironment(), INTUITREAD_CONNECTION: process.env.INTUITREAD_CONNECTION ?? connectionFile() },
    stdio: "inherit",
  });
  server.on("error", () => app.exit(1));
  server.on("exit", (code) => app.exit(code ?? 1));
}

const FILE = "claude_desktop_config.json";

/** Where Claude Desktop keeps its settings, if it is here. On Windows it depends on how it was installed. */
export function claudeSettings(): string[] {
  const folders = [join(app.getPath("appData"), "Claude")];
  const packages = join(process.env.LOCALAPPDATA ?? "", "Packages");
  if (process.platform === "win32" && existsSync(packages)) {
    for (const name of readdirSync(packages)) if (name.startsWith("Claude_")) folders.push(join(packages, name, "LocalCache/Roaming/Claude"));
  }
  return folders.filter((folder) => existsSync(folder)).map((folder) => join(folder, FILE));
}

/** Adds IntuitRead to Claude Desktop's settings and leaves the rest of them alone. */
export function addToClaude(file: string): void {
  const text = existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "") : "";
  const settings = (text.trim() ? JSON.parse(text) : {}) as { mcpServers?: Record<string, unknown> };
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error("not a list of settings");
  settings.mcpServers = { ...settings.mcpServers, intuitread: entry() };
  mkdirSync(dirname(file), { recursive: true });
  if (text) copyFileSync(file, `${file}.before-intuitread`);
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

const quoted = (text: string) => (process.platform === "win32" ? `"${text}"` : `'${text.replaceAll("'", `'\\''`)}'`);

function claudeCodeCommand(): string {
  const { command, args, env } = entry();
  const setting = quoted(`INTUITREAD_CONNECTION=${env.INTUITREAD_CONNECTION}`);
  return `claude mcp add intuitread --scope user --env ${setting} -- ${[command, ...args].map(quoted).join(" ")}`;
}

export async function offerClaude(): Promise<void> {
  if (process.platform === "darwin" && app.isPackaged && !app.isInApplicationsFolder()) {
    // From the disk image or the Downloads folder, the app is in another place the next time.
    await dialog.showMessageBox({ message: "Move IntuitRead to Applications first", detail: "Claude has to find it in the same place each time. Drag it to your Applications folder, open it there and try again." });
    return;
  }
  const files = claudeSettings();
  const buttons = [...(files.length ? ["Set Up Claude Desktop"] : []), "Copy Command for Claude Code", "Cancel"];
  const { response } = await dialog.showMessageBox({
    type: "info",
    message: "Use IntuitRead from Claude",
    detail:
      "Claude can find papers for you, add them to your library, read them, and write reviews, reading maps and notes. " +
      "It uses your own Claude plan, and works while IntuitRead is open." +
      (files.length ? "" : "\n\nClaude Desktop was not found on this computer."),
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });
  if (buttons[response] === "Copy Command for Claude Code") {
    clipboard.writeText(claudeCodeCommand());
    await dialog.showMessageBox({ message: "Copied", detail: "Paste the command in a terminal and press Enter." });
  } else if (buttons[response] === "Set Up Claude Desktop") {
    try {
      files.forEach(addToClaude);
      await dialog.showMessageBox({ message: "Claude Desktop is set up", detail: "Quit Claude Desktop fully and open it again. IntuitRead is then among its connectors." });
    } catch {
      await dialog.showMessageBox({
        type: "warning",
        message: "Claude Desktop’s settings could not be changed",
        detail: `They are in ${files.join(" and ")}. Check that the file is correct JSON, then try again.`,
      });
    }
  }
}
