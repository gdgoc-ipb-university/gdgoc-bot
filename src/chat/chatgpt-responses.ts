import { setTimeout as sleep } from "node:timers/promises";
import { ChatGptAuthError, OPENAI_API, type ChatGptAuth, type Fetch } from "./chatgpt-auth.ts";
import { ModelError, type ModelErrorKind } from "./gemini.ts";

/**
 * OpenAI's Responses API on a ChatGPT plan (#211, ADR 0028), as the plan-usage docs ask
 * (https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference): the
 * account's models, and one response streamed with `store: false` and `stream: true` that
 * counts only once `response.completed` arrives. Errors name OpenAI's status and code, never
 * the token, the request or OpenAI's message.
 */

export const RESPONSES_URL = `${OPENAI_API}/responses`;
export const MODELS_URL = `${OPENAI_API}/models`;
/** Per request; a request with web search gets the provider's longer time. */
export const CHATGPT_TIMEOUT_MS = 60_000;
/**
 * How long the chat rests after the plan's limit when OpenAI gives no `retry-after`: the docs
 * give no reset time, so it tries again now and then, each try failing fast.
 */
export const PLAN_REST_MS = 15 * 60_000;
/** A 5xx or a lost connection before the stream opens is tried once more, after this. */
export const RETRY_MS = 1_000;

/**
 * A failure someone has to look at, for the incident alerts: the sign-in (`key`), the plan's
 * limit (`plan`), plan usage not allowed for the account or workspace (`eligibility`), OpenAI
 * busy or failing (`busy`), or the connection.
 */
export type ChatGptIncident = "key" | "plan" | "eligibility" | "busy" | "connection";

export class ChatGptError extends ModelError {
  /** OpenAI's `error.code`, such as `subscription_sharing_usage_limit_exceeded`, when it gave one. */
  readonly code: string | undefined;
  /** For `subscription_sharing_unsupported_capability`: the field or tool OpenAI refused. */
  readonly param: string | undefined;
  readonly incident: ChatGptIncident | undefined;

  constructor(kind: ModelErrorKind, detail: string, extra: { status?: number; code?: string | undefined; param?: string | undefined; incident?: ChatGptIncident | undefined; retryAfterMs?: number | undefined; cause?: unknown } = {}) {
    super(kind, detail, { provider: "chatgpt", status: extra.status, retryAfterMs: extra.retryAfterMs, cause: extra.cause });
    this.name = "ChatGptError";
    this.code = extra.code;
    this.param = extra.param;
    this.incident = extra.incident;
  }
}

/** An item of a response's `output`: a message, a function call, reasoning, a web search, and so on. */
export type OutputItem = { type: string } & Record<string, unknown>;

export interface Usage {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens?: number;
  output_tokens_details?: { reasoning_tokens?: number };
}

export interface CompletedResponse {
  output: OutputItem[];
  usage: Usage | undefined;
  /** The model that answered, as OpenAI names it. */
  model: string | undefined;
}

