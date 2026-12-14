import { EXOSAI_MODEL, type ThinkingLevel } from "../config.ts";
import { parseRetryAfter } from "../site/api.ts";
import { MAX_OUTPUT_TOKENS, ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";
import { TOOL_SPECS } from "./tools.ts";
import { MAX_ROUNDS, TURN_BUDGET_MS, argumentsOf, newTurn, runRound } from "./turn.ts";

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

interface CompletionOptions {
  apiKey: string;
  /** Replaced in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => number;
}

export interface OpenRouterOptions extends CompletionOptions {
  /** Free models only, in the order to try them; config refuses anything else. */
  models: readonly string[];
  /** Sent as `reasoning.effort`, with the reasoning left out of the answer; with `auto`, or a model without effort levels, it picks its own. */
  thinkingLevel?: ThinkingLevel;
}

type Provider = "openrouter" | "exosai";

/** OpenRouter's finish reasons, as the chat reads Gemini's. */
const FINISH: Record<string, string> = { stop: "STOP", length: "MAX_TOKENS", content_filter: "SAFETY", tool_calls: "TOOL_CALLS", error: "ERROR" };

export function createOpenRouter(options: OpenRouterOptions): ChatModel {
  const { models, thinkingLevel } = options;
  return completions(options, {
    models,
    ...(thinkingLevel && thinkingLevel !== "auto" ? { reasoning: { effort: thinkingLevel, exclude: true } } : {}),
  });
}

const EXOSAI_TOOLS = TOOL_SPECS.map(({ name, description, input_schema }) => ({ type: "function", function: { name, description, parameters: input_schema } }));
const EXOSAI_RPM = 50;

/** ExosAI takes one free model, never a fallback list or reasoning controls (ADR 0030). */
export function createExosAI(options: CompletionOptions): ChatModel {
  return completions(options, { model: EXOSAI_MODEL });
}

function completions(
  { apiKey, fetch = globalThis.fetch, timeoutMs = OPENROUTER_TIMEOUT_MS, now = Date.now }: CompletionOptions,
  selection: { model: typeof EXOSAI_MODEL } | { models: readonly string[]; reasoning?: { effort: ThinkingLevel; exclude: true } },
): ChatModel {
  const provider = "model" in selection ? "exosai" : "openrouter";
  const url = provider === "exosai" ? "https://api.exosai.tech/v1/chat/completions" : `${OPENROUTER_API}/chat/completions`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    ...(provider === "openrouter" ? { "HTTP-Referer": OPENROUTER_APP.referer, "X-Title": OPENROUTER_APP.title } : {}),
  };
  // One client for the account, shared across all channels, triage, digests and tool rounds.
  const recent: number[] = [];
  return {
    searchesWeb: () => false,
    async answer(request, options) {
      const { system, turns, brief, digest } = request;
      const tools = provider === "exosai" && !brief ? newTurn(request) : undefined;
      const messages: unknown[] = [{ role: "system", content: system }];
      for (const turn of turns) {
        if (turn.role === "model") messages.push({ role: "assistant", content: turn.text });
        else if (provider === "exosai" && turn.images?.length) {
          const images = turn.images.map(({ mediaType, data }) => ({ type: "image_url", image_url: { url: `data:${mediaType};base64,${data}` } }));
          messages.push({ role: "user", content: [...images, { type: "text", text: turn.text }] });
        } else messages.push({ role: "user", content: turn.text });
      }
      const body = { ...selection, messages, max_tokens: MAX_OUTPUT_TOKENS, ...(tools ? { tools: EXOSAI_TOOLS } : {}) };
      const budget = tools ? AbortSignal.timeout(TURN_BUDGET_MS) : undefined;
      const turn = budget && options?.signal ? AbortSignal.any([budget, options.signal]) : budget ?? options?.signal;
      let total: ModelAnswer | undefined;
      for (let round = 1; ; round++) {
        if (turn?.aborted) throw new ModelError("timeout", "ran out of time for its turn", { provider });
        if (provider === "exosai") {
          const at = now();
          while (recent.length && recent[0]! <= at - 60_000) recent.shift();
          if (recent.length >= EXOSAI_RPM) throw new ModelError("quota", "reached the minute limit", { provider, retryAfterMs: recent[0]! + 60_000 - at });
          if (round > 1) options?.spendRound?.();
          recent.push(at);
        }
        const { answer, message } = await complete(body, turn, tools !== undefined, !!tools?.delivered);
        if (!tools) return answer;
        if (total) {
          for (const field of ["promptTokens", "answerTokens", "thoughtTokens"] as const) {
            const previous = total[field];
            const current = answer[field];
            answer[field] = previous === undefined || current === undefined ? undefined : previous + current;
          }
          if (!answer.text && !tools.sent) answer.text = total.text;
          answer.requests = round;
        }
        total = answer;
        const calls = message.tool_calls;
        if (Array.isArray(calls) && calls.length) {
          const parsed = calls.map((call: unknown) => {
            if (!isRecord(call) || typeof call.id !== "string" || call.type !== "function" || !isRecord(call.function) || typeof call.function.name !== "string") {
              throw new ModelError("invalid", "answered with a malformed tool call", { provider });
            }
            return { id: call.id, name: call.function.name, input: argumentsOf(call.function.arguments) };
          });
          const { results, ended } = await runRound(parsed, tools, options, turn);
          if (tools.late && !tools.delivered) throw new ModelError("timeout", "ran out of time waiting to send", { provider });
          if (!ended && round >= MAX_ROUNDS && !tools.delivered && !answer.text && tools.note === undefined) {
            throw new ModelError("timeout", "ran out of tool rounds", { provider });
          }
          if (!ended && !digest && round < MAX_ROUNDS) {
            // DeepSeek requires all reasoning back on continuations (ADR 0031). Never return it in ModelAnswer.
            messages.push({ role: "assistant", content: message.content ?? null, reasoning_content: message.reasoning_content, tool_calls: calls });
            for (const { id, content } of results) messages.push({ role: "tool", tool_call_id: id, content });
            continue;
          }
        }
        if (tools.finished) answer.finished = true;
        if (tools.note !== undefined) answer.note = tools.note;
        return answer;
      }
    },
  };

  async function complete(body: unknown, turn: AbortSignal | undefined, tools: boolean, delivered: boolean) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = turn ? AbortSignal.any([turn, timeout]) : timeout;
    const lost = (cause: unknown) => {
      // A fetch error can quote an invalid Authorization header.
      const extra = { provider, cause: provider === "openrouter" ? cause : undefined };
      return signal.aborted ? new ModelError("timeout", `did not answer within ${timeoutMs} ms`, extra) : new ModelError("network", "could not be reached", extra);
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        ...(provider === "exosai" ? { redirect: "error" } : {}),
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
      if (!response.ok) throw failure(provider, response.status, undefined, response.headers, now());
      throw new ModelError("invalid", "answered with something other than JSON", { provider, status: response.status });
    }
    if (!response.ok) throw failure(provider, response.status, json, response.headers, now());
    return read(provider, json, response.headers, now(), tools, delivered);
  }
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
function failure(provider: Provider, status: number, json: unknown, headers: Headers, now: number): ModelError {
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const message = typeof error.message === "string" ? error.message : "";
  const metadata = isRecord(error.metadata) ? error.metadata : {};
  const extra = { provider, status };
  const answered = `answered ${status}`;

  // ExosAI can reject one prompt with 429. It isn't a reason to rest the entire chat.
  if (provider === "exosai" && error.code === "content_policy_violation") return new ModelError("blocked", answered, extra);
  if (status === 429 && provider === "exosai") {
    const retryAfterMs = parseRetryAfter(headers.get("retry-after"), now);
    return new ModelError("quota", answered, { ...extra, retryAfterMs, daily: error.code === "model_daily_quota_exceeded" });
  }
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
  if (provider === "openrouter" && status === 403 && (Array.isArray(metadata.reasons) || /moderat|flagged|guardrail/i.test(message))) return new ModelError("blocked", answered, extra);
  if (status === 401 || status === 403) return new ModelError("unauthorized", answered, extra);
  if (status === 408) return new ModelError("timeout", answered, extra);
  if (status >= 500) return new ModelError("unavailable", answered, extra);
  return new ModelError("request", answered, extra);
}

