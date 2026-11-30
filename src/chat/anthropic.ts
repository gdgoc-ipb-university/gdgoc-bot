import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaImageBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaStopReason,
  BetaTextBlock,
  BetaTextBlockParam,
  BetaTool,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
  BetaUsage,
  MessageCreateParamsNonStreaming as BetaMessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ThinkingLevel } from "../config.ts";
import { memoryEditOf } from "./facts.ts";
import { MAX_OUTPUT_TOKENS, ModelError, type ChatModel, type ModelAnswer } from "./gemini.ts";

/**
 * The chat's model on Anthropic's Messages API, Claude Sonnet by default (#86, #154), through
 * the official SDK's beta Messages endpoint, for the refusal fallback. Only this file knows
 * Anthropic's API. Errors name what went wrong, never the key, the request or Anthropic's
 * message, which may quote the member's text.
 */
/** Per attempt: a model that decides how much to think can take tens of seconds on a hard question (#154). */
export const ANTHROPIC_TIMEOUT_MS = 60_000;
/** The SDK tries once more after a 429, a 5xx, an overload or a lost connection. */
export const ANTHROPIC_MAX_RETRIES = 1;
/** A triage answer is one tag and maybe an emoji (#92). */
export const BRIEF_MAX_TOKENS = 16;
/** A digest writes a few facts with the memory tool, and no answer (#118). */
export const DIGEST_MAX_TOKENS = 1_024;
/**
 * Added to `max_tokens` when the model thinks, since thinking counts against it even when its
 * text isn't returned (#154): adaptive thinking at the model's own effort, or a model that
 * thinks on every request. Only the tokens used are billed.
 */
export const THINKING_MAX_TOKENS = 12_000;
/** The beta for `fallbacks` (#154): a request the model declines is retried on another model by Anthropic. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** The models that take server-side fallback; on Haiku 5.5 a refusal is final. */
const FALLBACK_MODELS: ReadonlySet<string> = new Set(["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2"]);

/** The tool that writes the asker's note (#100): the whole new note, which the chat cleans and keeps. */
export const NOTE_TOOL: BetaTool = {
  name: "update_note",
  description:
    "Simpan seluruh catatan baru tentang orang yang sedang bertanya, menggantikan yang lama. Kosongkan untuk melupakan semuanya. Pakai hanya seperti yang diizinkan bagian Memori.",
  input_schema: {
    type: "object",
    properties: { note: { type: "string", description: "Seluruh catatan baru, paling panjang 600 karakter." } },
    required: ["note"],
  },
};
/** The tool that changes the community memory (#118): one fact per call, which the chat checks and keeps at once. */
export const MEMORY_TOOL: BetaTool = {
  name: "update_memory",
  description:
    "Simpan satu fakta baru tentang komunitas server ini, atau perbarui fakta dari member, di ingatan komunitas. Pakai hanya seperti yang diizinkan bagian Ingatan komunitas; jangan untuk hal tentang orang tertentu atau info resmi GDGoC IPB.",
  input_schema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["save", "update"], description: "save untuk fakta baru, update untuk fakta dari member yang sudah ada." },
      id: { type: "integer", description: "Nomor fakta yang diperbarui." },
      text: { type: "string", description: "Faktanya, satu kalimat, paling panjang 200 karakter. Untuk save dan update." },
      topic: { type: "string", description: "Topiknya, satu atau dua kata, misalnya kebiasaan, istilah, channel, atau acara komunitas." },
      kind: { type: "string", enum: ["fact", "rule"], description: "fact untuk fakta; rule untuk aturan, candaan, atau ledekan ringan yang diajarkan pengajar. Bawaannya fact." },
      keywords: { type: "array", items: { type: "string" }, description: "Untuk rule: kata kunci yang membuatmu ikut menanggapi kalau ada yang menulisnya, paling banyak 5." },
    },
    required: ["action"],
  },
};
/** Changes to the community memory one answer may make (#118 review); calls past it are refused. */
export const MEMORY_EDITS_PER_ANSWER = 2;
/** And a digest, which reads a whole channel. */
export const MEMORY_EDITS_PER_DIGEST = 3;
/** What the model reads back from a tool it may not use on this message. */
const CLOSED_TOOL = "Alat ini tidak tersedia di pesan ini.";
/** What the model reads back after writing the note. */
const NOTE_SAVED = "Catatan disimpan. Sekarang jawab pesannya sepenuhnya, termasuk pertanyaannya kalau ada; jangan hanya bilang sudah dicatat.";

