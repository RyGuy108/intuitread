"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { notebookPassageHref } from "@/lib/passage-link";

import { ChevronLeft } from "./icons";
import { NotebookEditor } from "./notebook-editor";
import type { Place } from "./notebook-nodes";

/** A notebook on its own page, with the notes beside the writing. */
export function NotebookPage({ id }: { id: string }) {
  const router = useRouter();
  const onOpen = useCallback((place: Place) => router.push(notebookPassageHref(place, id)), [router, id]);
  return (
    <main className="nbPage">
      <NotebookEditor
        id={id}
        layout="page"
        onOpen={onOpen}
        lead={
          <Link href="/?view=notebooks" className="iconButton" aria-label="Your notebooks" title="Your notebooks">
            <ChevronLeft />
          </Link>
        }
      />
    </main>
  );
}
