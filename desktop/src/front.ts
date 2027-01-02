// The one address the app's pages have. Behind it are the website and the backend, each on a port
// that changes. Pages keep the reader's theme, layout and drafts by address, so this one stays.

import { timingSafeEqual } from "node:crypto";
import { Agent, createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { isPage } from "./links";

/** Below the ports that systems hand out by themselves. If another program has it, the next is tried. */
const FIRST_PORT = 21737;
const TRIES = 20;
export const TOKEN_HEADER = "x-intuitread-app";

interface Behind {
  /** The secret that the app's own windows send along. */
  token: string;
  /** Ports, once the servers are ready. Requests wait for that. */
  web: () => Promise<number>;
  backend: () => Promise<number>;
  /** A link to a page of the app was opened in a browser. */
  onLink: (path: string) => void;
}

export interface Front {
  url: string;
  /** Shows a page that a link leads to. */
  onLink: (path: string) => void;
  /** Resolves when nothing is being saved any more. */
  saved: (withinMs: number) => Promise<void>;
  close: () => void;
}

const agent = new Agent({ keepAlive: true });
const isVisit = ({ headers }: IncomingMessage) =>
  // Not a picture or a frame in some website, which could move the reader's window at will.
  (headers["sec-fetch-dest"] ?? "document") === "document" && (headers["sec-fetch-mode"] ?? "navigate") === "navigate";

export async function openFront(behind: Behind): Promise<Front> {
  let saving = 0;
  let onSaved = () => {};
  const token = Buffer.from(behind.token);

  const fromTheApp = (incoming: IncomingMessage) => {
    const given = Buffer.from(String(incoming.headers[TOKEN_HEADER] ?? ""));
    return given.length === token.length && timingSafeEqual(given, token);
  };

  async function pass(incoming: IncomingMessage, outgoing: ServerResponse, port: Promise<number>): Promise<void> {
    const headers = { ...incoming.headers };
    delete headers["accept-encoding"]; // it stays on this computer
    const onward = request({ host: "127.0.0.1", port: await port, method: incoming.method, path: incoming.url, headers, agent });
    onward.on("response", (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
      answer.on("error", () => outgoing.destroy());
    });
    onward.on("error", () => {
      if (outgoing.headersSent) outgoing.destroy();
      else say(outgoing, 502, "IntuitRead is starting again. Try once more in a moment.");
    });
    // When the reader stops an answer, the backend has to know.
    outgoing.on("close", () => onward.destroy());
    incoming.pipe(onward);
  }

  const server = createServer((incoming, outgoing) => {
    const path = incoming.url ?? "/";
    const host = incoming.headers.host;
    // A website can give its own name to this computer's address, but not hide that it did.
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return say(outgoing, 403, "Not here.");
    const failed = () => say(outgoing, 503, "IntuitRead could not start.");
    if (path.startsWith("/auth/callback")) return void pass(incoming, outgoing, behind.backend()).catch(failed);
    if (!fromTheApp(incoming)) {
      if (incoming.method === "GET" && isPage(path) && isVisit(incoming)) {
        behind.onLink(path);
        return page(outgoing, "Opened in IntuitRead", "You can close this tab.");
      }
      return say(outgoing, 403, "Open this in the IntuitRead app.");
    }
    if (!path.startsWith("/api/")) return void pass(incoming, outgoing, behind.web()).catch(failed);
    if (incoming.method === "PUT" || incoming.method === "PATCH") {
      saving += 1;
      outgoing.on("close", () => {
        saving -= 1;
        if (saving === 0) onSaved();
      });
    }
    pass(incoming, outgoing, behind.backend()).catch(failed);
  });
  // An answer can take minutes to begin, and a large PDF to arrive.
  server.requestTimeout = 0;

  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    onLink: behind.onLink,
    saved: (withinMs) =>
      new Promise((resolve) => {
        if (saving === 0) return resolve();
        onSaved = resolve;
        setTimeout(resolve, withinMs);
      }),
    close: () => {
      server.close();
      server.closeAllConnections();
      agent.destroy();
    },
  };
}

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  for (let tried = 0; ; tried++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        // Past the last try any free port will do: the app opens, only without the reader's theme.
        server.listen(tried < TRIES ? FIRST_PORT + tried : 0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      return (server.address() as AddressInfo).port;
    } catch (error) {
      const taken = ["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");
      if (!taken || tried >= TRIES) throw error;
    }
  }
}

function say(outgoing: ServerResponse, status: number, detail: string): void {
  if (outgoing.headersSent) return void outgoing.destroy();
  outgoing.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ detail }));
}

function page(outgoing: ServerResponse, title: string, text: string): void {
  outgoing.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  outgoing.end(
    `<!doctype html><html lang=en><meta charset=utf-8><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;` +
      `max-width:28rem;margin:20vh auto;padding:0 1rem;color-scheme:light dark}h1{font-size:1.4rem}</style><h1>${title}</h1><p>${text}</p></html>`,
  );
}