/** Only the part of the SDK the chat uses, so tests can stand in for it. */
export interface AnthropicClient {
  beta: { messages: { create(body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<BetaMessage> } };
}

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  /**
   * Sent as `output_config.effort` with adaptive thinking; `auto` leaves the effort to the model,
   * and `minimal` thinks as little as the model allows. Unset, the model's own default.
   */
  thinkingLevel?: ThinkingLevel;
  /** Told of failures a person must fix and of every answer, for the incident alerts. */
  watch?: AnthropicWatch;
  /** Replaced in tests. */
  client?: AnthropicClient;
}

/** A failure someone has to look at: the key, the billing, a rate limit or overload that lasts, or the connection. */
export type IncidentKind = "key" | "billing" | "busy" | "connection";

export interface Incident {
  kind: IncidentKind;
  /** Anthropic's HTTP status, if it answered. */
  status: number | undefined;
  /** Anthropic's error type, such as `authentication_error`; for a connection, `timeout` or `connection`. */
  type: string | undefined;
}

/** Called without waiting; whatever it does, the member's reply goes out as before. */
export interface AnthropicWatch {
  failed(incident: Incident): void;
  /** Anthropic answered, a refusal included. */
  answered(): void;
}

/** Anthropic's stop reasons, as the chat reads Gemini's finish reasons. */
const FINISH: Record<BetaStopReason, string> = {
  end_turn: "STOP",
  stop_sequence: "STOP",
  max_tokens: "MAX_TOKENS",
  model_context_window_exceeded: "MAX_TOKENS",
  refusal: "SAFETY",
  tool_use: "TOOL_CALLS",
  pause_turn: "PAUSED",
  compaction: "PAUSED",
};

/** How a model answers with as little thinking as it allows (#154). */
export type Quiet = "between_tools" | "always" | "disabled";

/**
 * Claude Sonnet 5.5 turns thinking off with `between_tools` and refuses `disabled`; Opus 5.5,
 * Fable and Mythos think on every request and refuse both; the rest, Haiku 5.5 among them,
 * take `disabled` at effort `high` or below.
 */
export function quietOf(model: string): Quiet {
  if (model === "claude-sonnet-5-5") return "between_tools";
  if (/^claude-(?:opus-5-5|fable-|mythos-)/.test(model)) return "always";
  return "disabled";
}

type Thinking = Partial<Pick<BetaMessageCreateParamsNonStreaming, "thinking" | "output_config">>;

/**
 * The chat's thinking levels as Anthropic's: `auto` is adaptive thinking at the model's own
 * effort; `minimal` thinks as little as the model allows, at effort `low`; the rest are effort
 * levels with adaptive thinking.
 */
function thinkingOf(model: string, level: ThinkingLevel | undefined): Thinking {
  if (level === undefined) return {};
  if (level === "auto") return { thinking: { type: "adaptive" } };
  if (level !== "minimal") return { thinking: { type: "adaptive" }, output_config: { effort: level } };
  const low = { output_config: { effort: "low" as const } };
  const quiet = quietOf(model);
  if (quiet === "always") return low;
  return { thinking: { type: quiet }, ...low };
}

/** Whether the request lets the model think, which needs room in `max_tokens`. */
function thinks({ thinking }: Thinking): boolean {
  return thinking?.type !== "disabled" && thinking?.type !== "between_tools";
}

/**
 * `fallbacks: "default"` where the model takes it (#154): a request it declines is retried
 * server-side on the model Anthropic recommends for the refusal's category, `between_tools`
 * becoming `disabled` on a model without it. A refusal by every model still comes back as one.
 */
