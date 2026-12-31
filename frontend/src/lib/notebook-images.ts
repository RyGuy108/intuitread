/** The writer's own pictures in a notebook. */
import { client } from "./api";
import type { ImageAttrs } from "./notebook-schema";

/** What every browser shows. The server takes nothing else either. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MOST_BYTES = 10 * 1024 * 1024;

const KEPT = 30;
const files = new Map<string, Promise<Blob>>();

function remember(id: string, file: Promise<Blob>): Promise<Blob> {
  files.delete(id);
  files.set(id, file);
  if (files.size > KEPT) files.delete(files.keys().next().value!);
  return file;
}

/** The file of a picture, as the writer gave it. */
export function notebookImage(id: string): Promise<Blob> {
  const known = files.get(id);
  if (known) return known;
  const file = remember(id, client.notebookImage(id));
  file.catch(() => files.delete(id));
  return file;
}

async function sizeOf(file: File): Promise<{ width: number; height: number }> {
  const src = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  } catch {
    throw new Error(`“${file.name}” can’t be opened as a picture.`);
  } finally {
    URL.revokeObjectURL(src);
  }
}

/** Keeps a picture and gives what stands for it in the document. */
export async function addPicture(file: File): Promise<ImageAttrs> {
  if (!PICTURE_TYPES.includes(file.type)) throw new Error(`“${file.name}” can’t be added. Only PNG, JPEG, GIF and WebP pictures can.`);
  if (file.size > MOST_BYTES) throw new Error(`“${file.name}” is larger than 10 MB, the most a picture can be.`);
  const { width, height } = await sizeOf(file);
  const { id } = await client.addNotebookImage(file);
  void remember(id, Promise.resolve(file));
  return { imageId: id, alt: "", caption: "", width, height, size: null };
}

/**
 * The pictures being pasted. Word, Excel and Google Docs put a picture of the words beside the
 * words themselves, and then it is the words that are meant.
 */
export function pastedPictures(data: DataTransfer | null): File[] {
  const pictures = [...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
  if (!pictures.length) return [];
  const html = data!.getData("text/html");
  if (html && new DOMParser().parseFromString(html, "text/html").body.textContent?.trim()) return [];
  return pictures;
}

export const LEAST_SIZE = 10;
/** A picture's width in percent of the writing, kept within bounds. */
export const sizeWithin = (percent: number) => Math.round(Math.min(100, Math.max(LEAST_SIZE, percent)));
