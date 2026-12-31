/** A name that every system takes for a file. */
export const fileName = (name: string, extension: string) =>
  `${name.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120).trim() || "IntuitRead"}.${extension}`;

export function saveBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const saveFile = (name: string, text: string, type = "text/plain"): void => saveBlob(name, new Blob([text], { type: `${type};charset=utf-8` }));

/** Files as one .zip, by their paths in it. */
export async function zipOf(files: Record<string, string | Uint8Array>): Promise<Blob> {
  const { strToU8, zipSync } = await import("fflate");
  const packed = zipSync(Object.fromEntries(Object.entries(files).map(([path, file]) => [path, typeof file === "string" ? strToU8(file) : file])));
  return new Blob([packed as Uint8Array<ArrayBuffer>], { type: "application/zip" });
}

/** The bytes of a picture kept as a data: address. */
export const pictureBytes = (src: string) => Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (char) => char.charCodeAt(0));