function fallbackOf(model: string): Partial<Pick<BetaMessageCreateParamsNonStreaming, "betas" | "fallbacks">> {
  return FALLBACK_MODELS.has(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {};
}

export function createAnthropic({ apiKey, model, thinkingLevel, watch, client }: AnthropicOptions): ChatModel {
  const sdk: AnthropicClient = client ?? new Anthropic({ apiKey, timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: ANTHROPIC_MAX_RETRIES });
  // A watcher that throws is a bug in the alerts, never a reason to fail the reply.
  const tell = (call: (watch: AnthropicWatch) => void) => {
    if (!watch) return;
    try {
      call(watch);
    } catch {
      // The alerts log their own failures.
    }
  };

  return {
    async answer({ system, turns, brief, stable, remembered, noteTool, memoryTool, digest }, options) {
      let message: BetaMessage;
      let first: BetaMessage | undefined;
      let note: string | undefined;
      let retried = false;
      const signal = options?.signal ? { signal: options.signal } : undefined;
      const tools = [...(noteTool !== undefined ? [NOTE_TOOL] : []), ...(memoryTool !== undefined ? [MEMORY_TOOL] : [])];
      // Images go before the text of their turn (#110).
      const messages: BetaMessageParam[] = turns.map((turn) => ({
        role: turn.role === "model" ? "assistant" : "user",
        content: turn.images?.length
          ? [...turn.images.map((image): BetaImageBlockParam => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } })), { type: "text", text: turn.text }]
          : turn.text,
      }));
      // A triage decides in a few tokens, as quietly as the model allows, and never writes a note.
      const thinking = thinkingOf(model, brief || digest ? "minimal" : thinkingLevel);
      const body: BetaMessageCreateParamsNonStreaming = {
        model,
        max_tokens: (brief ? BRIEF_MAX_TOKENS : digest ? DIGEST_MAX_TOKENS : MAX_OUTPUT_TOKENS) + (thinks(thinking) ? THINKING_MAX_TOKENS : 0),
        system: cached(system, [stable, remembered]),
        messages,
        ...thinking,
        // Present whenever notes or the community memory are on, so the cached prefix is the same; closed when neither may be written.
        ...(tools.length > 0 && !brief ? { tools, ...(noteTool || memoryTool ? {} : { tool_choice: { type: "none" as const } }) } : {}),
        ...fallbackOf(model),
      };
      try {
        message = await sdk.beta.messages.create(body, signal);
        // An answer that ended with neither words nor a tool call is asked once more, counted as a request.
        if (!brief && !digest && message.stop_reason === "end_turn" && !textOf(message)) {
          retried = true;
          message = await sdk.beta.messages.create(body, signal);
        }
        // One round: the note is written and the memory changed, then the answer, with no more tools.
        const calls = message.stop_reason === "tool_use" ? message.content.filter((block): block is BetaToolUseBlock => block.type === "tool_use") : [];
        if (calls.length > 0) {
          first = message;
          const input = noteTool ? calls.find((call) => call.name === NOTE_TOOL.name)?.input : undefined;
          note = isRecord(input) && typeof input.note === "string" ? input.note : undefined;
          let edits = 0;
          const results: BetaToolResultBlockParam[] = calls.map((call) => {
            const done = (content: string): BetaToolResultBlockParam => ({ type: "tool_result", tool_use_id: call.id, content });
            const failed = (content: string): BetaToolResultBlockParam => ({ ...done(content), is_error: true });
            if (call.name === NOTE_TOOL.name) return noteTool && note !== undefined ? done(NOTE_SAVED) : failed(CLOSED_TOOL);
            const edit = call.name === MEMORY_TOOL.name && memoryTool ? memoryEditOf(call.input) : undefined;
            const remember = options?.remember;
            if (!edit || !remember) return failed(CLOSED_TOOL);
            const most = digest ? MEMORY_EDITS_PER_DIGEST : MEMORY_EDITS_PER_ANSWER;
            if (++edits > most) return failed(`Tidak diubah: paling banyak ${most} perubahan ingatan sekaligus. Jangan bilang sudah diingat.`);
            return done(remember(edit));
          });
          // A digest has no one to answer: the facts are kept, and that's all.
          if (digest) {
            tell((watch) => watch.answered());
            return read(message, true);
          }
          // The turn goes back as it came, thinking and any `fallback` block in place: a fallback
          // without streaming leaves out the declined model's partial answer, so nothing needs removing.
          message = await sdk.beta.messages.create(
            { ...body, messages: [...messages, { role: "assistant", content: message.content }, { role: "user", content: results }], tool_choice: { type: "none" } },
            signal,
          );
        }
      } catch (error) {
        // Anything but the SDK's own error is a bug here, and stays one.
        if (!(error instanceof Anthropic.AnthropicError)) throw error;
        // Cancelled by the chat: nothing went wrong.
        const incident = error instanceof Anthropic.APIUserAbortError ? undefined : incidentOf(error);
        if (incident) tell((watch) => watch.failed(incident));
        throw failure(error);
      }
      tell((watch) => watch.answered());
      if (digest) return read(message, true);
      if (!first) return retried ? { ...read(message), requests: 2 } : read(message);
      // After the note, the answer may come back empty: the first response's words, or none, rather than a failure.
      const spoken = [message, first].find((each) => textOf(each));
      const answer = read(spoken ?? message, true);
      return { ...addUsage(answer, first), note, requests: retried ? 3 : 2 };
    },
  };
}

