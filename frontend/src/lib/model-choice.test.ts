import { expect, test } from "vitest";

import type { Hosted } from "./api";
import { answeredBy, dearer, hardHint, keysReady, modelLabel, ownModelNotice, parseContext, startKeys, strongFor, toKeyChange, whereTextGoes, withoutKey } from "./model-choice";

test("no notice unless the reader's own model answers", () => {
  expect(ownModelNotice({ provider: "anthropic", model: "claude-opus-5-5", pages_read: null, pages_total: null })).toBeNull();
});

test("the notice says when a paper is too long to read at once", () => {
  const own = { provider: "custom", model: "qwen3:4b" };
  expect(ownModelNotice({ ...own, pages_read: null, pages_total: null })).toContain("qwen3:4b. Check them");
  expect(ownModelNotice({ ...own, pages_read: 6, pages_total: 15 })).toContain("about 6 pages of this paper’s 15");
});

test("only a model on this computer is said to keep papers on it", () => {
  expect(whereTextGoes("computer")).toContain("the AI sends no paper text");
  expect(whereTextGoes("network")).toContain("are sent to that computer");
  expect(whereTextGoes("internet")).toContain("sent to that service");
});

const hosted: Hosted = {
  provider: "openai",
  label: "ChatGPT",
  key_from: null,
  keys: [],
  use_others: null,
  models: [
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", note: "the strongest", input_price: 8, output_price: 40 },
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", note: "balanced", input_price: 2, output_price: 10 },
    { id: "gpt-6-luna", name: "GPT-6 Luna", note: "the cheapest", input_price: 0.1, output_price: 0.5 },
  ],
  chosen: { reader_model: "gpt-6.2-sol", strong_model: "gpt-6.3-astra", effort: "recommended" },
  recommended: { reader_model: "gpt-6.2-sol", strong_model: "gpt-6.3-astra", effort: "recommended" },
  small_model: "gpt-6-luna",
};

test("a chat says which model answers and at what effort", () => {
  const status = { provider: "openai", model: "gpt-6.2-sol", pages_read: null, pages_total: null };
  expect(answeredBy({ ...status, effort: "xhigh" })).toBe("GPT-6.2 Sol, extra high effort");
  expect(answeredBy({ ...status, provider: "demo", model: null })).toBeNull();
});

test("Think harder names its effort when that is more than usual", () => {
  const status = { provider: "openai", model: "gpt-6.2-sol", strong_model: "gpt-6.3-astra", pages_read: null, pages_total: null };
  expect(hardHint({ ...status, effort: "medium", hard_effort: "high" })).toContain("GPT-6.3 Astra answer this one question with high effort.");
  expect(hardHint({ ...status, effort: "max", hard_effort: "max" })).toContain("answer this one question. ");
  expect(hardHint(null)).toContain("the strongest model");
});

test("Think harder on the reading model doesn't claim to cost several times as much", () => {
  const status = { provider: "anthropic", model: "claude-sonnet-5-6", strong_model: "claude-sonnet-5-6", pages_read: null, pages_total: null };
  const hint = hardHint({ ...status, effort: "medium", hard_effort: "high" });
  expect(hint).toContain("with high effort");
  expect(hint).not.toContain("several times");
});

test("the model for harder work says what is left for it", () => {
  const saving = (id: string, on: boolean) => ({ id, on, number: 1, title: "", change: "", try_it: "", watch_for: "" });
  expect(strongFor([])).toContain("Think harder; reading maps");
  expect(strongFor([saving("think-harder", true), saving("map-picks", true)])).toBe(
    "For planning and rating literature reviews; chats about your library, reviews and maps.",
  );
});

test("models are listed with their price, and a dearer choice says so", () => {
  expect(modelLabel(hosted.models[1], "gpt-6.2-sol")).toBe("GPT-6.2 Sol, recommended (balanced, $2 in, $10 out)");
  expect(modelLabel(hosted.models[2], "gpt-6.2-sol")).toContain("$0.10 in, $0.50 out");
  expect(modelLabel({ ...hosted.models[2], input_price: null }, "")).toBe("GPT-6 Luna (the cheapest)");
  expect(modelLabel({ ...hosted.models[2], note: "", input_price: null }, "")).toBe("GPT-6 Luna");
  expect(dearer(hosted, { ...hosted.chosen, reader_model: "gpt-6.3-astra" })).toContain("about 4 times");
  expect(dearer(hosted, hosted.chosen)).toBeNull();
});

test("an empty context size means automatic", () => {
  expect(parseContext("")).toBeNull();
  expect(parseContext("16384")).toBe(16384);
});

const key = (id: string, name: string, more = {}) => ({ id, name, env: false, pays: false, problem: null, ...more });
const two: Hosted = { ...hosted, keys: [key("a", "Ryan", { pays: true }), key("b", "Atharv")] };

test("the line above the chat says whose key pays", () => {
  expect(answeredBy({ provider: "openai", model: "gpt-6.2-sol", paid_by: "Atharv", pages_read: null, pages_total: null })).toContain(", paid by Atharv");
});

test("the first key starts as the one being added, and pays", () => {
  const edits = startKeys(hosted);
  expect(keysReady(hosted, edits)).toBe(false);
  const typed = { ...edits, adding: { name: "", key: " sk-1 " } };
  expect(keysReady(hosted, typed)).toBe(true);
  expect(toKeyChange(hosted, typed)).toEqual({ api_key: "sk-1", key_name: undefined, paying: "new", remove_keys: [], rename_keys: {} });
});

test("a second key leaves the first one paying, and takes over by itself unless unticked", () => {
  const adding = { ...startKeys(two), adding: { name: "Lab", key: "sk-3" } };
  expect(toKeyChange(two, adding)).toMatchObject({ api_key: "sk-3", key_name: "Lab", paying: "a", use_others: true });
  expect(startKeys({ ...two, use_others: false }).useOthers).toBe(false);
  expect(keysReady(two, { ...adding, adding: { name: "Lab", key: "" } })).toBe(false);
});

test("removing the key that pays hands over to the next, and only changed names are sent", () => {
  const edits = withoutKey(two, startKeys(two), "a");
  expect(edits.paying).toBe("b");
  expect(toKeyChange(two, { ...edits, names: { a: "x", b: " A. " } })).toEqual({ paying: "b", remove_keys: ["a"], rename_keys: { b: "A." } });
  const none = withoutKey(two, edits, "b");
  expect(none.adding).not.toBeNull();
  expect(none.paying).toBe("new");
});
