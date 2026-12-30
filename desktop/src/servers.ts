// Starts and stops the backend and the website, and starts the backend again should it fail.

import { utilityProcess, type UtilityProcess } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, type WriteStream } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { libraryFolder, logFile, plainEnvironment, PYTHON_ARGS, pythonProgram, serverFolder } from "./files";

const LOG_LIMIT = 5 * 1024 * 1024;
const RESTARTS = 3;
const RESTARTS_WITHIN_MS = 60_000;
const STOP_MS = 8_000;
const WEB_START_MS = 60_000;

/** Why the library can't be opened, in words for the reader. */
export class LibraryError extends Error {}

/** What a program of the backend says about how it is doing, a line of JSON at a time. */
export interface Said {
  event: string;
  port?: number;
  message?: string;
  papers?: number;
  missing?: string[];
  what?: string;
}

export function startPython(module: string, args: string[], cwd: string, extra: Record<string, string>, onSaid: (said: Said) => void): ChildProcess {
  const child = spawn(pythonProgram(), [...PYTHON_ARGS, module, ...args], {
    cwd,
    env: { ...plainEnvironment(), ...extra },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stderr!.pipe(log(), { end: false });
  child.stdin!.on("error", () => {}); // it may be gone already
  createInterface({ input: child.stdout! }).on("line", (line) => {
    try {
      onSaid(JSON.parse(line) as Said);
    } catch {
      log().write(`${line}\n`);
    }
  });
  return child;
}

let logStream: WriteStream | null = null;
export function log(): WriteStream {
  if (!logStream) {
    if (existsSync(logFile()) && statSync(logFile()).size > LOG_LIMIT) renameSync(logFile(), `${logFile()}.old`);
    logStream = createWriteStream(logFile(), { flags: "a", mode: 0o600 });
  }
  return logStream;
}

export class Backend {
  private child: ChildProcess | null = null;
  private stopping = false;
  private failures: number[] = [];
  /** The port, once it answers. Rejects when it can't be started. */
  ready: Promise<number> = Promise.reject(new Error("not started"));

  constructor(
    private readonly token: string,
    private readonly url: () => string,
    private readonly onFailed: (error: Error) => void,
  ) {
    this.ready.catch(() => {});
  }

  start(): Promise<number> {
    this.stopping = false;
    if (this.child) return this.ready;
    mkdirSync(libraryFolder(), { recursive: true });
    this.ready = new Promise((resolve, reject) => {
      let problem: Error | null = null;
      let worked = false;
      const child = startPython(
        "app.desktop",
        [],
        libraryFolder(),
        { INTUITREAD_APP_TOKEN: this.token, CORS_ORIGINS: JSON.stringify([this.url()]) },
        (said) => {
          if (said.event === "ready") {
            worked = true;
            resolve(said.port!);
          }
          if (said.event === "failed") problem = new LibraryError(said.message);
        },
      );
      this.child = child;
      child.on("error", (error) => (problem = error));
      child.on("close", (code) => {
        reject(problem ?? new Error(`The server stopped (${code}).`));
        if (this.child === child) this.child = null;
        if (!this.stopping) this.failed(problem ?? new Error(`The server stopped (${code}).`), worked);
      });
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  private failed(error: Error, worked: boolean): void {
    const now = Date.now();
    this.failures = [...this.failures.filter((at) => now - at < RESTARTS_WITHIN_MS), now];
    if (!worked || this.failures.length > RESTARTS) this.onFailed(error);
    else void this.start().catch(() => {});
  }

  /** Lets it finish what it is saving. */
  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const gone = new Promise<void>((resolve) => child.once("close", () => resolve()));
    child.stdin!.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await gone;
    clearTimeout(timer);
  }
}

export class Website {
  private child: UtilityProcess | null = null;
  private stopping = false;
  ready: Promise<number> = Promise.reject(new Error("not started"));

  constructor(private readonly onFailed: (error: Error) => void) {
    this.ready.catch(() => {});
  }

  start(): Promise<number> {
    this.ready = this.open();
    this.ready.catch((error: Error) => {
      this.child?.kill();
      if (!this.stopping) this.onFailed(error);
    });
    return this.ready;
  }

  private async open(): Promise<number> {
    const port = await freePort();
    const folder = join(serverFolder(), "web");
    const child = utilityProcess.fork(join(folder, "server.js"), [], {
      cwd: folder,
      env: { ...plainEnvironment(), NODE_ENV: "production", PORT: String(port), HOSTNAME: "127.0.0.1", NEXT_TELEMETRY_DISABLED: "1" },
      stdio: "pipe",
      serviceName: "IntuitRead pages",
    });
    this.child = child;
    child.stdout?.pipe(log(), { end: false });
    child.stderr?.pipe(log(), { end: false });
    let gone = false;
    child.on("exit", () => {
      gone = true;
      // Once it has worked it is started again when it stops, as the backend is.
      answered.then(() => void (this.stopping || this.start()), () => {});
    });
    const answered = (async () => {
      const deadline = Date.now() + WEB_START_MS;
      while (!(await answers(port))) {
        if (gone || Date.now() > deadline) throw new Error("The pages of the app could not be started.");
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    })();
    await answered;
    return port;
  }

  stop(): void {
    this.stopping = true;
    this.child?.kill();
  }
}

const answers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
