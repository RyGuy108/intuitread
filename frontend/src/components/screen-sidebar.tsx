"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { noticeRead, useAccount } from "@/lib/account";
import { client, type Connection, type Team } from "@/lib/api";
import { pauseDrawing } from "@/lib/draw-order";
import { laterComponent } from "@/lib/later";
import { viewToQuery, type View } from "@/lib/library-view";
import { folders as folderStore, libraryPapers, notebooks } from "@/lib/notebook-store";
import { paperIn, paperTab } from "@/lib/notebook-tabs";
import { leaveSidebar, showSidebar } from "@/lib/sidebar";

import { choicesFrom } from "./folder-choices";
import { folderContents, folderOptions, FoldersHead, FolderTree, HomeLink } from "./folder-tree";
import { NewFolderDialog } from "./new-folder-dialog";
import type { SettingsPage } from "./settings-dialog";
import { SidebarFoot, SidebarTop } from "./sidebar";
import { SideHandle } from "./side-handle";
import { TeamFolders } from "./team-folder";
import { WorkspaceSwitcher } from "./workspaces";

const SettingsDialog = laterComponent(() => import("./settings-dialog").then((code) => code.SettingsDialog));

/**
 * The library's sidebar beside papers and notebooks. Another paper or notebook opens where one is
 * read; a folder, Home and another workspace lead to the library.
 */
export function ScreenSidebar({ workspace, folderId, shown, onOpen }: { workspace: string | null; folderId: string | null; shown: string[]; onOpen: (id: string) => void }) {
  const router = useRouter();
  const account = useAccount();
  const folders = folderStore.use();
  const papers = libraryPapers.use();
  const written = notebooks.use();
  const contents = useMemo(() => folderContents(papers ?? [], written ?? []), [papers, written]);
  const [parent, setParent] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsPage | "first" | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [team, setTeam] = useState<Team | null>(null);

  const open = folders?.find(({ id }) => id === workspace);
  const teamId = open?.team_id;
  useEffect(() => {
    if (!teamId) return;
    let left = false;
    void client.teams().then((teams) => !left && setTeam(teams.find(({ id }) => id === teamId) ?? null), () => undefined);
    return () => {
      left = true;
    };
  }, [teamId]);

  const go = (view: View) => {
    leaveSidebar();
    pauseDrawing();
    router.push(`/?${viewToQuery(view)}`);
  };
  return (
    <>
      <div className="sidebarBackdrop" onClick={() => showSidebar(false)} aria-hidden />
      <aside className="libSidebar" aria-label="Library" onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && leaveSidebar()}>
        <SideHandle side="folders" />
        <SidebarTop>{workspace && <HomeLink open={false} onOpen={() => go({ kind: "folder", id: workspace, tab: "recent" })} />}</SidebarTop>
        <div className="sidebarBody">
          {teamId && team?.id === teamId && <TeamFolders team={team} selected={null} onSelect={(id) => go({ kind: "teamFolder", id })} />}
          {folders && workspace && (
            <>
              <FoldersHead title={teamId ? "Your folders" : "Folders"} onNew={() => setParent(workspace)} />
              <FolderTree
                folders={folders}
                parentId={workspace}
                selected={null}
                around={folderId}
                shown={shown.map((id) => paperIn(id) ?? id)}
                onSelect={(id) => go({ kind: "folder", id })}
                onNewSubfolder={setParent}
                contents={contents}
                onItem={({ id, notebook }) => {
                  leaveSidebar();
                  onOpen(notebook ? id : paperTab(id));
                }}
              />
            </>
          )}
        </div>
        <SidebarFoot
          onLeave={leaveSidebar}
          onSettings={() => {
            setSettings("first");
            void client.connections().then(setConnections, () => undefined);
          }}
        >
          {folders && (
            <WorkspaceSwitcher
              workspaces={folders.filter((folder) => !folder.parent_id)}
              current={workspace}
              name={open?.name ?? "Library"}
              onOpen={(id) => go({ kind: "folder", id, tab: "recent" })}
            />
          )}
        </SidebarFoot>
      </aside>
      {folders && parent && (
        <NewFolderDialog
          options={choicesFrom(folderOptions(folders), parent).own}
          initialParent={parent}
          onCreate={async (name, inside) => {
            await client.createFolder(name, inside);
            await folderStore.refresh();
          }}
          onClose={() => setParent(null)}
        />
      )}
      {settings && (
        <SettingsDialog
          account={account}
          connections={connections}
          onConnections={setConnections}
          page={settings === "first" ? null : settings}
          onPage={setSettings}
          onClose={() => {
            setSettings(null);
            noticeRead();
          }}
        />
      )}
    </>
  );
}
