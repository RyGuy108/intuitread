"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { startNotebook } from "@/lib/notebook-store";
import { keepTabs, moveTab, openTabs, paperIn, paperTab, useOpenTabs, withoutTab, withUse } from "@/lib/notebook-tabs";
import { hasWindow, notebookWindow, openNotebookWindow, showPaper } from "@/lib/windows";
import { returnToPaper } from "@/lib/workspace";

import { OpenTabsRow, type Switching } from "./open-tabs";

/** The tabs of all that is open, over a paper. */
export function ReaderTabs({
  paperId,
  folderId,
  title,
  beside,
  onBeside,
  onError,
}: {
  paperId: string;
  /** The folder of the paper. A new notebook goes there too. */
  folderId: string | null;
  title: string;
  /** The notebook that is open beside the paper. */
  beside: string | null;
  onBeside: (notebookId: string) => void;
  onError: (caught: unknown) => void;
}) {
  const router = useRouter();
  const here = paperTab(paperId);
  const open = useOpenTabs();
  const [dragged, setDragged] = useState<string | null>(null);
  const [switching, setSwitching] = useState<Switching>(null);
  useEffect(() => keepTabs(withUse(openTabs(), here)), [here]);

  function goTo(id: string | null, notebook: string | null) {
    const paper = id && paperIn(id);
    if (!id) router.push("/");
    else if (!paper && hasWindow(notebookWindow(id))) openNotebookWindow(id);
    else if (!paper) router.push(`/notebooks/${id}`);
    else if (showPaper(paper, { page: null, quote: null }) === "here") {
      returnToPaper(paper);
      router.push(`/papers/${paper}${notebook ? `?notebook=${notebook}` : ""}`);
    }
  }
  function openOne(id: string, asBeside: boolean) {
    if (id === here) return;
    if (asBeside && !paperIn(id)) onBeside(id);
    else goTo(id, beside);
  }
  return (
    <OpenTabsRow
      open={open}
      shown={beside ? [here, beside] : [here]}
      active={here}
      folderId={folderId}
      title={title}
      onOpen={openOne}
      onNew={(name, asBeside) => void startNotebook(name, folderId).then((made) => openOne(made.id, asBeside), onError)}
      onClose={(id) => {
        const { next, ...rest } = withoutTab(openTabs(), id);
        keepTabs(rest);
        if (id === here) goTo(next, beside);
      }}
      onMove={(id, to) => keepTabs({ ...open, tabs: moveTab(open.tabs, id, to) })}
      dragged={dragged}
      onDrag={setDragged}
      switching={switching}
      onSwitching={setSwitching}
    />
  );
}
