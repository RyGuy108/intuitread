"use client";

import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useEffect, useMemo } from "react";

import { client, type Retraction } from "./api";
import { citationsIn, workKey, type Works } from "./notebook-citations";
import { share } from "./notebook-store";

export type Retractions = ReadonlyMap<string, Retraction>;

/** For a work that nothing is known of, such as a paper that has left the library. */
export const NO_CHECK: Retraction = { paper_id: null, source_id: null, retracted: null, checked_at: null, can_check: true };

const all = share(client.retractions);
const NONE: Retractions = new Map();
const AGAIN_MS = 3_000;
/** Lookups take seconds. One that takes longer is there the next time. */
const MOST_TIMES = 5;

/** By `workKey`. Asked for again when there are other works, and while some are being looked up. */
export function useRetractions(works: Works): Retractions {
  const found = all.use();
  const count = works.size;
  useEffect(() => {
    if (!count) return;
    let times = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      await all.refresh().catch(() => undefined);
      if (all.now()?.checking && ++times <= MOST_TIMES) timer = setTimeout(() => void ask(), AGAIN_MS);
    };
    timer = setTimeout(() => void ask(), 0);
    return () => {
      times = MOST_TIMES;
      clearTimeout(timer);
    };
  }, [count]);
  return useMemo(() => (found ? new Map(found.works.map((each) => [workKey({ paperId: each.paper_id, sourceId: each.source_id }), each])) : NONE), [found]);
}

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** What is known, and as of when. OpenAlex says that a work was retracted, but not why. */
export function retractionText({ retracted, checked_at, can_check }: Retraction): string {
  if (retracted === null || !checked_at) return can_check ? "Not checked for retraction." : "Not checked for retraction: it has no DOI to look it up by.";
  const when = DATE.format(new Date(checked_at));
  return retracted ? `Retracted, according to OpenAlex on ${when}. It doesn’t give the reason.` : `No retraction on record in OpenAlex on ${when}.`;
}

/** The retracted works that are cited, each once, in the order they are cited. */
export function retractedIn(doc: JSONContent, known: Retractions): string[] {
  return [...new Set(citationsIn(doc).map(workKey))].filter((key) => known.get(key)?.retracted);
}

/** Where a work is cited first. */
export function placeOfWork(doc: ProseMirrorNode, key: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (["citation", "passage", "figure"].includes(node.type.name) && workKey(node.attrs) === key) found = pos;
    return true;
  });
  return found;
}