/** The first choice's text, its finish reason, the model that answered and the tokens; an error inside a 200 too. */
function read(provider: Provider, json: unknown, headers: Headers, now: number, tools: boolean, delivered: boolean): { answer: ModelAnswer; message: Record<string, unknown> } {
  const extra = { provider, status: 200 };
  if (!isRecord(json)) throw new ModelError("invalid", "answered with something other than an object", extra);
  const errorCode = (value: unknown) => (isRecord(value) && typeof value.code === "number" ? value.code : undefined);
  const failed = errorCode(json.error);
  if (failed !== undefined) throw failure(provider, failed, json, headers, now);

  const choice = Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : undefined;
  if (!choice) throw new ModelError("invalid", "answered without a choice", extra);
  const choiceFailed = errorCode(choice.error);
  if (choiceFailed !== undefined) throw failure(provider, choiceFailed, { error: choice.error }, headers, now);

  const finish = typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
  const finishReason = finish && Object.hasOwn(FINISH, finish) ? FINISH[finish] : provider === "openrouter" ? finish?.toUpperCase() : undefined;
  const message = isRecord(choice.message) ? choice.message : {};
  let content = typeof message.content === "string" ? message.content.trim() : "";
  if (provider === "exosai") {
    // Only final text, even when the model puts thoughts inline or runs out of tokens mid-thought.
    content = content.replace(/^<think>[\s\S]*?<\/think>/i, "").trimStart();
    if (/<\/?think\b/i.test(content)) throw new ModelError("invalid", "answered with unfinished reasoning", extra);
  }
  if (finish === "content_filter" && (!content || tools)) throw new ModelError("blocked", "blocked the answer", extra);
  if (!content && !(delivered && finish === "stop") && !(tools && Array.isArray(message.tool_calls) && message.tool_calls.length)) {
    throw new ModelError("invalid", `answered without text${finishReason ? `: ${finishReason}` : ""}`, extra);
  }

  const usage = isRecord(json.usage) ? json.usage : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  const details = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
  const completion = count(usage.completion_tokens);
  const thoughts = count(details.reasoning_tokens);
  const answer = {
    text: content,
    finishReason,
    promptTokens: count(usage.prompt_tokens),
    answerTokens: completion !== undefined && thoughts !== undefined ? completion - thoughts : completion,
    thoughtTokens: thoughts,
    model: provider === "exosai" ? EXOSAI_MODEL : typeof json.model === "string" ? json.model : undefined,
  };
  return { answer, message };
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