export interface RequestOptions {
  auth: ChatGptAuth;
  fetch?: Fetch;
  /** The chat's cancellation, such as a superseded turn. */
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

/** The models the signed-in account may use, meant for a picker, in OpenAI's order. */
export async function listModels({ auth, fetch = globalThis.fetch, signal, timeoutMs = CHATGPT_TIMEOUT_MS }: RequestOptions): Promise<{ slug: string; name: string }[]> {
  const response = await send(MODELS_URL, { method: "GET" }, { auth, fetch, signal, timeoutMs });
  const body: unknown = await response.json().catch(() => undefined);
  const models: unknown[] = isRecord(body) && Array.isArray(body.models) ? body.models : [];
  return models.flatMap((model) =>
    isRecord(model) && model.visibility === "list" && typeof model.slug === "string" ? [{ slug: model.slug, name: typeof model.display_name === "string" ? model.display_name : model.slug }] : [],
  );
}

/**
 * One response, streamed. `body` is the request without `store` and `stream`, which are always
 * `false` and `true` here; the whole history goes in `input`.
 */
export async function createResponse(body: Record<string, unknown>, { auth, fetch = globalThis.fetch, signal, timeoutMs = CHATGPT_TIMEOUT_MS }: RequestOptions): Promise<CompletedResponse> {
  const time = AbortSignal.timeout(timeoutMs);
  const both = signal ? AbortSignal.any([signal, time]) : time;
  const lost = (cause: unknown) =>
    time.aborted ? new ChatGptError("timeout", `did not answer within ${timeoutMs} ms`, { cause }) : signal?.aborted ? new ChatGptError("network", "was cancelled", { cause }) : new ChatGptError("network", "lost the stream", { cause, incident: "connection" });
  const response = await send(RESPONSES_URL, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ ...body, store: false, stream: true }) }, { auth, fetch, signal: both, timeoutMs, lost });
  if (!response.body) throw new ChatGptError("invalid", "answered without a stream", { status: response.status });

  const items = new Map<number, OutputItem>();
  try {
    for await (const event of events(response.body)) {
      const type = event.type;
      if (type === "response.output_item.done" && typeof event.output_index === "number" && isRecord(event.item) && typeof event.item.type === "string") {
        items.set(event.output_index, event.item as OutputItem);
      } else if (type === "response.completed") {
        const done = isRecord(event.response) ? event.response : {};
        const output = Array.isArray(done.output) && done.output.length > 0 ? (done.output as OutputItem[]) : [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
        return { output, usage: isRecord(done.usage) ? done.usage : undefined, model: typeof done.model === "string" ? done.model : undefined };
      } else if (type === "response.failed" || type === "error") {
        const error = type === "error" ? event : isRecord(event.response) && isRecord(event.response.error) ? event.response.error : {};
        throw failure(undefined, error, undefined, `failed while streaming (${type})`);
      } else if (type === "response.incomplete") {
        const details = isRecord(event.response) && isRecord(event.response.incomplete_details) ? event.response.incomplete_details : {};
        const reason = typeof details.reason === "string" ? details.reason : "unknown";
        throw new ChatGptError(reason === "content_filter" ? "blocked" : "invalid", `ended incomplete: ${reason.replace(/[^\w.-]/g, "").slice(0, 40)}`);
      }
    }
  } catch (error) {
    if (error instanceof ChatGptError) throw error;
    throw lost(error);
  }
  throw new ChatGptError("network", "ended the stream before response.completed", { incident: "connection" });
}

/**
 * Sends with the current token: after a 401, once more with a renewed one; after a 5xx or a lost
 * connection, once more after `RETRY_MS`. Anything else that isn't 2xx is an error.
 */
