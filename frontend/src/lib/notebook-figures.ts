import type { PDFDocumentProxy } from "pdfjs-dist";

import { openPaperPdf } from "./ahead";
import { crop, cropObject, type Crop } from "./crops";
import type { Cut, FigureAttrs, Work } from "./notebook-schema";
import { readPaperLinks, type PaperObject } from "./objects";
import { readStructure, type OpenedPdf } from "./pdf";

/** Figures, tables and equations of papers that are not on screen, for a notebook. */

const OPEN = 4;
const papers = new Map<string, Promise<OpenedPdf>>();
const objects = new Map<string, Promise<PaperObject[]>>();
/** The papers on the screen, which have their PDF open already. */
const reading = new Map<string, PDFDocumentProxy>();

export function shareOpenPaper(paperId: string, doc: PDFDocumentProxy): () => void {
  reading.set(paperId, doc);
  return () => {
    if (reading.get(paperId) === doc) reading.delete(paperId);
  };
}

function openPaper(paperId: string): Promise<OpenedPdf> {
  let opening = papers.get(paperId);
  if (opening) papers.delete(paperId); // to the end: the last one used is closed last
  else {
    opening = openPaperPdf(paperId);
    opening.catch(() => papers.delete(paperId));
  }
  papers.set(paperId, opening);
  for (const [id, old] of papers) {
    if (papers.size <= OPEN) break;
    papers.delete(id);
    void old.then((pdf) => setTimeout(() => void pdf.destroy(), 20_000), () => undefined); // what is being drawn from it finishes
  }
  return opening;
}

export const docOf = async (paperId: string): Promise<PDFDocumentProxy> =>
  reading.get(paperId) ?? (await openPaper(paperId)).doc;

const drawn = new Map<string, Promise<Crop | null>>();
let last: Promise<unknown> = Promise.resolve();

/** The picture of a figure in a notebook. One at a time: pages are drawn on the page's own thread. */
export function drawFigure({ paperId, page, cut }: Pick<FigureAttrs, "paperId" | "page" | "cut">): Promise<Crop | null> {
  if (!cut) return Promise.resolve(null);
  const key = JSON.stringify([paperId, page, cut]);
  let picture = drawn.get(key);
  if (!picture) {
    picture = last.then(async () => {
      const doc = await docOf(paperId);
      return page > doc.numPages ? null : crop(doc, page, cut.box, !!cut.alone, cut.alone, cut.omit);
    });
    last = picture.catch(() => undefined);
    drawn.set(key, picture);
    picture.catch(() => drawn.delete(key));
  }
  return picture;
}

/** A figure or table cut out of its paper, to show and to put in a notebook. In turn, as above. */
export function cutFigure(paperId: string, object: PaperObject, work: Work | null): Promise<{ figure: FigureAttrs; src: string } | null> {
  const cut = last.then(async () => {
    const doc = await docOf(paperId);
    const figure = await figureOf(paperId, object, work, doc);
    const picture = figure && (await cropObject(doc, object));
    return picture ? { figure, src: picture.src } : null;
  });
  last = cut.catch(() => undefined);
  return cut;
}

/** The figures, tables and numbered equations of a paper. */
export function paperObjects(paperId: string): Promise<PaperObject[]> {
  let found = objects.get(paperId);
  if (!found) {
    found = openPaper(paperId).then(async ({ doc, sizes }) => {
      const links = await readPaperLinks(doc, sizes, await readStructure(doc, sizes));
      return links.objects ?? [];
    });
    objects.set(paperId, found);
    found.catch(() => objects.delete(paperId));
  }
  return found;
}

/** A figure, table or equation by its name, with the open PDF to cut it out of. */
export async function objectOf(paperId: string, label: string, page: number | null): Promise<{ doc: PDFDocumentProxy; object: PaperObject } | null> {
  const [all, doc] = await Promise.all([paperObjects(paperId), docOf(paperId)]);
  const named = all.filter((object) => object.label === label);
  const object = named.find((each) => each.page === page) ?? named[0];
  return object ? { doc, object } : null;
}

/** A figure, table or equation as a notebook keeps it. Null when it can't be cut out of the page. */
export async function figureOf(paperId: string, object: PaperObject, work: Work | null, doc?: PDFDocumentProxy): Promise<FigureAttrs | null> {
  const picture = await cropObject(doc ?? (await docOf(paperId)), object);
  if (!picture) return null;
  // An equation is cut again the way it was found, which leaves out the lines around it.
  const cut: Cut =
    object.kind === "equation" && object.box ? { box: object.box, alone: true, ...(object.omit ? { omit: object.omit } : {}) } : { box: picture.box };
  return { paperId, page: object.page, label: object.label, caption: object.caption, cut, width: picture.width, height: picture.height, work };
}
