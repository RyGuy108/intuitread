"use client";

import { useState } from "react";

import { client, type ZoteroCollection, type ZoteroImportResult } from "@/lib/api";
import { readDraft, remember } from "@/lib/drafts";

const USER_KEY = "intuitread.zoteroUser";

/**
 * Copy papers from a Zotero library. The API key is sent to the IntuitRead server for this one
 * request and never stored; only the numeric user ID is remembered in this browser.
 */
export function ZoteroImport({ parentId, onClose, onImported }: { /** The workspace or folder that the collection goes in. */ parentId: string | null; onClose: () => void; onImported: (folderId: string) => void }) {
  const [userId, setUserId] = useState(() =>
    typeof window === "undefined" ? "" : (readDraft(USER_KEY) ?? ""),
  );
  const [apiKey, setApiKey] = useState("");
  const [collections, setCollections] = useState<ZoteroCollection[] | null>(null);
  const [collection, setCollection] = useState("");
  const [limit, setLimit] = useState(25);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ZoteroImportResult | null>(null);

  const ready = /^\d+$/.test(userId.trim()) && apiKey.trim().length >= 8;

  async function connect() {
    setBusy("Connecting to Zotero…");
    setError(null);
    try {
      setCollections(await client.zoteroCollections(userId.trim(), apiKey.trim()));
      remember(USER_KEY, userId.trim());
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    setBusy("Importing papers. This can take a minute…");
    setError(null);
    const chosen = collections?.find((c) => c.key === collection);
    try {
      const done = await client.zoteroImport({
        user_id: userId.trim(),
        api_key: apiKey.trim(),
        collection_key: chosen?.key,
        collection_name: chosen?.name,
        parent_id: parentId ?? undefined,
        limit,
      });
      setResult(done);
      onImported(done.folder_id);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="zoteroPanel" aria-label="Import from Zotero">
      <div className="zoteroHead">
        <h2>Import from Zotero</h2>
        <button className="textButton" onClick={onClose}>
          Close
        </button>
      </div>
      {result ? (
        <div className="zoteroResult" role="status">
          <p>
            Imported {result.imported.length} {result.imported.length === 1 ? "paper" : "papers"}
            {result.skipped.length ? `, skipped ${result.skipped.length}` : ""}.
          </p>
          {result.notes > 0 && (
            <p>
              Brought in {result.notes} {result.notes === 1 ? "highlight or note" : "highlights and notes"}
              {result.noted_before
                ? `, also for ${result.noted_before} ${result.noted_before === 1 ? "paper" : "papers"} you already had`
                : ""}
              .
            </p>
          )}
          {result.left_out > 0 && (
            <p className="hint">
              {result.left_out} {result.left_out === 1 ? "drawing or area was" : "drawings and areas were"} left out, as
              {result.left_out === 1 ? " it has" : " they have"} no text.
            </p>
          )}
          {result.notes_failed.length > 0 && (
            <p className="hint">
              Couldn&apos;t read the highlights of {result.notes_failed.join(", ")}. Import again to try those once more.
            </p>
          )}
          {result.skipped.length > 0 && (
            <ul>
              {result.skipped.map((item, index) => (
                <li key={index}>
                  <strong>{item.title}</strong>: {item.reason}
                </li>
              ))}
            </ul>
          )}
          <div className="zoteroActions">
            <button className="button" onClick={() => setResult(null)}>
              Import more
            </button>
            <button className="button primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="hint">
            Create a read-only key at{" "}
            <a href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noreferrer">
              zotero.org/settings/keys
            </a>{" "}
            with &ldquo;Allow library access&rdquo; checked. Your user ID is shown on the same page. The key is used
            once and not saved.
          </p>
          <div className="zoteroFields">
            <label>
              <span>User ID</span>
              <input value={userId} inputMode="numeric" onChange={(event) => setUserId(event.target.value)} />
            </label>
            <label>
              <span>API key</span>
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setCollections(null);
                }}
              />
            </label>
            {!collections && (
              <button className="button" disabled={!ready || !!busy} onClick={() => void connect()}>
                Connect
              </button>
            )}
          </div>
          {collections && (
            <div className="zoteroFields">
              <label>
                <span>Collection</span>
                <select value={collection} onChange={(event) => setCollection(event.target.value)}>
                  <option value="">Whole library</option>
                  {collections.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.name} ({c.item_count})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Up to</span>
                <select value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
                  {[10, 25, 50, 100].map((n) => (
                    <option key={n} value={n}>
                      {n} papers
                    </option>
                  ))}
                </select>
              </label>
              <button className="button primary" disabled={!!busy} onClick={() => void run()}>
                Import
              </button>
            </div>
          )}
          <p className="hint">
            Papers with a PDF stored in Zotero are copied as they are. Others are fetched by arXiv ID or DOI when an
            open-access copy exists. Your highlights, their comments and your notes come along, on the page where you
            made them. A paper already in your library isn&apos;t added again, but gets any it is missing.
          </p>
        </>
      )}
      {busy && (
        <p className="status" role="status">
          {busy}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
