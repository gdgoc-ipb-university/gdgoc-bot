import type { ThinkingLevel } from "../config.ts";
import type { MemoryEdit } from "./facts.ts";
import type { FallbackReason } from "./hermes.ts";
import type { ModelRequest } from "./prompt.ts";
import type { TurnActions } from "./tools.ts";

/**
 * The chat's model: Gemini's `generateContent` on the REST API, with an AI Studio key
 * (ADR 0005). Only this file knows Google's API. The answer is checked before it's used,
 * and errors name what went wrong, never the key, the request or Google's message.
 */
export interface ChatModel {
  /**
   * `signal` cancels a request whose answer is no longer wanted, where the provider allows (#92).
   * `remember` applies a change to the community memory the model asked for with its tool,
   * and returns what the model reads back (#118). `actions` sends the model's own messages and
   * reactions, where the provider has tools (#155); without them, its text is the answer.
   */
  answer(request: ModelRequest, options?: AnswerOptions): Promise<ModelAnswer>;
  /** False once the provider refused web search for good, as ChatGPT may (#211): members are then told Gogo can't search. */
  searchesWeb?(): boolean;
}

export interface AnswerOptions {
  signal?: AbortSignal;
  /** Reserve a continuation before sending it. Throws if the chat's request budget is spent. */
  spendRound?: () => void;
  remember?: (edit: MemoryEdit) => string;
  actions?: TurnActions;
  /**
   * Told of the links a web search or a page read brought back (#157) as soon as they arrive,
   * before the round's tool calls run, so a message citing them in the same round keeps them.
   */
  cite?: (links: readonly string[]) => void;
  /** Who and where the turn answers, for the capability Hermes's tool calls are checked against (#234); unset for a digest. */
  scope?: { asker: string; channel: string };
}

/** What a turn did on the web (#157). Never logged: only its counts are. */
export interface WebUse {
  /** The search queries the model wrote, in order. */
  searches: string[];
  /** The addresses of the pages it asked to read. */
  reads: string[];
  /** The links the searches and reads brought back. */
  found: string[];
  /** The error codes that came back instead, such as `max_uses_exceeded`. */
  errors: string[];
}

export interface ModelAnswer {
  text: string;
  /** Such as `STOP`, or `MAX_TOKENS` when it was cut. */
  finishReason: string | undefined;
  promptTokens: number | undefined;
  answerTokens: number | undefined;
  /** Spent thinking, before the answer; they count against `MAX_OUTPUT_TOKENS` too. */
  thoughtTokens: number | undefined;
  /** The asker's whole new note, when the model wrote one with its note tool (#100); "" forgets it all. */
  note?: string;
  /** Requests this answer took, when more than one: the note tool's round adds one. */
  requests?: number;
  /** Of `promptTokens`, those read from the provider's prompt cache, and those written to it, where it says. */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** The model that answered, when the provider says: with fallbacks, not always the first. */
  model?: string;
  /** The model ended its turn with `finish_turn` (#155): whatever text is left is not for anyone. */
  finished?: boolean;
  /** What it searched and read on the web, when it did (#157). */
  web?: WebUse;
  /** With Hermes, why ExosAI answered instead (#236); unset when Hermes did. */
  fallback?: FallbackReason;
}

export const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
/** A short answer takes a few seconds; past this, members are told to try again. */
export const GEMINI_TIMEOUT_MS = 20_000;
/**
 * Thoughts count against this as well as the answer, so it leaves room to think at the low
 * level and above (ADR 0006); answers are asked to stay under 600 characters, and cut shorter anyway.
 */
export const MAX_OUTPUT_TOKENS = 4_096;

/**
 * - `quota`: 429, a rate limit or a quota of the free tier is spent. `retryAfterMs` is the
 *   delay Google gave, and `daily` says the day's quota is gone.
 * - `unauthorized`: the key is wrong, or isn't allowed this model.
 * - `blocked`: Google's safety filters stopped the question or the answer.
 * - `unavailable`: Google's servers failed or are overloaded.
 * - `request`: another refusal, such as a model that doesn't exist.
 * - `timeout`, `network`: no answer in time, or none at all.
 * - `invalid`: the answer isn't what the API describes, or has no text.
 */
export type ModelErrorKind = "quota" | "unauthorized" | "blocked" | "unavailable" | "request" | "timeout" | "network" | "invalid";

export class ModelError extends Error {
  readonly provider: string;
  readonly kind: ModelErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  readonly daily: boolean;

