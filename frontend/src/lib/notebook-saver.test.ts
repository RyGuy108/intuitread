import type { JSONContent } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api";
import { NotebookSaver, unsavedWriting, type SaveStatus } from "./notebook-saver";

const doc = (text: string): JSONContent => ({ type: "doc", content: [{ type: "text", text }] });

describe("NotebookSaver", () => {
  const kept = new Map<string, string>();
  let status: SaveStatus[];
  beforeEach(() => {
    kept.clear();
    status = [];
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const saver = (send: any) => new NotebookSaver("n", 1, (now) => status.push(now), send);

  it("saves once after a pause, with the revision it had, and then the next one", async () => {
    let revision = 1;
    const send = vi.fn(async () => ({ revision: ++revision, words: 1 }));
    const saving = saver(send);
    saving.change(() => doc("a"));
    saving.change(() => doc("ab"));
    await vi.runAllTimersAsync();
    expect(send.mock.calls).toEqual([["n", doc("ab"), 1]]);
    saving.change(() => doc("abc"));
    await saving.flush();
    expect(send).toHaveBeenLastCalledWith("n", doc("abc"), 2);
    expect(status.at(-1)).toBe("saved");
    expect(unsavedWriting("n")).toBeNull();
  });

  it("saves every few seconds for someone who never pauses", async () => {
    const send = vi.fn(async () => ({ revision: 2, words: 1 }));
    const saving = saver(send);
    for (let i = 0; i < 12; i += 1) {
      saving.change(() => doc("typing"));
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops when the notebook was changed elsewhere, and keeps the writing", async () => {
    const send = vi.fn(async () => {
      throw new ApiError("changed", 409);
    });
    const saving = saver(send);
    saving.change(() => doc("mine"));
    await vi.runAllTimersAsync();
    saving.change(() => doc("more"));
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
    expect(status.at(-1)).toBe("changed");
    expect(unsavedWriting("n")?.content).toEqual(doc("mine"));
  });

  it("stops when the notebook was deleted elsewhere", async () => {
    const send = vi.fn(async () => {
      throw new ApiError("notebook not found", 404);
    });
    const saving = saver(send);
    saving.change(() => doc("mine"));
    await vi.runAllTimersAsync();
    expect(status.at(-1)).toBe("deleted");
    expect(unsavedWriting("n")?.content).toEqual(doc("mine"));
  });

  it("goes on when the version saved elsewhere is the same writing", async () => {
    const send = vi.fn().mockRejectedValueOnce(new ApiError("changed", 409)).mockResolvedValue({ revision: 6, words: 1 });
    const saving = new NotebookSaver("n", 1, (now) => status.push(now), send, async () => ({ content: doc("same"), revision: 5 }));
    saving.change(() => doc("same"));
    await vi.runAllTimersAsync();
    expect(status.at(-1)).toBe("saved");
    expect(unsavedWriting("n")).toBeNull();
    saving.change(() => doc("more"));
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenLastCalledWith("n", doc("more"), 5);
  });

  it("tries again by itself when the connection fails", async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({ revision: 2, words: 1 });
    saver(send).change(() => doc("a"));
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
    expect(status).toContain("failed");
    expect(status.at(-1)).toBe("saved");
  });
});
