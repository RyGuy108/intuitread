"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import { client, mediaAddress, type Folder, type MediaFile } from "@/lib/api";
import { folderPath } from "@/lib/folder-path";
import { relativeDay } from "@/lib/format";
import { holds, type Place } from "@/lib/library-view";
import { download, findMedia, formatOf, MEDIA_ACCEPT, MEDIA_KINDS, nameOf, sizeOf, type MediaKind } from "@/lib/media";
import { media } from "@/lib/notebook-store";
import { useNearView } from "@/lib/use-near-view";
import { useOnReturn } from "@/lib/use-on-return";
import { usePicture } from "@/lib/use-picture";

import { Dialog } from "./dialog";
import { DocIcon, Download, FolderIcon, More, PictureIcon, Plus, SoundIcon, VideoIcon } from "./icons";
import { Menu } from "./menu";

/** Dragged onto a folder, a file moves there. */
export const MEDIA_DRAG = "text/x-media";

const ICONS: Record<MediaKind, React.ReactNode> = { picture: <PictureIcon />, video: <VideoIcon />, audio: <SoundIcon />, document: <DocIcon /> };

/** The pictures, recordings and files of a workspace or folder. */
export function MediaHome({
  folders,
  place,
  query,
  onAdd,
  onMove,
  onError,
}: {
  folders: Folder[];
  place: Place;
  query: string;
  onAdd: (files: File[]) => void;
  onMove: (file: MediaFile) => void;
  onError: (message: string | null) => void;
}) {
  const every = media.use();
  const open = place.kind === "folder" ? place.id : null;
  const [kind, setKind] = useState<MediaKind | null>(null);
  const [showing, setShowing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<MediaFile | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useOnReturn(useCallback(() => void media.refresh().catch(() => undefined), []));

  // Of no folder any more, a file shows wherever one looks, so that it isn't lost.
  const here = useMemo(() => (every ?? []).filter((file) => !file.folder_id || holds(folders, place)(file.folder_id)), [every, folders, place]);
  const kinds = (Object.keys(MEDIA_KINDS) as MediaKind[]).filter((each) => here.some((file) => file.kind === each));
  const only = kind && kinds.includes(kind) ? kind : null;
  const shown = useMemo(() => findMedia(here, query, only), [here, query, only]);
  const opened = here.find(({ id }) => id === showing);
  const pathOf = (id: string | null) => {
    const path = folderPath(folders, id);
    return path.slice(path.findIndex((folder) => folder.id === open) + 1).map((folder) => folder.name).join(" / ");
  };

  const addButton = (
    <>
      <button type="button" className="button" title="You can also drop files on this page" onClick={() => picker.current?.click()}>
        <Plus /> Add files
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept={MEDIA_ACCEPT}
        aria-label="Choose files to add"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) onAdd(files);
        }}
      />
    </>
  );

  if (!every)
    return (
      <p className="emptyState small" role="status">
        Loading your media…
      </p>
    );
  return (
    <>
      {!here.length ? (
        <div className="emptyState">
          <h2>Keep what goes with your papers</h2>
          <p>Figures you made, photos, recordings, videos, slides and documents. Your pictures can go into any notebook, from Figures beside the writing.</p>
          {addButton}
        </div>
      ) : (
        <>
          <div className="listToolbar">
            {addButton}
            {kinds.length > 1 && (
              <select className="mediaKind" aria-label="Kind" value={only ?? ""} onChange={(event) => setKind((event.target.value || null) as MediaKind | null)}>
                <option value="">All kinds</option>
                {kinds.map((each) => (
                  <option key={each} value={each}>
                    {MEDIA_KINDS[each]}
                  </option>
                ))}
              </select>
            )}
          </div>
          {shown.length ? (
            <ul className="mediaCards">
              {shown.map((file) => {
                const path = pathOf(file.folder_id);
                return (
                  <li key={file.id} className="mediaCard" draggable onDragStart={(event) => event.dataTransfer.setData(MEDIA_DRAG, file.id)}>
                    <button type="button" className="mediaThumb" aria-label={`Open ${nameOf(file)}`} onClick={() => setShowing(file.id)}>
                      <Thumb file={file} />
                    </button>
                    <div className="mediaAbout">
                      <p className="mediaName" title={nameOf(file)}>
                        {nameOf(file)}
                      </p>
                      <Menu
                        label={`Actions for ${nameOf(file)}`}
                        buttonClassName="iconButton small"
                        button={<More />}
                        align="end"
                        items={[
                          { label: "Open", onSelect: () => setShowing(file.id) },
                          { label: "Download", onSelect: () => download(file) },
                          { label: "Move…", hint: "To a folder, or to another workspace", onSelect: () => onMove(file) },
                          "divider",
                          { label: "Delete", danger: true, onSelect: () => setRemoving(file) },
                        ]}
                      />
                    </div>
                    <p className="mediaMeta">
                      {path && (
                        <span className="cardFolder">
                          <FolderIcon /> <span>{path}</span>
                        </span>
                      )}
                      <span>{[file.kind === "picture" ? null : formatOf(file), file.size > 0 ? sizeOf(file.size) : null, relativeDay(file.created_at)].filter(Boolean).join(" · ")}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="emptyState small">Nothing here matches{query.trim() ? ` “${query.trim()}”` : ""}.</p>
          )}
        </>
      )}
      {opened && <MediaDialog key={opened.id} file={opened} onClose={() => setShowing(null)} onError={onError} />}
      {removing && (
        <Dialog title={`Delete “${nameOf(removing)}”?`} onClose={() => setRemoving(null)}>
          <p>{removing.kind === "picture" ? "Notebooks that already show it keep it." : "This can’t be undone."}</p>
          <div className="detailsActions">
            <button type="button" className="button" onClick={() => setRemoving(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="button danger"
              onClick={() => {
                client.deleteMedia(removing.id).then(
                  () => media.set((all) => (all ?? []).filter(({ id }) => id !== removing.id)),
                  (caught: Error) => onError(caught.message),
                );
                setRemoving(null);
              }}
            >
              Delete
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function Thumb({ file }: { file: MediaFile }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useNearView(box, useCallback(() => setNear(true), []));
  const src = usePicture(file.id, near && file.kind === "picture");
  return (
    <span ref={box} className="mediaSign">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local blob: URL, nothing to optimize
        <img src={src} alt="" draggable={false} />
      ) : (
        <>
          {ICONS[file.kind]}
          {file.kind !== "picture" && <span>{formatOf(file)}</span>}
        </>
      )}
    </span>
  );
}

function Picture({ file }: { file: MediaFile }) {
  const src = usePicture(file.id);
  if (src === null) return <p className="hint">It can’t be shown now.</p>;
  // eslint-disable-next-line @next/next/no-img-element -- a local blob: URL, nothing to optimize
  return src ? <img src={src} alt={file.caption || file.name} /> : <p className="mediaSign">{ICONS.picture}</p>;
}

/** The file itself, as far as a browser can show it, with what it is called. */
function MediaDialog({ file, onClose, onError }: { file: MediaFile; onClose: () => void; onError: (message: string) => void }) {
  const [caption, setCaption] = useState(file.caption);
  const address = mediaAddress(file.id);
  const save = () => {
    const next = caption.trim();
    if (next === file.caption) return;
    client.keepMedia(file.id, { caption: next }).then(
      (saved) => media.set((all) => (all ?? []).map((each) => (each.id === saved.id ? saved : each))),
      (caught: Error) => onError(caught.message),
    );
  };
  const close = () => {
    save();
    onClose();
  };
  return (
    <Dialog title={file.name || nameOf(file)} className="mediaDialog" onClose={close}>
      {file.kind === "picture" ? (
        <Picture file={file} />
      ) : file.kind === "video" ? (
        <video src={address} controls preload="metadata" />
      ) : file.kind === "audio" ? (
        <audio src={address} controls preload="metadata" />
      ) : (
        <p className="mediaSign">
          {ICONS.document}
          <span>Opens in its own program once it is downloaded.</span>
        </p>
      )}
      <label className="mediaCaption">
        <span>Caption</span>
        <textarea rows={2} maxLength={2000} value={caption} placeholder="What it shows" onChange={(event) => setCaption(event.target.value)} onBlur={save} />
      </label>
      <div className="dialogActions">
        <span className="hint">{[formatOf(file), file.size > 0 ? sizeOf(file.size) : null, `added ${relativeDay(file.created_at)}`].filter(Boolean).join(" · ")}</span>
        <button type="button" className="button" onClick={() => download(file)}>
          <Download /> Download
        </button>
      </div>
    </Dialog>
  );
}
