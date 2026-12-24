import { describe, expect, it } from "vitest";

import { readLines } from "./ndjson";

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function read(chunks: Uint8Array[]): Promise<unknown[]> {
  const seen: unknown[] = [];
  for await (const line of readLines(streamOf(chunks))) seen.push(line);
  return seen;
}

describe("readLines", () => {
  const bytes = new TextEncoder().encode('{"step":"“é”"}\n{"step":"b"}\n{"last":true}');

  it("reads lines however the network splits them, even inside a character", async () => {
    const expected = [{ step: "“é”" }, { step: "b" }, { last: true }];
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(await read([bytes.slice(0, cut), bytes.slice(cut)])).toEqual(expected);
    }
  });

  it("reads several lines from one chunk and none from an empty stream", async () => {
    expect(await read([bytes])).toHaveLength(3);
    expect(await read([])).toEqual([]);
  });
});
