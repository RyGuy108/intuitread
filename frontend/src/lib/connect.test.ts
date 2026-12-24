import { afterEach, describe, expect, it, vi } from "vitest";

import { client, type ConnectedPassage, type Connection } from "./api";
import { byRelation, connect, connectionNote, otherPassages, type Connected } from "./connect";

const passage: ConnectedPassage = {
  paper_id: "b",
  title: "Linformer [v2]",
  authors: ["Sinong Wang"],
  year: 2020,
  page_number: 3,
  page_end: null,
  quote: "Attention takes linear time.",
  kind: "text",
  note: "",
};
const other = { ...passage, quote: "Something else." };
const found: Connection = { relation: "contradicts", note: "It needs only linear time.", passage };

afterEach(() => vi.restoreAllMocks());

describe("connecting a passage", () => {
  it("shows contradictions first and leaves out empty groups", () => {
    const groups = byRelation([{ ...found, relation: "adds" }, found]);
    expect(groups.map((group) => group.label)).toEqual(["Contradicts it", "Adds to it"]);
  });

  it("does not list a passage twice", () => {
    expect(otherPassages({ searched: 2, passages: [passage, other] }, [found])).toEqual([other]);
  });

  it("writes a note that links to the other paper", () => {
    expect(connectionNote(found)).toBe("[[Linformer v2]], p. 3: It needs only linear time.");
    expect(connectionNote({ ...found, note: "" })).toContain("“Attention takes linear time.”");
  });

  it("shows the passages before the AI has read them, and asks only once", async () => {
    const nearby = vi.spyOn(client, "nearby").mockResolvedValue({ searched: 1, passages: [passage] });
    let answer: (found: Connection[]) => void = () => undefined;
    const judged = vi.spyOn(client, "connect").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const seen: Connected[] = [];
    connect("a", { text: "Attention is slow.", page: 1 }, "undergrad", (state) => seen.push(state));
    await vi.waitFor(() => expect(seen.at(-1)?.nearby?.passages).toHaveLength(1));
    expect(seen.at(-1)?.connections).toBeNull();
    answer([found]);
    await vi.waitFor(() => expect(seen.at(-1)?.connections).toEqual([found]));

    connect("a", { text: "Attention is slow.", page: 1 }, "undergrad", (state) => seen.push(state));
    expect(seen.at(-1)?.connections).toEqual([found]);
    expect(nearby).toHaveBeenCalledTimes(1);
    expect(judged).toHaveBeenCalledTimes(1);
  });

  it("keeps the passages when the AI fails, and can be tried again", async () => {
    vi.spyOn(client, "nearby").mockResolvedValue({ searched: 1, passages: [passage] });
    vi.spyOn(client, "connect").mockRejectedValueOnce(new Error("overloaded")).mockResolvedValue([found]);
    const seen: Connected[] = [];
    const listen = () => connect("a", { text: "Another passage.", page: 1 }, "undergrad", (state) => seen.push(state));
    listen();
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ error: "overloaded", nearby: { searched: 1 } }));
    listen();
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ error: null, connections: [found] }));
  });
});