/** The SDK's error as a kind. Most specific first: a timeout is a connection error, and both are API errors. */
export function failure(error: InstanceType<typeof Anthropic.AnthropicError>): ModelError {
  const extra = { provider: "anthropic" };
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new ModelError("timeout", `did not answer within ${ANTHROPIC_TIMEOUT_MS} ms`, { ...extra, cause: error });
  if (error instanceof Anthropic.APIConnectionError) return new ModelError("network", "could not be reached", { ...extra, cause: error });
  if (!(error instanceof Anthropic.APIError)) return new ModelError("invalid", "failed before an answer", extra);

  // Not the SDK's error as the cause: its message carries Anthropic's, which may quote the request.
  const status: unknown = error.status;
  const kind: unknown = error.type;
  const type = typeof kind === "string" ? ` ${kind}` : "";
  const answered = { ...extra, status: typeof status === "number" ? status : undefined };
  const detail = `answered ${answered.status ?? "an error"}${type}`;

  // Out of credits or over a spend limit: nothing answers until someone acts, so rest for the day rather than ask again and again.
  if (isBilling(error)) return new ModelError("quota", detail, { ...answered, daily: true });
  if (error instanceof Anthropic.RateLimitError) {
    const seconds = Number(error.headers.get("retry-after"));
    return new ModelError("quota", detail, { ...answered, retryAfterMs: seconds > 0 ? seconds * 1000 : undefined });
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ModelError("unauthorized", detail, answered);
  if (error instanceof Anthropic.RequestTimeoutError || error instanceof Anthropic.GatewayTimeoutError) return new ModelError("timeout", detail, answered);
  if (error instanceof Anthropic.InternalServerError) return new ModelError("unavailable", detail, answered);
  return new ModelError("request", detail, answered);
}

/**
 * The failures the incident alerts report, or none for one that is the request's own,
 * such as a 400 for a prompt Anthropic won't take. Most specific first, as in `failure`.
 */
export function incidentOf(error: InstanceType<typeof Anthropic.AnthropicError>): Incident | undefined {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return { kind: "connection", status: undefined, type: "timeout" };
  if (error instanceof Anthropic.APIConnectionError) return { kind: "connection", status: undefined, type: "connection" };
  if (!(error instanceof Anthropic.APIError)) return undefined;
  const status: unknown = error.status;
  const kind: unknown = error.type;
  const answered = { status: typeof status === "number" ? status : undefined, type: typeof kind === "string" ? kind : undefined };
  if (isBilling(error)) return { kind: "billing", ...answered };
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { kind: "key", ...answered };
  if (error instanceof Anthropic.RequestTimeoutError || error instanceof Anthropic.GatewayTimeoutError) return { kind: "connection", ...answered };
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.InternalServerError) return { kind: "busy", ...answered };
  return undefined;
}

/** Spend limits whose 429 carries no `retry-after` and fails until someone acts ([rate limits](https://platform.claude.com/docs/en/api/rate-limits)). */
const SPEND_LIMIT_CODES = new Set(["enforced_spend_limit_reached", "contract_spend_limit_reached"]);

/**
 * Whether Anthropic won't bill the request ([errors](https://platform.claude.com/docs/en/api/errors)):
 * a 402 `billing_error`; a 429 for the tier's or the contract's spend limit, told apart by
 * `error.details.error_code`; or a 400 `invalid_request_error` for a spend limit the chapter
 * set itself, which Anthropic's docs tell apart only by the message's start, "You have
 * reached your specified (workspace) API usage limits". An account out of prepaid credits
 * is told "Your credit balance is too low to access the Anthropic API"; the docs don't give
 * its status, so it is matched on the message alone. Nothing else is read from the message.
 */
function isBilling(error: InstanceType<typeof Anthropic.AnthropicError>): boolean {
  if (!(error instanceof Anthropic.APIError)) return false;
  if (error instanceof Anthropic.PaymentRequiredError) return true;
  const code = errorCode(error.error);
  if (code && SPEND_LIMIT_CODES.has(code)) return true;
  const message = errorMessage(error.error) ?? "";
  if (error instanceof Anthropic.BadRequestError && message.startsWith("You have reached your specified")) return true;
  return message.startsWith("Your credit balance is too low");
}

