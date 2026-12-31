// Makes public/meaning/ from potion-base-8M (MinishLab, MIT), the table of word vectors that finds
// notes by what they mean. It runs in the reader's browser: no AI service is asked, and no note is
// sent anywhere. Only needed to change the table; the result is kept in the repository.
//
//   node scripts/build-word-meanings.mjs model.safetensors vocab.txt
//
// Both files are from https://huggingface.co/minishlab/potion-base-8M, revision
// bf8b056651a2c21b8d2565580b8569da283cab23. vocab.txt is the vocabulary of its tokenizer.json,
// one word piece a line, in order.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const MODEL_SHA256 = "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2";
// The columns go from the most to the least telling, so the first half does nearly as well.
const KEPT = 128;

const [modelPath, vocabPath] = process.argv.slice(2);
const model = readFileSync(modelPath);
if (createHash("sha256").update(model).digest("hex") !== MODEL_SHA256) throw new Error("This is not the expected model file.");
const headerSize = Number(model.readBigUInt64LE(0));
const { embeddings } = JSON.parse(model.subarray(8, 8 + headerSize).toString());
const [rows, columns] = embeddings.shape;
const at = 8 + headerSize + embeddings.data_offsets[0];
const words = readFileSync(vocabPath, "utf8").split("\n").slice(0, rows);

const scales = new Float32Array(rows);
const values = new Int8Array(rows * KEPT);
for (let row = 0; row < rows; row++) {
  const vector = Array.from({ length: KEPT }, (_, column) => model.readFloatLE(at + (row * columns + column) * 4));
  scales[row] = Math.max(...vector.map(Math.abs)) / 127;
  if (scales[row]) vector.forEach((value, column) => (values[row * KEPT + column] = Math.round(value / scales[row])));
}
const folder = new URL("../public/meaning/", import.meta.url);
mkdirSync(folder, { recursive: true });
writeFileSync(new URL("words.txt", folder), words.join("\n"));
writeFileSync(new URL("vectors.bin", folder), Buffer.concat([Buffer.from(scales.buffer), Buffer.from(values.buffer)]));
console.log(`${rows} word pieces, ${KEPT} numbers each`);
