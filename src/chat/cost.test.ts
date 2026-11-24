import { describe, expect, it } from "vitest";
import { costMicroUsd } from "./cost.ts";

describe("costMicroUsd (#129)", () => {
  it("prices fresh, cached and written prompt tokens and output, thinking included, in millionths of a dollar", () => {
    // 1,000 fresh at 0.1, 8,000 read at 0.01, 1,000 written at 0.125, 200 out and 100 thinking at 0.5.
    expect(costMicroUsd({ promptTokens: 10_000, cacheReadTokens: 8_000, cacheWriteTokens: 1_000, answerTokens: 200, thoughtTokens: 100 })).toBe(100 + 80 + 125 + 150);
    expect(costMicroUsd({ promptTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined, answerTokens: undefined, thoughtTokens: undefined })).toBe(0);
  });
});
