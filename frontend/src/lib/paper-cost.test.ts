import { describe, expect, it } from "vitest";

import { costRows, modelName } from "./paper-cost";

describe("paper cost", () => {
  it("names ChatGPT models the way people do", () => {
    expect(["gpt-6.3-astra", "gpt-6-luna", "gpt-oss:20b"].map(modelName)).toEqual(["GPT-6.3 Astra", "GPT-6 Luna", "gpt-oss:20b"]);
  });

  it("names Claude models the way people do, and leaves others alone", () => {
    expect(["claude-sonnet-5-6", "claude-opus-5", "llama3.3:70b"].map(modelName)).toEqual(["Sonnet 5.6", "Opus 5", "llama3.3:70b"]);
  });

  it("says so when a model's price is not known", () => {
    const rows = costRows({
      credits: 2,
      usd_per_credit: 0.01,
      calls: 3,
      unpriced_calls: 1,
      tasks: [
        { task: "question", model: "claude-sonnet-5-6", calls: 2, credits: 2 },
        { task: "new_task", model: "llama", calls: 1, credits: null },
        { task: "guide", model: "gpt-6.2-sol", calls: 1, credits: 0, on_plan: true },
      ],
      library: { papers: 1, credits: 2 },
    });
    expect(rows.map((row) => [row.label, row.detail, row.cost])).toEqual([
      ["Questions", "Sonnet 5.6, 2 calls", "2"],
      ["new_task", "llama, 1 call", "not known"],
      ["Guide", "GPT-6.2 Sol, 1 call", "on your plan"],
    ]);
  });
});