/** `error.message` of Anthropic's error body, `{ type: "error", error: { type, message, details } }`. */
function errorMessage(body: unknown): string | undefined {
  const inner = isRecord(body) && isRecord(body.error) ? body.error : undefined;
  return inner && typeof inner.message === "string" ? inner.message : undefined;
}

/** `error.details.error_code` of Anthropic's error body, `{ type: "error", error: { type, message, details } }`. */
function errorCode(body: unknown): string | undefined {
  const inner = isRecord(body) && isRecord(body.error) ? body.error : undefined;
  const details = inner && isRecord(inner.details) ? inner.details : undefined;
  return details && typeof details.error_code === "string" ? details.error_code : undefined;
}

/** The message's text blocks, without thinking or `fallback` blocks. */
function textOf(message: BetaMessage): string {
  return (Array.isArray(message.content) ? message.content : [])
    .filter((block): block is BetaTextBlock => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("")
    .trim();
}

/** The answer's text blocks, without thinking, with the stop reason and the tokens; `empty` allows no text, after a note. */
function read(message: BetaMessage, empty = false): ModelAnswer {
  const extra = { provider: "anthropic", status: 200 };
  const finishReason = message.stop_reason ? (FINISH[message.stop_reason] ?? message.stop_reason.toUpperCase()) : undefined;
  if (message.stop_reason === "refusal") throw new ModelError("blocked", "refused to answer", extra);
  const text = textOf(message);
  if (!text && !empty) throw new ModelError("invalid", `answered without text${finishReason ? `: ${finishReason}` : ""}`, extra);

  const usage = isRecord(message.usage) ? (message.usage as Partial<BetaUsage>) : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  const input = count(usage.input_tokens);
  const cacheReadTokens = count(usage.cache_read_input_tokens);
  const cacheWriteTokens = count(usage.cache_creation_input_tokens);
  const cached = (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const output = count(usage.output_tokens);
  const thoughts = count(usage.output_tokens_details?.thinking_tokens);
  return {
    text,
    finishReason,
    promptTokens: input === undefined ? undefined : input + cached,
    answerTokens: output !== undefined && thoughts !== undefined ? output - thoughts : output,
    thoughtTokens: thoughts,
    cacheReadTokens,
    cacheWriteTokens,
    model: typeof message.model === "string" ? message.model : undefined,
  };
}

/** The answer's tokens with those of the request that wrote the note added, so a run counts both. */
function addUsage(answer: ModelAnswer, first: BetaMessage): ModelAnswer {
  const usage = isRecord(first.usage) ? (first.usage as Partial<BetaUsage>) : {};
  const plus = (a: number | undefined, b: unknown) => (a === undefined ? a : a + (typeof b === "number" ? b : 0));
  const cached = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return {
    ...answer,
    promptTokens: plus(answer.promptTokens, (usage.input_tokens ?? 0) + cached),
    answerTokens: plus(answer.answerTokens, (usage.output_tokens ?? 0) - (usage.output_tokens_details?.thinking_tokens ?? 0)),
    thoughtTokens: plus(answer.thoughtTokens, usage.output_tokens_details?.thinking_tokens),
    cacheReadTokens: plus(answer.cacheReadTokens, usage.cache_read_input_tokens),
    cacheWriteTokens: plus(answer.cacheWriteTokens, usage.cache_creation_input_tokens),
  };
}

/**
 * The system prompt with a cache breakpoint after its stable start, the instructions and the
 * knowledge, so a request within five minutes of the last reads them from Anthropic's cache;
 * and one after the community memory (#118), so a changed fact leaves the first in the cache.
 */
function cached(system: string, breakpoints: readonly (number | undefined)[]): string | BetaTextBlockParam[] {
  const cuts = breakpoints.filter((at): at is number => at !== undefined && at > 0 && at <= system.length).sort((a, b) => a - b);
  if (cuts.length === 0) return system;
  const blocks: BetaTextBlockParam[] = [];
  let from = 0;
  for (const at of cuts) {
    if (at <= from) continue;
    blocks.push({ type: "text", text: system.slice(from, at), cache_control: { type: "ephemeral" } });
    from = at;
  }
  const rest = system.slice(from);
  if (rest.trim()) blocks.push({ type: "text", text: rest });
  return blocks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
