"use client";

import { memo } from "react";

import type { NotebookSummary } from "@/lib/api";
import { calendarDay } from "@/lib/format";
import type { RecentItem } from "@/lib/recent-items";

import { useNotebookMenu, NOTEBOOK_DRAG } from "./folder-notebooks";
import { NotebookIcon } from "./icons";
import { RecentPaperRow, type PaperProps } from "./paper-list";

const day = (iso: string, opened = true) => {
  const said = calendarDay(iso);
  return opened ? said : `Added ${said.replace(/^(Today|Yesterday)$/, (word) => word.toLowerCase())}`;
};

/** What was used last here, papers and notebooks together. */
export function RecentList({ items, back, folderName, onMove, onError, ...row }: { items: RecentItem[]; back: string; folderName: (id: string | null) => string; onMove: (id: string, folderId: string | null) => void; onError: (message: string) => void } & Pick<PaperProps, "canShare" | "actions">) {
  return (
    <section className="recentItems" aria-labelledby="recent-heading" data-tour="list">
      <h2 id="recent-heading">Recently opened</h2>
      <table className="paperTable">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col" className="typeCol">
              Type
            </th>
            <th scope="col" className="folderCol">
              Folder
            </th>
            <th scope="col" className="date usedCol">
              Last opened
            </th>
            <th scope="col" className="actionsCol">
              <span className="visuallyHidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) =>
            item.kind === "paper" ? (
              <RecentPaperRow key={item.id} paper={item.paper} used={day(item.at, item.opened)} folderName={folderName(item.paper.folder_id)} {...row} />
            ) : (
              <NotebookRow key={item.id} notebook={item.notebook} used={day(item.at)} folder={folderName(item.notebook.folder_id)} back={back} onMove={onMove} onError={onError} />
            ),
          )}
        </tbody>
      </table>
    </section>
  );
}

const NotebookRow = memo(function NotebookRow({ notebook, used, folder, back, onMove, onError }: { notebook: NotebookSummary; used: string; folder: string; back: string; onMove: (id: string, folderId: string | null) => void; onError: (message: string) => void }) {
  const { menu, name, dialogs } = useNotebookMenu(onError, onMove);
  return (
    <tr draggable onDragStart={(event) => event.dataTransfer.setData(NOTEBOOK_DRAG, notebook.id)}>
      <td className="titleCell">
        <div className="recentName ofNotebook">
          <NotebookIcon />
          <div>{name(notebook, back)}</div>
        </div>
      </td>
      <td className="typeCol">Notebook</td>
      <td className="folderCol">{folder}</td>
      <td className="date usedCol">{used}</td>
      <td className="actionsCol">
        {menu(notebook)}
        {dialogs}
      </td>
    </tr>
  );
});
