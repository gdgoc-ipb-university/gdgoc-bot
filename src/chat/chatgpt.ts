import type { ThinkingLevel } from "../config.ts";
import type { ChatGptAuth, Fetch } from "./chatgpt-auth.ts";
import { CHATGPT_TIMEOUT_MS, ChatGptError, createResponse, type ChatGptIncident, type CompletedResponse, type OutputItem } from "./chatgpt-responses.ts";
import { ModelError, type ChatModel, type ModelAnswer, type WebUse } from "./gemini.ts";
import { TOOL_SPECS } from "./tools.ts";
import { MAX_ROUNDS, TURN_BUDGET_MS, newTurn, runRound } from "./turn.ts";

/**
 * The chat's model on a ChatGPT plan (#211, ADR 0028), through the Responses API as OpenAI's
 * plan-usage docs allow it: the system prompt as `instructions`, the whole history in `input`,
 * Gogo's tools in one namespace, hosted web search for members, and no field the preview refuses
 * (`max_output_tokens`, `temperature`, `previous_response_id`, …). Its tool turn is the
 * Anthropic client's (`turn.ts`). Errors name OpenAI's status and code, never the token, the
 * request or OpenAI's message.
 */

/** The namespace Gogo's function tools go in, as plan usage requires. */
export const TOOL_NAMESPACE = "gogo";
/**
 * Gogo's tools for OpenAI, not strict: strict mode wants every optional field required and
 * nullable, and the registry's aren't. Each tool's input is checked by code anyway.
 */
export const TOOLS = {
  type: "namespace",
  name: TOOL_NAMESPACE,
  description: "Gogo's tools in the GDGoC IPB Discord server: sending messages, reacting, reading the channel, the site and the community memory, notes and finishing the turn.",
  tools: TOOL_SPECS.map(({ name, description, input_schema }) => ({ type: "function", name, description, parameters: input_schema, strict: false })),
} as const;
/** Where the chapter is, so a search finds what is near it: never where the asker is. */
export const WEB_SEARCH_TOOL = { type: "web_search", user_location: { type: "approximate", city: "Bogor", region: "West Java", country: "ID", timezone: "Asia/Jakarta" } } as const;
/** A turn with web search gets twice the time, and each of its requests this long: a few searches and page reads take most of a minute. */
export const WEB_TURN_FACTOR = 2;
export const WEB_TIMEOUT_MS = 120_000;

export interface ChatGptIncidentReport {
  kind: ChatGptIncident;
  /** OpenAI's HTTP status, if it answered. */
  status: number | undefined;
  /** OpenAI's error code, such as `subscription_sharing_usage_limit_exceeded`. */
  type: string | undefined;
}

/** Called without waiting; whatever it does, the member's reply goes out as before. */
export interface ChatGptWatch {
  failed(incident: ChatGptIncidentReport): void;
  /** OpenAI answered. */
  answered(): void;
}

export interface ChatGptOptions {
  auth: ChatGptAuth;
  /** `CHATGPT_MODEL`: one the account lists. */
  model: string;
  thinkingLevel?: ThinkingLevel | undefined;
  watch?: ChatGptWatch | undefined;
  /** Replaced in tests. */
  fetch?: Fetch;
  turnMs?: number;
}

export interface ChatGptModel extends ChatModel {
  /** False once OpenAI refused hosted web search for this account, model or workspace: members are told Gogo can't search. */
  searchesWeb(): boolean;
}

/**
 * The chat's thinking levels as `reasoning.effort`: `auto` leaves it to the model; `minimal` is
 * `low`, which the plan's models take where some refuse `minimal` and `none`.
 */
function effortOf(level: ThinkingLevel | undefined): { reasoning?: { effort: "low" | "medium" | "high" } } {
  if (level === undefined || level === "auto") return {};
  return { reasoning: { effort: level === "minimal" ? "low" : level } };
}