  constructor(
    kind: ModelErrorKind,
    detail: string,
    extra: { provider?: string; status?: number; retryAfterMs?: number; daily?: boolean; cause?: unknown } = {},
  ) {
    super(`${extra.provider ?? "gemini"} ${detail}`, { cause: extra.cause });
    this.name = "ModelError";
    this.provider = extra.provider ?? "gemini";
    this.kind = kind;
    this.status = extra.status;
    this.retryAfterMs = extra.retryAfterMs;
    this.daily = extra.daily ?? false;
  }
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  /**
   * `generationConfig.thinkingConfig.thinkingLevel`, which Gemini 3 and later take and 2.5
   * refuses. Unset or `auto`, the model thinks at its own default level.
   */
  thinkingLevel?: ThinkingLevel;
  /** Replaced in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

const BLOCKED = new Set(["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "LANGUAGE"]);

export function createGemini({ apiKey, model, thinkingLevel, fetch = globalThis.fetch, timeoutMs = GEMINI_TIMEOUT_MS }: GeminiOptions): ChatModel {
  const url = `${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`;

  return {
    async answer({ system, turns }) {
      const signal = AbortSignal.timeout(timeoutMs);
      const lost = (cause: unknown) =>
        signal.aborted
          ? new ModelError("timeout", `did not answer within ${timeoutMs} ms`, { cause })
          : new ModelError("network", "could not be reached", { cause });
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
        generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS, ...(thinkingLevel && thinkingLevel !== "auto" ? { thinkingConfig: { thinkingLevel } } : {}) },
      };

      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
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
        if (!response.ok) throw failure(response.status, undefined);
        throw new ModelError("invalid", "answered with something other than JSON", { status: response.status });
      }
      if (!response.ok) throw failure(response.status, json);
      return read(json, response.status);
    },
  };
}

/** Google's error body: `{ error: { code, status, details: [{ "@type", … }] } }`. */
interface GoogleError {
  status?: unknown;
  details?: unknown;
}

function failure(status: number, json: unknown): ModelError {
  const error = (isRecord(json) && isRecord(json.error) ? json.error : {}) as GoogleError;
  const details = Array.isArray(error.details) ? error.details.filter(isRecord) : [];
  const named = typeof error.status === "string" ? ` ${error.status}` : "";
  const answered = `answered ${status}${named}`;
  const reasons = details.map((detail) => detail.reason).filter((reason) => typeof reason === "string");

  if (status === 429) {
    const retry = details.find((detail) => typeof detail.retryDelay === "string")?.retryDelay as string | undefined;
    const seconds = retry && /^\d+(?:\.\d+)?s$/.test(retry) ? Number.parseFloat(retry) : undefined;
    const quotaIds = details.flatMap((detail) => (Array.isArray(detail.violations) ? detail.violations.filter(isRecord) : []))
      .map((violation) => violation.quotaId)
      .filter((id) => typeof id === "string");
    const daily = quotaIds.some((id) => /PerDay/i.test(id));
    return new ModelError("quota", answered, { status, retryAfterMs: seconds === undefined ? undefined : Math.ceil(seconds * 1000), daily });
  }
  if (status === 401 || status === 403 || reasons.some((reason) => /API_KEY/.test(reason))) {
    return new ModelError("unauthorized", answered, { status });
  }
  if (status >= 500) return new ModelError("unavailable", answered, { status });
  return new ModelError("request", answered, { status });
}

/** The text of the first candidate, without thought parts. */
function read(json: unknown, status: number): ModelAnswer {
  if (!isRecord(json)) throw new ModelError("invalid", "answered with something other than an object", { status });
  const feedback = isRecord(json.promptFeedback) ? json.promptFeedback : {};
  if (typeof feedback.blockReason === "string") throw new ModelError("blocked", `blocked the question: ${feedback.blockReason}`, { status });

  const candidate = Array.isArray(json.candidates) && isRecord(json.candidates[0]) ? json.candidates[0] : undefined;
  if (!candidate) throw new ModelError("invalid", "answered without a candidate", { status });
  const finishReason = typeof candidate.finishReason === "string" ? candidate.finishReason : undefined;
  const parts = isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts.filter(isRecord) : [];
  const text = parts
    .filter((part) => part.thought !== true && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("")
    .trim();
  if (!text) {
    if (finishReason && BLOCKED.has(finishReason)) throw new ModelError("blocked", `blocked the answer: ${finishReason}`, { status });
    throw new ModelError("invalid", `answered without text${finishReason ? `: ${finishReason}` : ""}`, { status });
  }

  const usage = isRecord(json.usageMetadata) ? json.usageMetadata : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  return {
    text,
    finishReason,
    promptTokens: count(usage.promptTokenCount),
    answerTokens: count(usage.candidatesTokenCount),
    thoughtTokens: count(usage.thoughtsTokenCount),
    model: typeof json.modelVersion === "string" ? json.modelVersion : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
