import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { ANTHROPIC_TIMEOUT_MS, createAnthropic, type AnthropicClient, type AnthropicOptions } from "./anthropic.ts";
import { MAX_OUTPUT_TOKENS, ModelError } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";

const KEY = "test-anthropic-key";
const MODEL = "claude-haiku-5-5";
const REQUEST: ModelRequest = {
  system: "Kamu Gogo.",
  turns: [
    { role: "user", text: "<pesan>\nHalo\n</pesan>" },
    { role: "model", text: "Hai!" },
    { role: "user", text: "<pesan>\nKapan final Tech League?\n</pesan>" },
  ],
};

/** A stand-in for the SDK's client: the request it got, and the answer or the error it gives. */
function setup(result: Partial<Anthropic.Message> | Error, options: Partial<AnthropicOptions> = {}) {
  const create = vi.fn(async (body: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
    void body;
    if (result instanceof Error) throw result;
    return message(result);
  });
  const client: AnthropicClient = { messages: { create } };
  return { model: createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client, ...options }), create };
}

function message(extra: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content: [{ type: "text", text: "Final daring 17 Januari 2027.", citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 4200, output_tokens: 180, output_tokens_details: { thinking_tokens: 120 }, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    ...extra,
  } as Anthropic.Message;
}

/** The SDK's own error for a status, as it throws one: the subclass, the body and the headers. */
function apiError(status: number, type: string, headers: Record<string, string> = {}, details?: Record<string, unknown>, message = "Your message 'Kapan final Tech League?' could not be processed") {
  const body = { type: "error", error: { type, message, ...(details ? { details } : {}) } };
  return Anthropic.APIError.generate(status, body, undefined, new Headers(headers));
}

async function failure(promise: Promise<unknown>): Promise<ModelError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ModelError)) throw new Error(`expected a ModelError, got ${String(error)}`);
  expect(error.message).toMatch(/^anthropic /);
  // Anthropic's message may quote the member's text: neither it nor the key reaches the error or its cause.
  for (const secret of [KEY, "Tech League"]) {
    expect(error.message).not.toContain(secret);
    expect(String((error.cause as Error | undefined)?.message ?? "")).not.toContain(secret);
  }
  return error;
}

