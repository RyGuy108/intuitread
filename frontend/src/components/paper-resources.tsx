"use client";

import { useEffect, useState } from "react";

import { client, type PaperResource } from "@/lib/api";
import { InlineInput } from "./inline-controls";
import { Close, Plus } from "./icons";

const FIRST = 4;
const KIND: Record<PaperResource["kind"], string> = { code: "Code", dataset: "Dataset", model: "Model", other: "Link" };
const ROLE: Record<PaperResource["role"], string | null> = {
  own: null,
  mentioned: null,
  cited: "In the references",
  added: "Added by you",
};

/** The code, datasets and models that go with a paper, each with what the paper says of it. */
export function PaperResources({
  paperId,
  onJump,
}: {
  paperId: string;
  onJump: (page: number, quote?: string) => void;
}) {
  const [links, setLinks] = useState<PaperResource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let left = false;
    client.resources(paperId).then(
      (found) => !left && setLinks(found),
      (caught: Error) => !left && setError(caught.message),
    );
    return () => {
      left = true;
    };
  }, [paperId]);

  function change(action: Promise<PaperResource[]>) {
    setError(null);
    action.then(
      (found) => {
        setLinks(found);
        setAdding(false);
      },
      (caught: Error) => setError(caught.message),
    );
  }

  return (
    <section className="card" aria-labelledby="code-and-data">
      <div className="cardHead">
        <h3 id="code-and-data" className="cardTitle">
          Code and data
        </h3>
        {!adding && (
          <button className="textButton" onClick={() => setAdding(true)}>
            <Plus /> Add link
          </button>
        )}
      </div>
      {adding && (
        <InlineInput
          label="Address of a repository or dataset"
          placeholder="https://github.com/…"
          submitLabel="Add"
          onSubmit={(url) => change(client.addResource(paperId, url))}
          onCancel={() => {
            setAdding(false);
            setError(null);
          }}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {links?.length === 0 && !adding && <p className="hint resourcesNone">No code or data links found in this PDF.</p>}
      {!!links?.length && (
        <ul className="resources">
          {(all ? links : links.slice(0, FIRST)).map((link) => (
            <li key={link.url}>
              <div className="resourceText">
                <a href={link.url} target="_blank" rel="noopener noreferrer">
                  {link.name}
                </a>
                <span className="recordByline">
                  <span>{KIND[link.kind]}</span>
                  {link.kind !== "other" && <span>{link.site}</span>}
                  {ROLE[link.role] && <span>{ROLE[link.role]}</span>}
                </span>
                {link.page_number !== null && (
                  <button className="resourceQuote" onClick={() => onJump(link.page_number!, link.quote || undefined)}>
                    {link.quote && <span>“{link.quote}”</span>} <span className="resourcePage">p. {link.page_number}</span>
                  </button>
                )}
              </div>
              <button
                className="iconButton small"
                aria-label={`Remove ${link.name}`}
                title="Remove from this list"
                onClick={() => change(client.removeResource(paperId, link.url))}
              >
                <Close />
              </button>
            </li>
          ))}
        </ul>
      )}
      {links && links.length > FIRST && (
        <button className="textButton" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${links.length}`}
        </button>
      )}
    </section>
  );
}
