"use client";

import { useState } from "react";

import { client, type TeamFolder, type TeamPaper } from "@/lib/api";

import { PaperDetailsDialog } from "./paper-details";
import { ReferenceList } from "./reference-list";

/** A team folder as one reference list, the same for everyone in the team. */
export function TeamReferences({
  folder,
  papers,
  shown,
  onCorrected,
}: {
  folder: TeamFolder;
  /** All of the folder's papers: a key does not depend on what is searched for. */
  papers: TeamPaper[];
  shown: TeamPaper[];
  onCorrected: (paper: TeamPaper) => void;
}) {
  const [editing, setEditing] = useState<TeamPaper | null>(null);
  return (
    <>
      <ReferenceList
        name={folder.name}
        papers={papers}
        shown={shown}
        onEdit={folder.can_edit ? (id) => setEditing(papers.find((paper) => paper.id === id) ?? null) : undefined}
      />
      {editing && (
        <PaperDetailsDialog
          paper={editing}
          note="A correction reaches everyone in the team. A detail that someone has changed on their own copy stays as they have it."
          onLookUp={(query) => client.lookupTeamPaper(editing.id, query)}
          onSave={async (details) => {
            onCorrected(await client.updateTeamPaper(editing.id, details));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
