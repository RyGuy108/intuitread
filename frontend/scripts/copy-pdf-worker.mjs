// Copy runtime assets from node_modules into /public so they always match the installed versions:
// pdf.js, its worker (pdf.js renders in a web worker) and the fonts of the MathLive equation editor.
import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
// pdf.js is served as it is, not bundled, so that a paper's page can load it before the app's code.
for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
  const target = join(process.cwd(), "public", file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(require.resolve(`pdfjs-dist/build/${file}`), target);
  console.log(`copied pdf.js to ${target}`);
}

// What pdf.js loads only for papers that need it: decoders for JPEG 2000 and JBIG2 pictures, fonts
// that a PDF names but doesn't hold, and the tables of Asian fonts. Without them such pictures and
// letters are left out of the page.
const pdfjs = dirname(dirname(require.resolve("pdfjs-dist/build/pdf.min.mjs")));
for (const folder of ["wasm", "standard_fonts", "cmaps", "iccs"]) {
  cpSync(join(pdfjs, folder), join(process.cwd(), "public", "pdfjs", folder), { recursive: true });
}

const fonts = join(process.cwd(), "node_modules", "mathlive", "fonts");
const fontsTarget = join(process.cwd(), "public", "mathlive-fonts");
cpSync(fonts, fontsTarget, { recursive: true });
console.log(`copied MathLive fonts to ${fontsTarget}`);