async function send(url: string, init: RequestInit, { auth, fetch, signal, timeoutMs, lost }: { auth: ChatGptAuth; fetch: Fetch; signal: AbortSignal | undefined; timeoutMs: number; lost?: (cause: unknown) => ChatGptError }): Promise<Response> {
  const own = signal ?? AbortSignal.timeout(timeoutMs);
  const gone = lost ?? ((cause: unknown) => (own.aborted ? new ChatGptError("timeout", `did not answer within ${timeoutMs} ms`, { cause }) : new ChatGptError("network", "could not be reached", { cause, incident: "connection" })));
  let token = await signedIn(() => auth.token());
  let renewed = false;
  let retried = false;
  for (;;) {
    let response: Response;
    try {
      response = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` }, signal: own });
    } catch (cause) {
      if (own.aborted || retried) throw gone(cause);
      retried = true;
      await sleep(RETRY_MS);
      continue;
    }
    if (response.ok) return response;
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401 && !renewed) {
      renewed = true;
      const stale = token;
      token = await signedIn(() => auth.renew(stale));
      continue;
    }
    if (response.status >= 500 && !retried && !own.aborted) {
      retried = true;
      await sleep(RETRY_MS);
      continue;
    }
    throw failure(response.status, isRecord(body) && isRecord(body.error) ? body.error : {}, response.headers, `answered ${response.status}`);
  }
}

/** The sign-in's failures as the chat's: a sign-in someone must redo, plan usage not allowed, or the sign-in server down. */
async function signedIn(token: () => Promise<string>): Promise<string> {
  try {
    return await token();
  } catch (error) {
    if (!(error instanceof ChatGptAuthError)) throw error;
    if (error.kind === "unavailable") throw new ChatGptError("unavailable", `could not refresh the sign-in: ${error.message}`, { incident: "connection" });
    throw new ChatGptError("unauthorized", `sign-in unusable: ${error.message}`, { incident: error.kind === "plan" ? "eligibility" : "key" });
  }
}

/**
 * An OpenAI error, before the stream or in it, by its code first and then its status
 * ([errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)).
 * A body such as `{"detail": "…"}` before a request starts has no code; its text is never read.
 */
function failure(status: number | undefined, error: Record<string, unknown>, headers: Headers | undefined, what: string): ChatGptError {
  const code = typeof error.code === "string" ? error.code.replace(/[^\w.-]/g, "").slice(0, 80) : undefined;
  const param = typeof error.param === "string" ? error.param.replace(/[^\w.[\]-]/g, "").slice(0, 80) : undefined;
  const extra = { ...(status ? { status } : {}), code, param };
  const detail = `${what}${code ? ` ${code}` : ""}${param ? ` (${param})` : ""}`;
  const seconds = Number(headers?.get("retry-after"));
  const retryAfterMs = seconds > 0 ? seconds * 1000 : undefined;
  if (code === "subscription_sharing_usage_limit_exceeded") return new ChatGptError("quota", detail, { ...extra, retryAfterMs: retryAfterMs ?? PLAN_REST_MS, incident: "plan" });
  if (code === "subscription_sharing_user_not_eligible" || code?.startsWith("chatpass_v2_")) return new ChatGptError("unauthorized", detail, { ...extra, incident: "eligibility" });
  if (code === "subscription_sharing_invalid_user") return new ChatGptError("unauthorized", detail, { ...extra, incident: "key" });
  if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable") return new ChatGptError("unavailable", detail, { ...extra, incident: "busy" });
  if (code === "subscription_sharing_unsupported_capability" || code === "subscription_sharing_route_not_supported") return new ChatGptError("request", detail, extra);
  if (status === 401) return new ChatGptError("unauthorized", detail, { ...extra, incident: "key" });
  // A 403 without a code is a policy or permission check before admission, such as the serving region.
  if (status === 403) return new ChatGptError("unauthorized", detail, { ...extra, incident: "eligibility" });
  if (status === 429) return new ChatGptError("quota", detail, { ...extra, retryAfterMs, incident: "busy" });
  if (status === 408 || status === 504) return new ChatGptError("timeout", detail, { ...extra, incident: "connection" });
  if (status === undefined || status >= 500) return new ChatGptError("unavailable", detail, { ...extra, incident: "busy" });
  return new ChatGptError("request", detail, extra);
}

/** Server-sent events, each `data:` payload parsed as JSON; `[DONE]` and comments skipped. */
export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  let buffer = "";
  const parse = (block: string) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data || data === "[DONE]") return undefined;
    try {
      const json: unknown = JSON.parse(data);
      return isRecord(json) ? json : undefined;
    } catch {
      throw new ChatGptError("invalid", "sent an event that isn't JSON");
    }
  };
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end: RegExpExecArray | null;
    while ((end = /\r?\n\r?\n/.exec(buffer))) {
      const event = parse(buffer.slice(0, end.index));
      buffer = buffer.slice(end.index + end[0].length);
      if (event) yield event;
    }
  }
  const last = parse(buffer);
  if (last) yield last;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
