import { DEFAULT_ANTHROPIC_MODEL } from "../config.ts";
import type { ModelAnswer } from "./gemini.ts";

export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/**
 * US dollars per million tokens for the chat's Claude models and those a refusal falls back to
 * (#154), from https://platform.claude.com/docs/en/about-claude/pricing; Haiku's for prompts up
 * to 100,000 tokens. Thinking is billed as output; a 5-minute cache write costs 1.25 times the
 * input price. Another model is priced as the default one, so add its line when it changes.
 */
export const USD_PER_MTOK: Readonly<Record<string, Price>> = {
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-opus-4-8": { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
};

/** The price of the model that answered, or the default model's. */
export function priceOf(model: string | undefined): Price {
  return USD_PER_MTOK[model ?? ""] ?? (USD_PER_MTOK[DEFAULT_ANTHROPIC_MODEL] as Price);
}

/** A web search, at $10 per 1,000 on top of the tokens (#157); reading a page costs only its tokens. */
export const WEB_SEARCH_MICRO_USD = 10_000;

/** What an answer cost at the price of the model that gave it, its web searches included, in millionths of a US dollar, for the daily counts (#129). */
export function costMicroUsd(answer: Pick<ModelAnswer, "promptTokens" | "cacheReadTokens" | "cacheWriteTokens" | "answerTokens" | "thoughtTokens" | "model" | "web">): number {
  const price = priceOf(answer.model);
  const read = answer.cacheReadTokens ?? 0;
  const written = answer.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, (answer.promptTokens ?? 0) - read - written);
  const output = (answer.answerTokens ?? 0) + (answer.thoughtTokens ?? 0);
  // Tokens times dollars per million tokens is millionths of a dollar.
  const searches = (answer.web?.searches.length ?? 0) * WEB_SEARCH_MICRO_USD;
  return fresh * price.input + written * price.cacheWrite + read * price.cacheRead + output * price.output + searches;
}
