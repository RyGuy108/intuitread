"use client";

import type { Attachment } from "./api";
import { PDF_FILES } from "./early";
import { loadPdfJs } from "./pdf";

/** The most text one attachment sends with a question (the API accepts up to 60,000). */
const ATTACHMENT_CHARS = 60_000;
export const MAX_ATTACHMENTS = 5;
const MAX_BYTES = 30 * 1024 * 1024;

const TEXT_TYPES = /\.(txt|md|markdown|tex|bib|csv|tsv|json|py|r|m|jl|js|ts|ipynb|html?)$/i;

export class AttachmentError extends Error {}

export function isSupported(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name) || file.type.startsWith("text/") || TEXT_TYPES.test(file.name);
}

/** Squash runs of blank space and cut to the limit, saying so when it cuts. */
export function clipText(text: string, limit = ATTACHMENT_CHARS): string {
  const flat = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (flat.length <= limit) return flat;
  const note = "\n\n[… the rest of this file was cut to fit]";
  return flat.slice(0, limit - note.length) + note;
}

/** Read a file the reader attaches to a question: the text of a PDF, or a text file as is. */
export async function readAttachment(file: File): Promise<Attachment> {
  if (file.size > MAX_BYTES) throw new AttachmentError(`${file.name} is larger than 30 MB.`);
  if (!isSupported(file)) throw new AttachmentError(`${file.name}: attach a PDF or a text file (.txt, .md, .tex, .csv…).`);
  let text: string;
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const pdfjs = await loadPdfJs();
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), ...PDF_FILES });
    try {
      const doc = await task.promise;
      const pages: string[] = [];
      let length = 0;
      for (let number = 1; number <= doc.numPages && length < ATTACHMENT_CHARS; number += 1) {
        const content = await (await doc.getPage(number)).getTextContent();
        const pageText = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
        pages.push(`[p. ${number}] ${pageText}`);
        length += pageText.length;
      }
      text = pages.join("\n\n");
    } catch {
      throw new AttachmentError(`${file.name} could not be read as a PDF.`);
    } finally {
      void task.destroy();
    }
  } else {
    text = await file.text();
  }
  const clipped = clipText(text);
  if (!clipped) throw new AttachmentError(`${file.name} has no text to read (a scanned PDF?).`);
  return { name: file.name.slice(0, 200), text: clipped };
}
