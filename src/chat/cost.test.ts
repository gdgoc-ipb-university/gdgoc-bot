import { describe, expect, it } from "vitest";
import { WEB_SEARCH_MICRO_USD, costMicroUsd } from "./cost.ts";

describe("costMicroUsd (#129)", () => {
  it("prices fresh, cached and written prompt tokens and output, thinking included, in millionths of a dollar", () => {
    // 1,000 fresh at 0.1, 8,000 read at 0.01, 1,000 written at 0.125, 200 out and 100 thinking at 0.5.
    expect(costMicroUsd({ promptTokens: 10_000, cacheReadTokens: 8_000, cacheWriteTokens: 1_000, answerTokens: 200, thoughtTokens: 100, model: "claude-haiku-5-5" })).toBe(100 + 80 + 125 + 150);
    expect(costMicroUsd({ promptTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined, answerTokens: undefined, thoughtTokens: undefined, model: undefined })).toBe(0);
  });

  it("prices each answer at the model that gave it, a fallback's included, and an unknown one as Sonnet 5.5 (#154)", () => {
    const tokens = { promptTokens: 10_000, cacheReadTokens: 8_000, cacheWriteTokens: 1_000, answerTokens: 200, thoughtTokens: 100 };
    // 1,000 fresh at 2, 8,000 read at 0.1, 1,000 written at 2.5, 300 out at 10.
    expect(costMicroUsd({ ...tokens, model: "claude-sonnet-5-5" })).toBe(2_000 + 800 + 2_500 + 3_000);
    // Sonnet 5, where a declined request falls back, reads its cache at 0.2.
    expect(costMicroUsd({ ...tokens, model: "claude-sonnet-5" })).toBe(2_000 + 1_600 + 2_500 + 3_000);
    expect(costMicroUsd({ ...tokens, model: "claude-sonnet-9" })).toBe(costMicroUsd({ ...tokens, model: "claude-sonnet-5-5" }));
  });

  it("adds a cent for each web search, and nothing for a page read beyond its tokens (#157)", () => {
    const none = { promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, answerTokens: 0, thoughtTokens: 0, model: "claude-sonnet-5-5" };
    expect(costMicroUsd({ ...none, web: { searches: ["a", "b"], reads: ["https://example.org/"], found: [], errors: [] } })).toBe(2 * WEB_SEARCH_MICRO_USD);
    expect(WEB_SEARCH_MICRO_USD).toBe(10_000);
  });
});
