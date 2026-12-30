// Writes public/csl/index.tsv, the list that the citation style picker searches, from a checkout of
// https://github.com/citation-style-language/styles:
//   node scripts/build-style-index.mjs <checkout>
// Then set STYLES_COMMIT in src/lib/cite-styles.ts to the commit it prints.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = process.argv[2];
if (!checkout) throw new Error("Say where the checkout of the styles is.");

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const plain = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (entity) => ENTITIES[entity]).replace(/\s+/g, " ").trim();

const rows = [];
for (const folder of ["", "dependent"]) {
  for (const file of readdirSync(join(checkout, folder)).filter((name) => name.endsWith(".csl"))) {
    const xml = readFileSync(join(checkout, folder, file), "utf8");
    const title = plain(/<title>([\s\S]*?)<\/title>/.exec(xml)[1]);
    const row = [file.slice(0, -4), title];
    // A journal that uses another's style only names it.
    if (folder) row.push(/<link\b[^>]*\brel="independent-parent"[^>]*>/.exec(xml)[0].match(/href="[^"]*\/([^"/]+)"/)[1]);
    rows.push(row);
  }
}
rows.sort((a, b) => a[1].localeCompare(b[1], "en") || a[0].localeCompare(b[0], "en"));
writeFileSync(fileURLToPath(new URL("../public/csl/index.tsv", import.meta.url)), rows.map((row) => row.join("\t")).join("\n") + "\n");
console.log(`${rows.length} styles, commit ${execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()}`);
