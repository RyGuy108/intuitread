/** A PDF with a sentence a line, made here so that the tests need no files. `drawn` is a second page
 *  in PDF's own words. */
export function makePdf(lines: string[], drawn?: string): Buffer {
  const text = lines.map((line, i) => `BT /F1 ${i ? 12 : 20} Tf 72 ${720 - i * 28} Td (${line}) Tj ET`).join("\n");
  const page = (contents: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << /Font << /F1 5 0 R >> >> >>`;
  const stream = (words: string) => `<< /Length ${words.length} >>\nstream\n${words}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R${drawn ? " 6 0 R" : ""}] /Count ${drawn ? 2 : 1} >>`,
    page(4),
    stream(text),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...(drawn ? [page(7), stream(drawn)] : []),
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  const size = objects.length + 1;
  out += `xref\n0 ${size}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${out}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}