describe("createAnthropic", () => {
  it("sends the system instructions, the turns as user and assistant messages, the token limit and the effort", async () => {
    const { model, create } = setup({});
    await model.answer(REQUEST);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toEqual({
      model: MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: "Kamu Gogo.",
      messages: [
        { role: "user", content: "<pesan>\nHalo\n</pesan>" },
        { role: "assistant", content: "Hai!" },
        { role: "user", content: "<pesan>\nKapan final Tech League?\n</pesan>" },
      ],
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
    });
  });

  it("turns thinking off at the minimal level, and leaves it to the model when unset", async () => {
    const minimal = setup({}, { thinkingLevel: "minimal" });
    await minimal.model.answer(REQUEST);
    expect(minimal.create.mock.calls[0]?.[0]).toMatchObject({ thinking: { type: "disabled" }, output_config: { effort: "low" } });

    const unset = setup({}, { thinkingLevel: undefined });
    await unset.model.answer(REQUEST);
    const body = unset.create.mock.calls[0]?.[0];
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("output_config");
  });

  it("answers with the text blocks only, the stop reason, the model and the tokens", async () => {
    const { model } = setup({
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: " Final daring ", citations: null },
        { type: "text", text: "17 Januari 2027. ", citations: null },
      ],
      usage: { input_tokens: 300, cache_read_input_tokens: 3900, cache_creation_input_tokens: 0, output_tokens: 180, output_tokens_details: { thinking_tokens: 120 } } as Anthropic.Usage,
    });
    expect(await model.answer(REQUEST)).toEqual({
      text: "Final daring 17 Januari 2027.",
      finishReason: "STOP",
      promptTokens: 4200,
      answerTokens: 60,
      thoughtTokens: 120,
      model: MODEL,
    });
  });

  it("reads a cut answer as the chat reads Gemini's", async () => {
    const { model } = setup({ stop_reason: "max_tokens" });
    expect((await model.answer(REQUEST)).finishReason).toBe("MAX_TOKENS");
  });

  it("treats a refusal as blocked, and an answer without text as invalid", async () => {
    expect((await failure(setup({ stop_reason: "refusal", content: [] }).model.answer(REQUEST))).kind).toBe("blocked");
    const empty = await failure(setup({ content: [{ type: "thinking", thinking: "", signature: "sig" }] }).model.answer(REQUEST));
    expect(empty.kind).toBe("invalid");
    expect(empty.message).toContain("answered without text: STOP");
  });

  it("rests for as long as a rate limit asks", async () => {
    const error = await failure(setup(apiError(429, "rate_limit_error", { "retry-after": "20" })).model.answer(REQUEST));
    expect(error).toMatchObject({ kind: "quota", status: 429, retryAfterMs: 20_000, daily: false });
    expect(error.message).toBe("anthropic answered 429 rate_limit_error");
    expect(error.cause).toBeUndefined();
  });

  it("rests for the day when the spend limit or the credits are gone", async () => {
    const spent = await failure(setup(apiError(429, "rate_limit_error", {}, { error_code: "enforced_spend_limit_reached" })).model.answer(REQUEST));
    expect(spent).toMatchObject({ kind: "quota", daily: true, retryAfterMs: undefined });
    expect(await failure(setup(apiError(402, "billing_error")).model.answer(REQUEST))).toMatchObject({ kind: "quota", daily: true });
  });

  it("reads overload and server errors as unavailable", async () => {
    expect(await failure(setup(apiError(529, "overloaded_error")).model.answer(REQUEST))).toMatchObject({ kind: "unavailable", status: 529 });
    expect(await failure(setup(apiError(500, "api_error")).model.answer(REQUEST))).toMatchObject({ kind: "unavailable", status: 500 });
  });

  it("names timeouts, lost connections, a refused key and other refusals", async () => {
    const timeout = await failure(setup(new Anthropic.APIConnectionTimeoutError()).model.answer(REQUEST));
    expect(timeout).toMatchObject({ kind: "timeout", message: `anthropic did not answer within ${ANTHROPIC_TIMEOUT_MS} ms` });
    expect(await failure(setup(apiError(504, "timeout_error")).model.answer(REQUEST))).toMatchObject({ kind: "timeout" });
    expect(await failure(setup(new Anthropic.APIConnectionError({ message: "fetch failed" })).model.answer(REQUEST))).toMatchObject({ kind: "network" });
    expect(await failure(setup(apiError(401, "authentication_error")).model.answer(REQUEST))).toMatchObject({ kind: "unauthorized" });
    expect(await failure(setup(apiError(403, "permission_error")).model.answer(REQUEST))).toMatchObject({ kind: "unauthorized" });
    expect(await failure(setup(apiError(404, "not_found_error")).model.answer(REQUEST))).toMatchObject({ kind: "request", status: 404 });
    expect(await failure(setup(apiError(400, "invalid_request_error")).model.answer(REQUEST))).toMatchObject({ kind: "request" });
  });

  it("rests for the day at a spend limit the chapter set, which Anthropic answers with a 400", async () => {
    const own = apiError(400, "invalid_request_error", {}, undefined, "You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.");
    expect(await failure(setup(own).model.answer(REQUEST))).toMatchObject({ kind: "quota", daily: true, status: 400 });
    const workspace = apiError(400, "invalid_request_error", {}, undefined, "You have reached your specified workspace API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.");
    expect(await failure(setup(workspace).model.answer(REQUEST))).toMatchObject({ kind: "quota", daily: true });
    const credits = apiError(400, "invalid_request_error", {}, undefined, "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.");
    expect(await failure(setup(credits).model.answer(REQUEST))).toMatchObject({ kind: "quota", daily: true });
  });

  it("lets a bug that isn't the SDK's error through as it is", async () => {
    const bug = new TypeError("boom");
    await expect(setup(bug).model.answer(REQUEST)).rejects.toBe(bug);
  });
});
