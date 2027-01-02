/** The reader's own pictures, recordings and files, in the folders of their research. */
import { client, mediaAddress, type MediaFile } from "./api";

/** What the server takes too (services/media.py). PDFs are papers. */
const KINDS = {
  picture: ["png", "jpg", "jpeg", "gif", "webp"],
  video: ["mp4", "m4v", "mov", "webm"],
  audio: ["mp3", "m4a", "wav", "ogg", "oga"],
  document: ["docx", "pptx", "xlsx", "doc", "ppt", "xls", "odt", "odp", "ods", "rtf", "epub", "csv", "tsv", "txt", "md", "json", "tex"],
} as const;
export type MediaKind = keyof typeof KINDS;
export const MEDIA_KINDS: Record<MediaKind, string> = { picture: "Figures and pictures", video: "Videos", audio: "Recordings", document: "Documents" };
export const MEDIA_ACCEPT = Object.values(KINDS).flat().map((ending) => `.${ending}`).join(",");
const MOST_BYTES = 200 * 1024 * 1024;
const MOST_PICTURE = 10 * 1024 * 1024;

const endingOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
const ONE: Record<MediaKind, string> = { picture: "Picture", video: "Video", audio: "Recording", document: "Document" };

/** "PPTX", for a badge. */
export const formatOf = (file: MediaFile) => endingOf(file.name).toUpperCase() || ONE[file.kind];
export const nameOf = (file: MediaFile) => file.caption || file.name || ONE[file.kind];

export function sizeOf(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

/** Why a file can't be added, or null. */
export function refusalOf({ name, size }: { name: string; size: number }): string | null {
  const ending = endingOf(name);
  if (ending === "pdf") return `“${name}” is a PDF. Add it under Papers, where you can read it and take notes.`;
  const kind = (Object.keys(KINDS) as MediaKind[]).find((each) => (KINDS[each] as readonly string[]).includes(ending));
  if (!kind) return `“${name}” can’t be added. Media takes pictures, videos, recordings and documents such as Word, PowerPoint and Excel files.`;
  const most = kind === "picture" ? MOST_PICTURE : MOST_BYTES;
  return size > most ? `“${name}” is larger than ${most / 1024 / 1024} MB, the most ${kind === "picture" ? "a picture" : "a file"} can be.` : null;
}

/** Those that match the words, the last added first. */
export function findMedia(files: MediaFile[], query: string, kind: MediaKind | null): MediaFile[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return files.filter((file) => (!kind || file.kind === kind) && words.every((word) => `${file.name} ${file.caption}`.toLowerCase().includes(word)));
}

export async function addMedia(files: File[], folderId: string | null): Promise<{ added: MediaFile[]; failed: string[] }> {
  const added: MediaFile[] = [];
  const failed: string[] = [];
  // One after the other: they may be large.
  for (const file of files) {
    const refused = refusalOf(file);
    try {
      if (refused) throw new Error(refused);
      added.unshift(await client.addMedia(file, folderId));
    } catch (caught) {
      failed.push((caught as Error).message);
    }
  }
  return { added, failed };
}

export function download(file: MediaFile): void {
  const link = document.createElement("a");
  link.href = `${mediaAddress(file.id)}?download=true`;
  link.download = file.name;
  link.click();
}