export function createChatGpt({ auth, model, thinkingLevel, watch, fetch = globalThis.fetch, turnMs = TURN_BUDGET_MS }: ChatGptOptions): ChatGptModel {
  /** Hosted web search, until OpenAI refuses it once. */
  let searches = true;
  // A watcher that throws is a bug in the alerts, never a reason to fail the reply.
  const tell = (call: (watch: ChatGptWatch) => void) => {
    if (!watch) return;
    try {
      call(watch);
    } catch {
      // The alerts log their own failures.
    }
  };

  const answer: ChatModel["answer"] = async (request, options) => {
    const { system, turns, brief, noteTool, memoryTool, digest, webTools } = request;
    const web = webTools === true && !brief && !digest && searches;
    // Images go before the text of their turn (#110); the model's earlier answers go back as text.
    const input: unknown[] = turns.map((turn) =>
      turn.role === "model"
        ? { role: "assistant", content: turn.text }
        : {
            role: "user",
            content: [...(turn.images ?? []).map((image) => ({ type: "input_image", image_url: `data:${image.mediaType};base64,${image.data}`, detail: "auto" })), { type: "input_text", text: turn.text }],
          },
    );
    // A triage or a digest thinks as little as the model allows.
    const body = {
      model,
      instructions: system,
      ...effortOf(brief || digest ? "minimal" : thinkingLevel),
      ...(brief ? {} : { tools: web ? [TOOLS, WEB_SEARCH_TOOL] : [TOOLS] }),
      // The links a search found, so a message citing them is allowed (#157).
      ...(web ? { include: ["web_search_call.action.sources"] } : {}),
    };
    const limit = web ? WEB_TURN_FACTOR * turnMs : turnMs;
    const budget = AbortSignal.timeout(limit);
    const turn = brief ? options?.signal : options?.signal ? AbortSignal.any([options.signal, budget]) : budget;
    const tools = newTurn({ noteTool, memoryTool, digest });
    const responses: CompletedResponse[] = [];
    const used: WebUse = { searches: [], reads: [], found: [], errors: [] };
    try {
      for (const transcript = [...input]; ; ) {
        const response = await createResponse({ ...body, input: transcript }, { auth, fetch, signal: turn, timeoutMs: web ? WEB_TIMEOUT_MS : CHATGPT_TIMEOUT_MS });
        responses.push(response);
        if (brief) break;
        // What the web brought back may be cited at once, by a message in this same round (#157).
        const found = webOf(response.output, used);
        if (found.length > 0) options?.cite?.(found);
        const calls = response.output.filter((item) => item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string");
        // A first answer with neither words nor a tool call is asked once more, counted as a request.
        if (!digest && responses.length === 1 && calls.length === 0 && !textOf(response.output)) continue;
        if (calls.length === 0) break;
        const { results, ended } = await runRound(
          calls.map((call) => ({ id: call.call_id as string, name: call.name as string, input: argumentsOf(call.arguments) })),
          tools,
          options,
          turn,
        );
        // The response goes back whole, encrypted reasoning included, as stateless requests must; its calls' outputs after it.
        transcript.push(...response.output, ...results.map(({ id, content }) => ({ type: "function_call_output", call_id: id, output: content })));
        // A digest has no one to answer: the facts are kept, and that's all.
        if (ended || digest || responses.length >= MAX_ROUNDS) break;
      }
    } catch (error) {
      if (!(error instanceof ChatGptError)) throw error;
      // The turn ran out of time: no incident, as nothing is wrong with the plan or OpenAI yet.
      if (budget.aborted && !options?.signal?.aborted && !brief) throw new ModelError("timeout", `did not finish its turn within ${limit} ms`, { provider: "chatgpt" });
      // Web search refused for this account, model or workspace: off from now on, and this answer asked again without it.
      if (web && responses.length === 0 && error.code === "subscription_sharing_unsupported_capability" && /^tools\b/.test(error.param ?? "")) {
        searches = false;
        return answer({ ...request, webTools: false }, options);
      }
      const { incident } = error;
      if (incident && !options?.signal?.aborted) tell((each) => each.failed({ kind: incident, status: error.status, type: error.code }));
      throw error;
    }
    tell((each) => each.answered());
    // An action ran out of time before anything went out: the chat says it's busy rather than ask again.
    if (tools.late && tools.delivered === 0) throw new ModelError("timeout", "ran out of time waiting to send", { provider: "chatgpt" });
    const last = responses.at(-1) as CompletedResponse;
    // With no message sent, the last words it wrote are the answer, from whichever round (#155).
    const spoken = (tools.calls > 0 || digest) && tools.sent === 0 ? [...responses].reverse().find((each) => textOf(each.output)) : undefined;
    return {
      ...read(responses, spoken ?? last, tools.calls > 0 || digest === true),
      ...(tools.note !== undefined ? { note: tools.note } : {}),
      ...(tools.finished ? { finished: true } : {}),
      ...(responses.length > 1 ? { requests: responses.length } : {}),
      ...(used.searches.length + used.reads.length + used.found.length + used.errors.length > 0 ? { web: used } : {}),
    };
  };

  return { answer, searchesWeb: () => searches };
}

/** A call's arguments: its JSON object, with the nulls a model writes for fields it leaves out dropped. */
function argumentsOf(text: unknown): unknown {
  try {
    const json: unknown = typeof text === "string" ? JSON.parse(text) : undefined;
    return isRecord(json) ? Object.fromEntries(Object.entries(json).filter(([, value]) => value !== null)) : json;
  } catch {
    return undefined;
  }
}

/** The assistant's text in a response's messages; a refusal is a blocked answer. */
function textOf(output: readonly OutputItem[]): string {
  const parts = output.filter((item) => item.type === "message" && Array.isArray(item.content)).flatMap((item) => item.content as unknown[]);
  if (parts.some((part) => isRecord(part) && part.type === "refusal")) throw new ChatGptError("blocked", "refused to answer");
  return parts
    .map((part) => (isRecord(part) && part.type === "output_text" && typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

/**
 * The answer from `spoken`, with the tokens of every request of the turn; `empty` allows no text,
 * after tool calls. Cached input counts in the prompt's tokens, reasoning apart from the answer's.
 */
function read(responses: readonly CompletedResponse[], spoken: CompletedResponse, empty: boolean): ModelAnswer {
  const text = textOf(spoken.output);
  const last = responses.at(-1) as CompletedResponse;
  const finishReason = last.output.some((item) => item.type === "function_call") ? "TOOL_CALLS" : "STOP";
  if (!text && !empty) throw new ChatGptError("invalid", `answered without text: ${finishReason}`, { status: 200 });
  const sum = (count: (usage: NonNullable<CompletedResponse["usage"]>) => number | undefined) =>
    responses.every((each) => each.usage && count(each.usage) !== undefined) ? responses.reduce((total, each) => total + (count(each.usage ?? {}) ?? 0), 0) : undefined;
  const output = sum((usage) => usage.output_tokens);
  const thoughts = sum((usage) => usage.output_tokens_details?.reasoning_tokens ?? 0);
  return {
    text,
    finishReason,
    promptTokens: sum((usage) => usage.input_tokens),
    answerTokens: output !== undefined ? output - (thoughts ?? 0) : undefined,
    thoughtTokens: thoughts,
    cacheReadTokens: sum((usage) => usage.input_tokens_details?.cached_tokens ?? 0),
    model: last.model,
  };
}

/**
 * What one response did on the web (#157), added to `used`: the queries and pages its searches
 * name, and the links that came back as sources or citations. Returns those links.
 */
function webOf(output: readonly OutputItem[], used: WebUse): string[] {
  const found: string[] = [];
  const url = (value: unknown) => (isRecord(value) && typeof value.url === "string" ? [value.url] : []);
  for (const item of output) {
    if (item.type === "web_search_call") {
      const action = isRecord(item.action) ? item.action : {};
      if (typeof action.query === "string") used.searches.push(action.query);
      else if (Array.isArray(action.queries)) used.searches.push(...action.queries.filter((query): query is string => typeof query === "string"));
      if (action.type === "open_page" && typeof action.url === "string") used.reads.push(action.url);
      if (Array.isArray(action.sources)) found.push(...action.sources.flatMap(url));
      if (item.status === "failed") used.errors.push("failed");
    } else if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content as unknown[]) {
        if (isRecord(part) && Array.isArray(part.annotations)) found.push(...part.annotations.flatMap((annotation: unknown) => (isRecord(annotation) && annotation.type === "url_citation" ? url(annotation) : [])));
      }
    }
  }
  used.found.push(...found);
  return found;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
