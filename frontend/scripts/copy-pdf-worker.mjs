// Copy runtime assets from node_modules into /public so they always match the installed versions:
// the pdf.js worker (pdf.js renders in a web worker) and the fonts of the MathLive equation editor.
import { copyFileSync, cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const source = require.resolve("pdfjs-dist/build/pdf.worker.min.mjs");
const target = join(process.cwd(), "public", "pdf.worker.min.mjs");
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log(`copied pdf.js worker to ${target}`);

const fonts = join(process.cwd(), "node_modules", "mathlive", "fonts");
const fontsTarget = join(process.cwd(), "public", "mathlive-fonts");
cpSync(fonts, fontsTarget, { recursive: true });
console.log(`copied MathLive fonts to ${fontsTarget}`);
