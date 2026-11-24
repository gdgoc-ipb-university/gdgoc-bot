import type { ModelAnswer } from "./gemini.ts";

/**
 * Claude Haiku 5.5's price per million tokens for prompts up to 100,000 tokens, from
 * https://platform.claude.com/docs/en/about-claude/pricing on 22 November 2026. Thinking is
 * billed as output; a 5-minute cache write costs 1.25 times the input price, a cache read 0.1 times.
 */
export const HAIKU_USD_PER_MTOK = { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 };

/** What an answer cost at Haiku's price, in millionths of a US dollar, for the daily counts (#129). */
export function costMicroUsd(answer: Pick<ModelAnswer, "promptTokens" | "cacheReadTokens" | "cacheWriteTokens" | "answerTokens" | "thoughtTokens">): number {
  const read = answer.cacheReadTokens ?? 0;
  const written = answer.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, (answer.promptTokens ?? 0) - read - written);
  const output = (answer.answerTokens ?? 0) + (answer.thoughtTokens ?? 0);
  // Tokens times dollars per million tokens is millionths of a dollar.
  return fresh * HAIKU_USD_PER_MTOK.input + written * HAIKU_USD_PER_MTOK.cacheWrite + read * HAIKU_USD_PER_MTOK.cacheRead + output * HAIKU_USD_PER_MTOK.output;
}
