import { describe, expect, it } from "vitest";

import type { Repository } from "./api";
import { mainRepositories, readEach } from "./repositories";

const repository = (name: string, role: Repository["role"]): Repository => ({
  url: `https://github.com/${name}`,
  name,
  site: "GitHub",
  role,
  code: null,
});
const names = (all: Repository[]) => all.map(({ name }) => name);

describe("mainRepositories", () => {
  it("takes the authors' own and the reader's", () => {
    const all = [repository("me/added", "added"), repository("a/own", "own"), repository("b/tool", "mentioned"), repository("c/old", "cited")];
    expect(names(mainRepositories(all))).toEqual(["me/added", "a/own"]);
  });

  it("takes the only one the text names, and does not guess between two", () => {
    expect(names(mainRepositories([repository("a/x", "mentioned"), repository("c/old", "cited")]))).toEqual(["a/x"]);
    expect(mainRepositories([repository("a/x", "mentioned"), repository("b/y", "mentioned")])).toEqual([]);
    expect(mainRepositories([repository("c/old", "cited")])).toEqual([]);
  });
});

describe("readEach", () => {
  it("goes on after one that fails", async () => {
    const read: string[] = [];
    const failed = await readEach([repository("a/gone", "own"), repository("b/there", "own")], async ({ name }) => {
      if (name === "a/gone") throw new Error("This repository is private.");
      read.push(name);
    });
    expect(read).toEqual(["b/there"]);
    expect(failed).toEqual(["a/gone: This repository is private."]);
  });
});
