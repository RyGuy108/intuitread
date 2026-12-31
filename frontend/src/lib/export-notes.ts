import { exportUrl } from "./api";
import { fileName, saveBlob, saveFile, zipOf } from "./save-file";

/** The notes on some papers as Markdown: one file, or a .zip with a file for each. */
export async function exportNotes(papers: ReadonlyArray<{ id: string; title: string }>): Promise<void> {
  const files: Record<string, string> = {};
  const waiting = papers.map((paper) => {
    // Two papers can have one title, and some systems take names that differ in capitals for the same.
    let name = fileName(paper.title, "md");
    for (let n = 2; Object.keys(files).some((each) => each.toLowerCase() === name.toLowerCase()); n += 1) name = fileName(`${paper.title.slice(0, 100)} ${n}`, "md");
    files[name] = "";
    return { id: paper.id, name };
  });
  const next = async (): Promise<void> => {
    const paper = waiting.shift();
    if (!paper) return;
    const response = await fetch(exportUrl(paper.id));
    if (!response.ok) throw new Error("The notes couldn’t be exported. Try again.");
    files[paper.name] = await response.text();
    return next();
  };
  await Promise.all([next(), next(), next(), next()]);
  const [first, ...rest] = Object.entries(files);
  if (first && !rest.length) saveFile(first[0], first[1], "text/markdown");
  else if (first) saveBlob(fileName(`Notes on ${papers.length} papers`, "zip"), await zipOf(files));
}
