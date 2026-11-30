import type { ThinkingLevel } from "../config.ts";
import { MAX_OUTPUT_TOKENS, ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";

/**
 * The chat's model on OpenRouter's free models (ADR 0008): `chat/completions` in the OpenAI
 * format, with `models` falling back one to the next. Only this file knows OpenRouter's API.
 * The answer is checked before it's used, and errors name what went wrong, never the key, the
 * request or OpenRouter's message, which may quote the member's text.
 */
export const OPENROUTER_API = "https://openrouter.ai/api/v1";
/** Falling back across free models can take longer than one model's answer. */
export const OPENROUTER_TIMEOUT_MS = 30_000;
/** How the chapter shows on OpenRouter, for its app rankings. */
export const OPENROUTER_APP = { referer: "https://www.gdgocipb.com", title: "Gogo · GDGoC IPB" };

export interface OpenRouterOptions {
  apiKey: string;
  /** Free models only, in the order to try them; config refuses anything else. */
  models: readonly string[];
  /** Sent as `reasoning.effort`, with the reasoning left out of the answer; with `auto`, or a model without effort levels, it picks its own. */
  thinkingLevel?: ThinkingLevel;
  /** Replaced in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => number;
}

/** OpenRouter's finish reasons, as the chat reads Gemini's. */
const FINISH: Record<string, string> = { stop: "STOP", length: "MAX_TOKENS", content_filter: "SAFETY", tool_calls: "TOOL_CALLS", error: "ERROR" };

export function createOpenRouter({ apiKey, models, thinkingLevel, fetch = globalThis.fetch, timeoutMs = OPENROUTER_TIMEOUT_MS, now = Date.now }: OpenRouterOptions): ChatModel {
  return {
    async answer({ system, turns }) {
      const signal = AbortSignal.timeout(timeoutMs);
      const lost = (cause: unknown) =>
        signal.aborted
          ? new ModelError("timeout", `did not answer within ${timeoutMs} ms`, { provider: "openrouter", cause })
          : new ModelError("network", "could not be reached", { provider: "openrouter", cause });
      const body = {
        models,
        messages: [
          { role: "system", content: system },
          ...turns.map((turn) => ({ role: turn.role === "model" ? "assistant" : "user", content: turn.text })),
        ],
        max_tokens: MAX_OUTPUT_TOKENS,
        ...(thinkingLevel && thinkingLevel !== "auto" ? { reasoning: { effort: thinkingLevel, exclude: true } } : {}),
      };

      let response: Response;
      try {
        response = await fetch(`${OPENROUTER_API}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": OPENROUTER_APP.referer,
            "X-Title": OPENROUTER_APP.title,
          },
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        throw lost(error);
      }

      let json: unknown;
      try {
        json = await response.json();
      } catch (error) {
        if (signal.aborted) throw lost(error);
        if (!response.ok) throw failure(response.status, undefined, response.headers, now());
        throw new ModelError("invalid", "answered with something other than JSON", { provider: "openrouter", status: response.status });
      }
      if (!response.ok) throw failure(response.status, json, response.headers, now());
      return read(json, response.headers, now());
    },
  };
}

/** Free models allow 20 requests a minute; a limit above it is the day's, 50 or 1,000 (ADR 0008). */
const PER_MINUTE = 20;

/**
 * OpenRouter's error, `{ error: { code, message, metadata } }`, as a kind. Its 429 says
 * "Rate limit exceeded" for both limits, so the day's is told by `X-RateLimit-Limit` above
 * the minute's 20, a reset more than ten minutes away, or a message that says so; a limit
 * whose `limit_source` is the provider's never is. The delay comes from `Retry-After`, or
 * from `X-RateLimit-Reset`, a time in ms.
 */
function failure(status: number, json: unknown, headers: Headers, now: number): ModelError {
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const message = typeof error.message === "string" ? error.message : "";
  const metadata = isRecord(error.metadata) ? error.metadata : {};
  const extra = { provider: "openrouter", status };
  const answered = `answered ${status}`;

  if (status === 429) {
    const seconds = Number(headers.get("retry-after"));
    const raw = Number(headers.get("x-ratelimit-reset"));
    const reset = raw > 0 && raw < 1e12 ? raw * 1000 : raw;
    const retryAfterMs = seconds > 0 ? seconds * 1000 : reset > now ? reset - now : undefined;
    // A provider's own limit, such as a shared free pool, passes soon and says nothing of the account's day.
    const upstream = typeof metadata.limit_source === "string" && metadata.limit_source.startsWith("upstream");
    const daily = !upstream && (Number(headers.get("x-ratelimit-limit")) > PER_MINUTE || (retryAfterMs ?? 0) > 10 * 60_000 || /per[- ]?day|daily/i.test(message));
    return new ModelError("quota", answered, { ...extra, retryAfterMs, daily });
  }
  // Credits run out below zero: free models stop too, until someone adds credits.
  if (status === 402) return new ModelError("quota", answered, { ...extra, daily: true });
  if (status === 403 && (Array.isArray(metadata.reasons) || /moderat|flagged|guardrail/i.test(message))) return new ModelError("blocked", answered, extra);
  if (status === 401 || status === 403) return new ModelError("unauthorized", answered, extra);
  if (status === 408) return new ModelError("timeout", answered, extra);
  if (status >= 500) return new ModelError("unavailable", answered, extra);
  return new ModelError("request", answered, extra);
}

/** The first choice's text, its finish reason, the model that answered and the tokens; an error inside a 200 too. */
function read(json: unknown, headers: Headers, now: number): ModelAnswer {
  const extra = { provider: "openrouter", status: 200 };
  if (!isRecord(json)) throw new ModelError("invalid", "answered with something other than an object", extra);
  const errorCode = (value: unknown) => (isRecord(value) && typeof value.code === "number" ? value.code : undefined);
  const failed = errorCode(json.error);
  if (failed !== undefined) throw failure(failed, json, headers, now);

  const choice = Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : undefined;
  if (!choice) throw new ModelError("invalid", "answered without a choice", extra);
  const choiceFailed = errorCode(choice.error);
  if (choiceFailed !== undefined) throw failure(choiceFailed, { error: choice.error }, headers, now);

  const finish = typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
  const finishReason = finish === undefined ? undefined : (FINISH[finish] ?? finish.toUpperCase());
  const content = isRecord(choice.message) && typeof choice.message.content === "string" ? choice.message.content.trim() : "";
  if (!content) {
    if (finish === "content_filter") throw new ModelError("blocked", "blocked the answer", extra);
    throw new ModelError("invalid", `answered without text${finishReason ? `: ${finishReason}` : ""}`, extra);
  }

  const usage = isRecord(json.usage) ? json.usage : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  const details = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
  const completion = count(usage.completion_tokens);
  const thoughts = count(details.reasoning_tokens);
  return {
    text: content,
    finishReason,
    promptTokens: count(usage.prompt_tokens),
    answerTokens: completion !== undefined && thoughts !== undefined ? completion - thoughts : completion,
    thoughtTokens: thoughts,
    model: typeof json.model === "string" ? json.model : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * How many free-model requests the key has left in the current UTC day, from `GET /key`,
 * which spends none; undefined when OpenRouter doesn't say. For the eval, which shares the
 * day's 50 with the bot.
 */
export async function freeRequestsLeft(apiKey: string, fetch: (url: string, init: RequestInit) => Promise<Response> = globalThis.fetch): Promise<number | undefined> {
  try {
    const response = await fetch(`${OPENROUTER_API}/key`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
    const json: unknown = await response.json();
    const data = isRecord(json) && isRecord(json.data) ? json.data : {};
    const daily = isRecord(data.free_model_daily_requests) ? data.free_model_daily_requests : {};
    return response.ok && typeof daily.remaining === "number" ? daily.remaining : undefined;
  } catch {
    return undefined;
  }
}
