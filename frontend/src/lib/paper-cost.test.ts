import { describe, expect, it } from "vitest";

import { modelName } from "./paper-cost";

describe("model names", () => {
  it("names ChatGPT models the way people do", () => {
    expect(["gpt-6.3-astra", "gpt-6-luna", "gpt-oss:20b"].map(modelName)).toEqual(["GPT-6.3 Astra", "GPT-6 Luna", "gpt-oss:20b"]);
  });

  it("names Claude models the way people do, and leaves others alone", () => {
    expect(["claude-sonnet-5-6", "claude-opus-5", "llama3.3:70b"].map(modelName)).toEqual(["Sonnet 5.6", "Opus 5", "llama3.3:70b"]);
  });
});
