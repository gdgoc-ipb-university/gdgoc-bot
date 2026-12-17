import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage, BetaToolResultBlockParam, BetaToolUseBlock, BetaUsage, MessageCreateParamsNonStreaming as BetaMessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it, vi, type Mock } from "vitest";
import {
  ANTHROPIC_TIMEOUT_MS,
  BRIEF_MAX_TOKENS,
  DIGEST_MAX_TOKENS,
  FALLBACK_BETA,
  MEMORY_TOOL,
  NOTE_TOOL,
  THINKING_MAX_TOKENS,
  TOOLS,
  WEB_PAGE_TOKENS,
  WEB_READS,
  WEB_SEARCHES,
  WEB_TIMEOUT_MS,
  WEB_TOOLS,
  createAnthropic,
  incidentOf,
  quietOf,
  type AnthropicClient,
  type AnthropicOptions,
} from "./anthropic.ts";
import type { ChatWatch } from "./alerts.ts";
import { MAX_OUTPUT_TOKENS, ModelError } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";
import type { TurnActions } from "./tools.ts";
import { MAX_CALLS, MAX_ROUNDS, MEMORY_EDITS_PER_ANSWER, MEMORY_EDITS_PER_DIGEST, TOOL_TIMEOUT_MS } from "./turn.ts";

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
function setup(result: Partial<BetaMessage> | Error, options: Partial<AnthropicOptions> = {}) {
  const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<BetaMessage> => {
    void body;
    void options;
    if (result instanceof Error) throw result;
    return message(result);
  });
  const client: AnthropicClient = { beta: { messages: { create } } };
  return { model: createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client, ...options }), create };
}

function message(extra: Partial<BetaMessage>): BetaMessage {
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
  } as BetaMessage;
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
      max_tokens: MAX_OUTPUT_TOKENS + THINKING_MAX_TOKENS,
      system: "Kamu Gogo.",
      messages: [
        { role: "user", content: "<pesan>\nHalo\n</pesan>" },
        { role: "assistant", content: "Hai!" },
        { role: "user", content: "<pesan>\nKapan final Tech League?\n</pesan>" },
      ],
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      // Every tool, and the conversation cached for the turn's later rounds (#155).
      tools: [...TOOLS],
      cache_control: { type: "ephemeral" },
    });
  });

  it("turns thinking off at the minimal level, with no room for it, and leaves it to the model when unset", async () => {
    const minimal = setup({}, { thinkingLevel: "minimal" });
    await minimal.model.answer(REQUEST);
    expect(minimal.create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: MAX_OUTPUT_TOKENS, thinking: { type: "disabled" }, output_config: { effort: "low" } });

    const unset = setup({}, { thinkingLevel: undefined });
    await unset.model.answer(REQUEST);
    const body = unset.create.mock.calls[0]?.[0];
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("output_config");
  });

  it("decides a triage request in a few tokens, without thinking", async () => {
    const { model, create } = setup({});
    await model.answer({ ...REQUEST, brief: true });
    expect(create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: BRIEF_MAX_TOKENS, thinking: { type: "disabled" }, output_config: { effort: "low" } });
  });

  it("leaves the effort to the model at auto, with room for its thinking (#154)", async () => {
    const { model, create } = setup({}, { thinkingLevel: "auto" });
    await model.answer(REQUEST);
    const body = create.mock.calls[0]?.[0];
    expect(body).toMatchObject({ max_tokens: MAX_OUTPUT_TOKENS + THINKING_MAX_TOKENS, thinking: { type: "adaptive" } });
    expect(body).not.toHaveProperty("output_config");
  });

  describe("by model (#154)", () => {
    const quick = async (model: string, request: Partial<typeof REQUEST> & { brief?: boolean; digest?: boolean }) => {
      const { model: chat, create } = setup({}, { model });
      await chat.answer({ ...REQUEST, ...request });
      return create.mock.calls[0]?.[0];
    };

    it("tells the model families apart", () => {
      expect(quietOf("claude-sonnet-5-5")).toBe("between_tools");
      for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-fable-5", "claude-mythos-5-2"]) expect(quietOf(model)).toBe("always");
      for (const model of ["claude-haiku-5-5", "claude-sonnet-5", "claude-opus-5", "claude-opus-4-8"]) expect(quietOf(model)).toBe("disabled");
    });

    it("turns thinking off with between_tools on Sonnet 5.5, in the decision's few tokens, with the fallback", async () => {
      const brief = await quick("claude-sonnet-5-5", { brief: true });
      expect(brief).toEqual(expect.objectContaining({ max_tokens: BRIEF_MAX_TOKENS, thinking: { type: "between_tools" }, output_config: { effort: "low" }, betas: [FALLBACK_BETA], fallbacks: "default" }));
      expect(brief).not.toHaveProperty("tools");
      const digest = await quick("claude-sonnet-5-5", { digest: true, memoryTool: true });
      expect(digest).toMatchObject({ max_tokens: DIGEST_MAX_TOKENS, thinking: { type: "between_tools" }, output_config: { effort: "low" }, fallbacks: "default" });
    });

    it("answers on Sonnet 5.5 at auto with adaptive thinking, the model's own effort and the fallback", async () => {
      const { model, create } = setup({}, { model: "claude-sonnet-5-5", thinkingLevel: "auto" });
      await model.answer({ ...REQUEST, noteTool: true });
      const body = create.mock.calls[0]?.[0];
      expect(body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: MAX_OUTPUT_TOKENS + THINKING_MAX_TOKENS, thinking: { type: "adaptive" }, tools: [...TOOLS], betas: [FALLBACK_BETA], fallbacks: "default" });
      expect(body).not.toHaveProperty("output_config");
    });

    it("leaves thinking out on models that always think, at effort low, with room for it", async () => {
      for (const model of ["claude-opus-5-5", "claude-fable-5-2"]) {
        const brief = await quick(model, { brief: true });
        expect(brief).toMatchObject({ max_tokens: BRIEF_MAX_TOKENS + THINKING_MAX_TOKENS, output_config: { effort: "low" }, fallbacks: "default" });
        expect(brief).not.toHaveProperty("thinking");
        const digest = await quick(model, { digest: true });
        expect(digest).toMatchObject({ max_tokens: DIGEST_MAX_TOKENS + THINKING_MAX_TOKENS, output_config: { effort: "low" } });
        expect(digest).not.toHaveProperty("thinking");
      }
    });

    it("turns thinking off with disabled on the rest, and sends no fallback where the model has none", async () => {
      for (const model of ["claude-haiku-5-5", "claude-sonnet-5"]) {
        const brief = await quick(model, { brief: true });
        expect(brief).toMatchObject({ max_tokens: BRIEF_MAX_TOKENS, thinking: { type: "disabled" }, output_config: { effort: "low" } });
        expect(brief).not.toHaveProperty("betas");
        expect(brief).not.toHaveProperty("fallbacks");
      }
      expect(await quick("claude-opus-5", { brief: true })).toMatchObject({ thinking: { type: "disabled" }, fallbacks: "default" });
      expect(await quick("claude-mythos-5-2", { brief: true })).not.toHaveProperty("fallbacks");
    });

    it("reads a fallback's answer past its fallback block, naming the model that answered", async () => {
      const { model } = setup(
        {
          model: "claude-sonnet-5",
          content: [
            { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" }, trigger: { type: "refusal" } },
            { type: "text", text: "Final daring 17 Januari 2027.", citations: null },
          ] as unknown as BetaMessage["content"],
        },
        { model: "claude-sonnet-5-5" },
      );
      expect(await model.answer(REQUEST)).toMatchObject({ text: "Final daring 17 Januari 2027.", finishReason: "STOP", model: "claude-sonnet-5" });
    });

    it("still treats a refusal by the whole chain as blocked", async () => {
      const refused = setup({ stop_reason: "refusal", content: [] }, { model: "claude-sonnet-5-5" });
      expect((await failure(refused.model.answer(REQUEST))).kind).toBe("blocked");
    });
  });

  it("passes the chat's signal on, within the turn's time, and a request it cancels is no incident", async () => {
    const controller = new AbortController();
    const { model, create } = setup({});
    await model.answer(REQUEST, { signal: controller.signal });
    const signal = create.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
    // A triage has no turn: just the chat's signal.
    await model.answer({ ...REQUEST, brief: true }, { signal: controller.signal });
    expect(create.mock.calls[1]?.[1]).toEqual({ signal: controller.signal });

    const watch = { failed: vi.fn(), answered: vi.fn() };
    const cancelled = setup(new Anthropic.APIUserAbortError(), { watch });
    await expect(cancelled.model.answer(REQUEST, { signal: controller.signal })).rejects.toBeInstanceOf(ModelError);
    expect(watch.failed).not.toHaveBeenCalled();
  });

  it("offers every tool, strict, the same list on every answer and digest, never on a triage request (#100, #155)", async () => {
    const { model, create } = setup({});
    await model.answer({ ...REQUEST, noteTool: true });
    await model.answer({ ...REQUEST, noteTool: false, memoryTool: false });
    await model.answer(REQUEST);
    await model.answer({ ...REQUEST, memoryTool: true, digest: true });
    for (const [body] of create.mock.calls) {
      expect(body.tools).toEqual([...TOOLS]);
      expect(body).not.toHaveProperty("tool_choice");
    }
    expect(TOOLS.map((tool) => [tool.name, tool.strict])).toEqual(["send_message", "react", "finish_turn", "update_note", "update_memory", "read_recent_messages", "start_thread", "read_site", "search_memory"].map((name) => [name, true]));
    expect(TOOLS).toContainEqual(NOTE_TOOL);
    expect(TOOLS).toContainEqual(MEMORY_TOOL);
    await model.answer({ ...REQUEST, noteTool: true, brief: true });
    expect(create.mock.calls.at(-1)?.[0]).not.toHaveProperty("tools");
  });

  it("writes the note, then answers in the next round, counting both requests' tokens", async () => {
    const usage = { input_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 40, output_tokens_details: { thinking_tokens: 10 } } as BetaUsage;
    const called = message({
      stop_reason: "tool_use",
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "tool_use", id: "toolu_1", name: "update_note", input: { note: "Track Web." }, caller: { type: "direct" } } as unknown as BetaToolUseBlock,
      ],
      usage,
    });
    const answered = message({ content: [{ type: "text", text: "Oke, sudah kucatat.", citations: null }], usage });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }) => {
      void body;
      void options;
      return create.mock.calls.length === 1 ? called : answered;
    });
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    const answer = await model.answer({ ...REQUEST, noteTool: true });
    expect(answer).toMatchObject({ text: "Oke, sudah kucatat.", note: "Track Web.", promptTokens: 2200, cacheReadTokens: 2000, thoughtTokens: 20, answerTokens: 60 });
    const second = create.mock.calls[1]?.[0];
    expect(second).not.toHaveProperty("tool_choice");
    expect(second?.tools).toEqual([...TOOLS]);
    expect(second?.messages.at(-2)).toEqual({ role: "assistant", content: called.content });
    expect(second?.messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Catatan disimpan. Sekarang jawab pesannya sepenuhnya, termasuk pertanyaannya kalau ada; jangan hanya bilang sudah dicatat." }] });
  });

  it("keeps the note and the first response's words when the answer after the tool is empty, and refuses the note when closed", async () => {
    const usage = { input_tokens: 10, output_tokens: 5 } as BetaUsage;
    const called = message({
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Oke, kucatat.", citations: null },
        { type: "tool_use", id: "toolu_1", name: "update_note", input: { note: "Track Web." }, caller: { type: "direct" } } as unknown as BetaToolUseBlock,
      ],
      usage,
    });
    const empty = message({ content: [], usage });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming) => (void body, create.mock.calls.length === 1 ? called : empty));
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    expect(await model.answer({ ...REQUEST, noteTool: true })).toMatchObject({ text: "Oke, kucatat.", note: "Track Web.", requests: 2 });

    create.mockClear();
    const closed = await model.answer({ ...REQUEST, noteTool: false });
    expect(closed.note).toBeUndefined();
    expect(create.mock.calls[1]?.[0].messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "Alat ini tidak tersedia di pesan ini.", is_error: true }] });
  });

  it("asks once more when the answer ends with neither words nor a tool call, and counts it", async () => {
    const empty = message({ content: [] });
    const answered = message({ content: [{ type: "text", text: "Hai!", citations: null }] });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming) => (void body, create.mock.calls.length === 1 ? empty : answered));
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    expect(await model.answer(REQUEST)).toMatchObject({ text: "Hai!", requests: 2 });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask again when the answer was cut by the token limit", async () => {
    const { model, create } = setup({ content: [], stop_reason: "max_tokens" });
    await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "invalid" });
    expect(create).toHaveBeenCalledOnce();
  });

  it("sends a turn's images before its text (#110)", async () => {
    const { model, create } = setup({});
    await model.answer({ ...REQUEST, turns: [{ role: "user", text: "ini apa?", images: [{ mediaType: "image/png", data: "AQID" }] }] });
    expect(create.mock.calls[0]?.[0].messages).toEqual([
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } }, { type: "text", text: "ini apa?" }] },
    ]);
  });

  it("answers with the text blocks only, the stop reason, the model and the tokens", async () => {
    const { model } = setup({
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: " Final daring ", citations: null },
        { type: "text", text: "17 Januari 2027. ", citations: null },
      ],
      usage: { input_tokens: 300, cache_read_input_tokens: 3900, cache_creation_input_tokens: 0, output_tokens: 180, output_tokens_details: { thinking_tokens: 120 } } as BetaUsage,
    });
    expect(await model.answer(REQUEST)).toEqual({
      text: "Final daring 17 Januari 2027.",
      finishReason: "STOP",
      promptTokens: 4200,
      answerTokens: 60,
      thoughtTokens: 120,
      cacheReadTokens: 3900,
      cacheWriteTokens: 0,
      model: MODEL,
    });
  });

  it("caches the system prompt's stable start, and sends the rest after it", async () => {
    const { model, create } = setup({});
    await model.answer({ ...REQUEST, system: "Aturan dan pengetahuan.\n\nHari ini Senin.", stable: "Aturan dan pengetahuan.".length });
    expect(create.mock.calls[0]?.[0].system).toEqual([
      { type: "text", text: "Aturan dan pengetahuan.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "\n\nHari ini Senin." },
    ]);
    await model.answer({ ...REQUEST, system: "Semua tetap.", stable: "Semua tetap.".length });
    expect(create.mock.calls[1]?.[0].system).toEqual([{ type: "text", text: "Semua tetap.", cache_control: { type: "ephemeral" } }]);
  });

  it("caches the community memory behind a second breakpoint (#118)", async () => {
    const { model, create } = setup({});
    const system = "Aturan.\n\nIngatan.\n\nHari ini Senin.";
    await model.answer({ ...REQUEST, system, stable: "Aturan.".length, remembered: "Aturan.\n\nIngatan.".length });
    expect(create.mock.calls[0]?.[0].system).toEqual([
      { type: "text", text: "Aturan.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "\n\nIngatan.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "\n\nHari ini Senin." },
    ]);
  });

  it("changes the memory through the chat, reads back what it says, and refuses a closed tool (#118)", async () => {
    const called = message({
      stop_reason: "tool_use",
      content: [
        { type: "tool_use", id: "toolu_1", name: "update_memory", input: { action: "save", text: "Ngumpul tiap Jumat.", topic: "kebiasaan" }, caller: { type: "direct" } } as unknown as BetaToolUseBlock,
        { type: "tool_use", id: "toolu_2", name: "update_note", input: { note: "Track Web." }, caller: { type: "direct" } } as unknown as BetaToolUseBlock,
        { type: "tool_use", id: "toolu_3", name: "update_memory", input: { action: "explode" }, caller: { type: "direct" } } as unknown as BetaToolUseBlock,
      ],
    });
    const answered = message({ content: [{ type: "text", text: "Oke, aku ingat.", citations: null }] });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming) => (void body, create.mock.calls.length === 1 ? called : answered));
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    const remember = vi.fn(() => "Ingatan #1 disimpan.");
    const answer = await model.answer({ ...REQUEST, noteTool: false, memoryTool: true }, { remember });
    expect(remember).toHaveBeenCalledExactlyOnceWith({ action: "save", text: "Ngumpul tiap Jumat.", topic: "kebiasaan" });
    expect(answer).toMatchObject({ text: "Oke, aku ingat.", requests: 2 });
    expect(answer.note).toBeUndefined();
    expect(create.mock.calls[1]?.[0].messages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "Ingatan #1 disimpan." },
        { type: "tool_result", tool_use_id: "toolu_2", content: "Alat ini tidak tersedia di pesan ini.", is_error: true },
        { type: "tool_result", tool_use_id: "toolu_3", content: "Input update_memory tidak valid: action harus save atau update. Panggil lagi dengan input yang benar.", is_error: true },
      ],
    });
    // Closed, the memory tool changes nothing.
    create.mockClear();
    remember.mockClear();
    await model.answer({ ...REQUEST, noteTool: true, memoryTool: false }, { remember });
    expect(remember).not.toHaveBeenCalled();
  });

  it("refuses memory changes past two in an answer and three in a digest (#118 review)", async () => {
    const save = (n: number) => ({ type: "tool_use", id: `toolu_${n}`, name: "update_memory", input: { action: "save", text: `Fakta ${n}.` }, caller: { type: "direct" } }) as unknown as BetaToolUseBlock;
    const called = message({ stop_reason: "tool_use", content: [1, 2, 3, 4].map(save) });
    const answered = message({ content: [{ type: "text", text: "Oke.", citations: null }] });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming) => (void body, create.mock.calls.length % 2 === 1 ? called : answered));
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    const remember = vi.fn(() => "Ingatan disimpan.");
    await model.answer({ ...REQUEST, memoryTool: true }, { remember });
    expect(remember).toHaveBeenCalledTimes(MEMORY_EDITS_PER_ANSWER);
    const results = create.mock.calls[1]?.[0].messages.at(-1)?.content as BetaToolResultBlockParam[];
    expect(results.filter((result) => result.is_error)).toHaveLength(4 - MEMORY_EDITS_PER_ANSWER);
    remember.mockClear();
    create.mockClear();
    await model.answer({ ...REQUEST, memoryTool: true, digest: true }, { remember });
    expect(remember).toHaveBeenCalledTimes(MEMORY_EDITS_PER_DIGEST);
  });

  it("digests without thinking, keeps the facts, and asks for no answer after them (#118)", async () => {
    const called = message({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "toolu_1", name: "update_memory", input: { action: "save", text: "Mabar tiap malam.", topic: "kebiasaan" }, caller: { type: "direct" } } as unknown as BetaToolUseBlock],
    });
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming) => (void body, called));
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } } });
    const remember = vi.fn(() => "Ingatan #1 disimpan.");
    expect(await model.answer({ ...REQUEST, noteTool: false, memoryTool: true, digest: true }, { remember })).toMatchObject({ text: "" });
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({ max_tokens: DIGEST_MAX_TOKENS, thinking: { type: "disabled" }, tools: [...TOOLS] });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("cache_control");
    expect(remember).toHaveBeenCalledOnce();
    // Nothing worth keeping is no failure, and isn't asked again.
    const quiet = setup({ content: [] });
    expect(await quiet.model.answer({ ...REQUEST, memoryTool: true, digest: true })).toMatchObject({ text: "" });
    expect(quiet.create).toHaveBeenCalledOnce();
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

  it("tells the watcher of failures a person must fix and of every answer, without holding up the reply", async () => {
    const watch = { failed: vi.fn<ChatWatch["failed"]>(), answered: vi.fn<ChatWatch["answered"]>() };
    await failure(setup(apiError(401, "authentication_error"), { watch }).model.answer(REQUEST));
    await failure(setup(apiError(400, "invalid_request_error"), { watch }).model.answer(REQUEST));
    await failure(setup({ stop_reason: "refusal", content: [] }, { watch }).model.answer(REQUEST));
    await setup({}, { watch }).model.answer(REQUEST);
    expect(watch.failed.mock.calls).toEqual([[{ kind: "key", status: 401, type: "authentication_error" }]]);
    expect(watch.answered).toHaveBeenCalledTimes(2);

    const throwing: ChatWatch = {
      failed: () => {
        throw new Error("alerts broke");
      },
      answered: () => {
        throw new Error("alerts broke");
      },
    };
    expect(await failure(setup(apiError(529, "overloaded_error"), { watch: throwing }).model.answer(REQUEST))).toMatchObject({ kind: "unavailable" });
    expect((await setup({}, { watch: throwing }).model.answer(REQUEST)).text).toBe("Final daring 17 Januari 2027.");
  });

  it("lets a bug that isn't the SDK's error through as it is", async () => {
    const bug = new TypeError("boom");
    await expect(setup(bug).model.answer(REQUEST)).rejects.toBe(bug);
  });
});

describe("the tool loop (#155)", () => {
  const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input, caller: { type: "direct" } }) as unknown as BetaToolUseBlock;
  const said = (text: string) => ({ type: "text", text, citations: null }) as BetaMessage["content"][number];
  /** A client that answers with each response in turn, the last again after that. */
  function script(...responses: Partial<BetaMessage>[]) {
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }) => {
      void body;
      void options;
      return message(responses[Math.min(create.mock.calls.length, responses.length) - 1] ?? {});
    });
    return { create, model: createAnthropic({ apiKey: KEY, model: "claude-sonnet-5-5", thinkingLevel: "auto", client: { beta: { messages: { create } } } }) };
  }
  /** A turn's actions that send, react and finish, reading back what the delivery would. */
  function acting(overrides: Partial<{ [Name in Exclude<keyof TurnActions, "image" | "web">]: Mock<Required<TurnActions>[Name]> }> = {}) {
    return {
      send: vi.fn<TurnActions["send"]>(async () => ({ content: "Terkirim." })),
      react: vi.fn<TurnActions["react"]>(async () => ({ content: "Reaksi terpasang." })),
      finish: vi.fn<TurnActions["finish"]>(() => ({ content: "Giliran selesai.", end: true })),
      ...overrides,
    };
  }
  const results = (body: BetaMessageCreateParamsNonStreaming | undefined) => body?.messages.at(-1)?.content as BetaToolResultBlockParam[];

  it("sends the model's messages through the turn's actions, round after round, every call answered in one message", async () => {
    const first: Partial<BetaMessage> = {
      stop_reason: "tool_use",
      content: [{ type: "thinking", thinking: "", signature: "sig" }, use("toolu_1", "send_message", { content: "Halo!" }), use("toolu_2", "react", { emoji: "👋" })],
    };
    const second: Partial<BetaMessage> = { stop_reason: "tool_use", content: [use("toolu_3", "send_message", { content: "Finalnya 17 Januari.", reply_to: "m2" }), use("toolu_4", "finish_turn", {})] };
    const { model, create } = script(first, second);
    const actions = acting();
    const answer = await model.answer(REQUEST, { actions });
    expect(actions.send.mock.calls.map(([input]) => input)).toEqual([{ content: "Halo!" }, { content: "Finalnya 17 Januari.", replyTo: "m2" }]);
    expect(actions.react.mock.calls.map(([input]) => input)).toEqual([{ emoji: "👋" }]);
    // The finish ends the turn without another request.
    expect(create).toHaveBeenCalledTimes(2);
    expect(answer).toMatchObject({ text: "", finished: true, requests: 2 });
    // The first round goes back as it came, thinking included, and its results in one message.
    const next = create.mock.calls[1]?.[0];
    expect(next?.messages.slice(0, -2)).toEqual(create.mock.calls[0]?.[0].messages);
    expect(next?.messages.at(-2)).toEqual({ role: "assistant", content: message(first).content });
    expect(results(next)).toEqual([
      { type: "tool_result", tool_use_id: "toolu_1", content: "Terkirim." },
      { type: "tool_result", tool_use_id: "toolu_2", content: "Reaksi terpasang." },
    ]);
  });

  it("returns the model's plain text when it ended without a tool, and runs no tool of a turn cut short", async () => {
    const plain = script({ content: [said("Halo!")] });
    const actions = acting();
    expect(await plain.model.answer(REQUEST, { actions })).toMatchObject({ text: "Halo!" });
    const cut = script({ stop_reason: "max_tokens", content: [said("Halo"), use("toolu_1", "send_message", { content: "Hal" })] });
    expect(await cut.model.answer(REQUEST, { actions })).toMatchObject({ text: "Halo", finishReason: "MAX_TOKENS" });
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("stops at six requests and at eight calls, refusing the calls past them, and ends the turn", async () => {
    const one = script({ stop_reason: "tool_use", content: [use("toolu_1", "react", { emoji: "👍" })] });
    await one.model.answer(REQUEST, { actions: acting() });
    expect(one.create).toHaveBeenCalledTimes(MAX_ROUNDS);

    const three = script({ stop_reason: "tool_use", content: [1, 2, 3].map((n) => use(`toolu_${n}`, "send_message", { content: `Pesan ${n}` })) });
    const actions = acting();
    await three.model.answer(REQUEST, { actions });
    expect(actions.send).toHaveBeenCalledTimes(MAX_CALLS);
    // The third round ran two calls and refused the third; no fourth request followed.
    expect(three.create).toHaveBeenCalledTimes(3);
    expect(results(three.create.mock.calls[2]?.[0]).every((result) => !result.is_error)).toBe(true);
    expect(MAX_CALLS).toBe(8);
    expect(MAX_ROUNDS).toBe(6);
    expect(TOOL_TIMEOUT_MS).toBe(60_000);
  });

  it("refuses malformed input and an unknown tool with an error that says what to do, and takes a name in another case", async () => {
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: 3 }), use("toolu_2", "Send_Message", { content: "Halo!" }), use("toolu_3", "delete_message", { id: "m1" }), use("toolu_4", "react", { emoji: "🤡" })] },
      { content: [] },
    );
    const actions = acting();
    await model.answer(REQUEST, { actions });
    expect(actions.send).toHaveBeenCalledExactlyOnceWith({ content: "Halo!" }, expect.any(AbortSignal));
    const [malformedSend, sent, unknown, malformedReact] = results(create.mock.calls[1]?.[0]);
    expect(malformedSend).toMatchObject({ is_error: true, content: expect.stringMatching(/^Input send_message tidak valid: .*Panggil lagi/) as unknown });
    expect(sent).toEqual({ type: "tool_result", tool_use_id: "toolu_2", content: "Terkirim." });
    expect(unknown).toMatchObject({ is_error: true, content: expect.stringContaining("send_message, react, finish_turn") as unknown });
    expect(malformedReact).toMatchObject({ is_error: true, content: expect.stringMatching(/^Input react tidak valid/) as unknown });
  });

  it("ends the turn when an action says so, and turns an action that throws into an error result", async () => {
    const superseded = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo!" })] });
    const actions = acting({ send: vi.fn<TurnActions["send"]>(async () => ({ content: "turn_superseded: …", error: true, end: true })) });
    expect(await superseded.model.answer(REQUEST, { actions })).toMatchObject({ text: "" });
    expect(superseded.create).toHaveBeenCalledOnce();

    const broken = script({ stop_reason: "tool_use", content: [use("toolu_1", "react", { emoji: "👍" })] }, { content: [said("Oke.")] });
    const failing = acting({ react: vi.fn<TurnActions["react"]>(async () => Promise.reject(new Error("bug"))) });
    expect(await broken.model.answer(REQUEST, { actions: failing })).toMatchObject({ text: "Oke." });
    expect(results(broken.create.mock.calls[1]?.[0])).toEqual([{ type: "tool_result", tool_use_id: "toolu_1", content: "Alat ini gagal dijalankan.", is_error: true }]);
  });

  it("refuses sending where the turn has no actions, as in a digest, and still finishes", async () => {
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo!" }), use("toolu_2", "react", { emoji: "👍" })] },
      { stop_reason: "tool_use", content: [use("toolu_3", "finish_turn", {})] },
    );
    expect(await model.answer(REQUEST)).toMatchObject({ text: "", finished: true, requests: 2 });
    expect(results(create.mock.calls[1]?.[0]).map((result) => [result.content, result.is_error])).toEqual([
      ["Alat ini tidak tersedia di pesan ini.", true],
      ["Alat ini tidak tersedia di pesan ini.", true],
    ]);
  });

  it("reads the channel through the turn's actions, at most twice a turn, and refuses it where there's nothing to read (#156)", async () => {
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "read_recent_messages", { limit: 50 }), use("toolu_2", "read_recent_messages", {})] },
      { stop_reason: "tool_use", content: [use("toolu_3", "read_recent_messages", { limit: 5 }), use("toolu_4", "finish_turn", {})] },
    );
    const read = vi.fn<Required<TurnActions>["read"]>(async () => ({ content: "2 pesan terakhir di channel ini" }));
    await model.answer(REQUEST, { actions: acting({ read }) });
    expect(read.mock.calls.map(([input]) => input)).toEqual([{ limit: 20 }, { limit: 20 }]);
    expect(results(create.mock.calls[1]?.[0]).map((result) => result.is_error ?? false)).toEqual([false, false]);
    // A third read is refused, and the finish beside it still ends the turn.
    expect(create).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
    const third = script({ stop_reason: "tool_use", content: [use("toolu_1", "read_recent_messages", {})] }, { content: [said("Oke.")] });
    await third.model.answer(REQUEST, { actions: acting() });
    expect(results(third.create.mock.calls[1]?.[0])).toEqual([{ type: "tool_result", tool_use_id: "toolu_1", content: "Alat ini tidak tersedia di pesan ini.", is_error: true }]);
  });

  it("reads the site through the turn's actions, at most four times a turn, and refuses it where there's no site (#158, #207)", async () => {
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "read_site", { topic: "events" }), use("toolu_2", "read_site", { topic: "jadwal" })] },
      {
        stop_reason: "tool_use",
        content: [
          use("toolu_3", "read_site", { topic: "programs" }),
          use("toolu_4", "read_site", { topic: "tech_league", category: "uiux" }),
          use("toolu_5", "read_site", { topic: "tech_league" }),
          use("toolu_7", "read_site", { topic: "events" }),
        ],
      },
      { stop_reason: "tool_use", content: [use("toolu_6", "finish_turn", {})] },
    );
    const site = vi.fn<Required<TurnActions>["site"]>(async ({ topic }) => ({ content: `<data_situs>\n${topic}\n</data_situs>` }));
    await model.answer(REQUEST, { actions: acting({ site }) });
    expect(site.mock.calls.map(([input]) => input)).toEqual([{ topic: "events" }, { topic: "programs" }, { topic: "tech_league", category: "uiux" }, { topic: "tech_league" }]);
    expect(results(create.mock.calls[1]?.[0]).map((result) => [result.content, result.is_error ?? false])).toEqual([
      ["<data_situs>\nevents\n</data_situs>", false],
      ["Input read_site tidak valid: topic harus salah satu dari events, programs, tech_league. Panggil lagi dengan input yang benar.", true],
    ]);
    expect(results(create.mock.calls[2]?.[0]).map((result) => result.is_error ?? false)).toEqual([false, false, false, true]);
    const none = script({ stop_reason: "tool_use", content: [use("toolu_1", "read_site", { topic: "events" })] }, { content: [said("Oke.")] });
    await none.model.answer(REQUEST, { actions: acting() });
    expect(results(none.create.mock.calls[1]?.[0])).toEqual([{ type: "tool_result", tool_use_id: "toolu_1", content: "Alat ini tidak tersedia di pesan ini.", is_error: true }]);
  });

  it("ends an action's waits with the chat's signal, and refuses the calls after it without another request", async () => {
    const controller = new AbortController();
    const { model, create } = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Satu." }), use("toolu_2", "send_message", { content: "Dua." })] });
    let waited: AbortSignal | undefined;
    const actions = acting({
      send: vi.fn<TurnActions["send"]>(async (_, signal) => {
        waited = signal;
        controller.abort();
        return { content: "Terkirim." };
      }),
    });
    await model.answer(REQUEST, { signal: controller.signal, actions });
    expect(waited?.aborted).toBe(true);
    expect(actions.send).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  });

  it("names a turn that runs out of time a timeout, which is no incident", async () => {
    const watch = { failed: vi.fn(), answered: vi.fn() };
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<BetaMessage> => {
      void body;
      await new Promise((resolve) => options?.signal?.addEventListener("abort", resolve));
      throw new Anthropic.APIUserAbortError();
    });
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } }, watch, turnMs: 20 });
    expect((await failure(model.answer(REQUEST))).kind).toBe("timeout");
    expect(watch.failed).not.toHaveBeenCalled();
  });

  it("names a turn whose action ran out of time waiting a timeout, but not one the chat cancelled", async () => {
    const { model } = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo!" })] });
    const stuck = acting({
      send: vi.fn<TurnActions["send"]>(async (_, waits) => {
        await new Promise((resolve) => waits.addEventListener("abort", resolve));
        return { content: "Tidak terkirim: waktu giliran ini habis.", error: true, end: true };
      }),
    });
    const late = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create: script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo!" })] }).create } } }, turnMs: 20 });
    expect((await failure(late.answer(REQUEST, { actions: stuck }))).kind).toBe("timeout");

    const controller = new AbortController();
    const cancelled = acting({
      send: vi.fn<TurnActions["send"]>(async () => {
        controller.abort();
        return { content: "turn_superseded: …", error: true, end: true };
      }),
    });
    expect(await model.answer(REQUEST, { signal: controller.signal, actions: cancelled })).toMatchObject({ text: "" });
  });

  it("runs the rest of finish_turn's response, and none after a call that stopped the turn", async () => {
    // As the live eval saw: the memory change after finish_turn in one response is still made.
    const finishing = script({ stop_reason: "tool_use", content: [use("toolu_1", "finish_turn", {}), use("toolu_2", "update_memory", { action: "save", kind: "rule", text: "Ledek imphnen.", keywords: ["imphnen"] }), use("toolu_3", "send_message", { content: "Siap." })] });
    const actions = acting();
    const remember = vi.fn(() => "Ingatan #1 disimpan.");
    expect(await finishing.model.answer({ ...REQUEST, memoryTool: true }, { actions, remember })).toMatchObject({ finished: true });
    expect(remember).toHaveBeenCalledOnce();
    expect(actions.send).toHaveBeenCalledOnce();
    expect(finishing.create).toHaveBeenCalledOnce();

    const superseded = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Satu." }), use("toolu_2", "send_message", { content: "Dua." })] });
    const stopping = acting({ send: vi.fn<TurnActions["send"]>(async () => ({ content: "turn_superseded: …", error: true, end: true })) });
    await superseded.model.answer(REQUEST, { actions: stopping });
    expect(stopping.send).toHaveBeenCalledOnce();
  });

  it("answers with the last words written when it sent no message, from any round, and with none after a message", async () => {
    const finished = script({ stop_reason: "tool_use", content: [said("Apresiasi itu fitur untuk member."), use("toolu_1", "finish_turn", {})] });
    expect(await finished.model.answer(REQUEST, { actions: acting() })).toMatchObject({ text: "Apresiasi itu fitur untuk member.", finished: true });
    const reacted = script({ stop_reason: "tool_use", content: [said("Sama-sama!"), use("toolu_1", "react", { emoji: "🙏" })] }, { content: [] });
    expect(await reacted.model.answer(REQUEST, { actions: acting() })).toMatchObject({ text: "Sama-sama!" });
    const sent = script({ stop_reason: "tool_use", content: [said("Aku kirim dulu."), use("toolu_1", "send_message", { content: "Halo!" })] }, { content: [] });
    expect(await sent.model.answer(REQUEST, { actions: acting() })).toMatchObject({ text: "" });
  });

  it("asks for the answer through send_message after the note or a memory change, where it sends its own", async () => {
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "update_note", { note: "Track Web." }), use("toolu_2", "update_memory", { action: "save", text: "Mabar tiap Jumat." })] },
      { content: [] },
    );
    await model.answer({ ...REQUEST, noteTool: true, memoryTool: true }, { actions: acting(), remember: () => "Ingatan #1 disimpan." });
    expect(results(create.mock.calls[1]?.[0]).map((result) => result.content)).toEqual([
      "Catatan disimpan. Sekarang jawab pesannya sepenuhnya, termasuk pertanyaannya kalau ada; jangan hanya bilang sudah dicatat. Kirim jawabanmu lewat send_message.",
      "Ingatan #1 disimpan. Kirim jawabanmu lewat send_message.",
    ]);
  });

  it("ends a turn that ran late after a message went out without a timeout, keeping its note", async () => {
    const { create } = script({
      stop_reason: "tool_use",
      content: [use("toolu_1", "update_note", { note: "Track Web." }), use("toolu_2", "send_message", { content: "Satu." }), use("toolu_3", "send_message", { content: "Dua." })],
    });
    const actions = acting({
      send: vi.fn<TurnActions["send"]>(async (input, waits) => {
        if (input.content === "Satu.") return { content: "Terkirim." };
        await new Promise((resolve) => waits.addEventListener("abort", resolve));
        return { content: "Tidak terkirim: waktu giliran ini habis.", error: true, end: true };
      }),
    });
    const late = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } }, turnMs: 20 });
    expect(await late.answer({ ...REQUEST, noteTool: true }, { actions })).toMatchObject({ note: "Track Web.", text: "" });
  });

  it("holds back a finish beside a message refused for what the model can fix, until it is sent again (#157)", async () => {
    const send = vi.fn<TurnActions["send"]>(async ({ content }) => (content.includes("evil") ? { content: "Tidak terkirim: tautan itu tidak boleh.", error: true } : { content: "Terkirim." }));
    const { model, create } = script(
      { stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Cek https://evil.example" }), use("toolu_2", "finish_turn", {})] },
      { stop_reason: "tool_use", content: [use("toolu_3", "send_message", { content: "Cek halaman resminya." }), use("toolu_4", "finish_turn", {})] },
    );
    const answer = await model.answer(REQUEST, { actions: acting({ send }) });
    expect(create).toHaveBeenCalledTimes(2);
    const [refused, held] = results(create.mock.calls[1]?.[0]);
    expect(refused).toEqual({ type: "tool_result", tool_use_id: "toolu_1", content: "Tidak terkirim: tautan itu tidak boleh.", is_error: true });
    expect(held).toMatchObject({ type: "tool_result", tool_use_id: "toolu_2", is_error: true });
    expect(typeof held?.content === "string" ? held.content : "").toMatch(/^Belum selesai: ada pesan di respons ini yang tidak terkirim\./);
    expect(answer).toMatchObject({ finished: true, requests: 2 });

    // A message refused because the turn is over still ends it with the finish.
    const over = vi.fn<TurnActions["send"]>(async () => ({ content: "turn_superseded", error: true, end: true }));
    const superseded = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo" }), use("toolu_2", "finish_turn", {})] });
    await superseded.model.answer(REQUEST, { actions: acting({ send: over }) });
    expect(superseded.create).toHaveBeenCalledOnce();
  });

  it("ends as blocked when a later round is refused", async () => {
    const { model } = script({ stop_reason: "tool_use", content: [use("toolu_1", "send_message", { content: "Halo!" })] }, { stop_reason: "refusal", content: [] });
    expect((await failure(model.answer(REQUEST, { actions: acting() }))).kind).toBe("blocked");
  });
});

describe("web search and page reading (#157)", () => {
  const block = (value: Record<string, unknown>) => value as unknown as BetaMessage["content"][number];
  const fromCode = { type: "code_execution_20260120", tool_id: "srvtoolu_0" };
  const searched = (id: string, query: string, urls: string[] | string) => [
    block({ type: "server_tool_use", id, name: "web_search", input: { query }, caller: fromCode }),
    block({
      type: "web_search_tool_result",
      tool_use_id: id,
      caller: fromCode,
      content: Array.isArray(urls) ? urls.map((url) => ({ type: "web_search_result", url, title: "Rilis", encrypted_content: "enc", page_age: null })) : { type: "web_search_tool_result_error", error_code: urls },
    }),
  ];
  const read = (id: string, url: string, error?: string) => [
    block({ type: "server_tool_use", id, name: "web_fetch", input: { url }, caller: { type: "direct" } }),
    block({
      type: "web_fetch_tool_result",
      tool_use_id: id,
      caller: { type: "direct" },
      content: error ? { type: "web_fetch_tool_result_error", error_code: error } : { type: "web_fetch_result", url, retrieved_at: null, content: { type: "document", source: { type: "text", media_type: "text/plain", data: "…" } } },
    }),
  ];
  const use = (id: string, name: string, input: unknown) => block({ type: "tool_use", id, name, input, caller: { type: "direct" } });
  const sending = (id: string, content: string) => use(id, "send_message", { content });
  const said = (text: string) => block({ type: "text", text, citations: null });
  const acting = (overrides: Partial<TurnActions> = {}): TurnActions => ({
    send: vi.fn<TurnActions["send"]>(async () => ({ content: "Terkirim." })),
    react: vi.fn<TurnActions["react"]>(async () => ({ content: "Reaksi terpasang." })),
    finish: vi.fn<TurnActions["finish"]>(() => ({ content: "Giliran selesai.", end: true })),
    ...overrides,
  });
  function script(...responses: Partial<BetaMessage>[]) {
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal; timeout?: number }) => {
      void body;
      void options;
      return message(responses[Math.min(create.mock.calls.length, responses.length) - 1] ?? {});
    });
    return { create, model: createAnthropic({ apiKey: KEY, model: "claude-sonnet-5-5", thinkingLevel: "auto", client: { beta: { messages: { create } } } }) };
  }

  it("offers both tools, bounded, after the chat's own on a member's answer, and never on a triage or a digest", async () => {
    expect(WEB_TOOLS).toEqual([
      { type: "web_search_20260209", name: "web_search", max_uses: WEB_SEARCHES, user_location: { type: "approximate", city: "Bogor", region: "West Java", country: "ID", timezone: "Asia/Jakarta" } },
      { type: "web_fetch_20260318", name: "web_fetch", max_uses: WEB_READS, max_content_tokens: WEB_PAGE_TOKENS },
    ]);
    const { model, create } = setup({});
    await model.answer({ ...REQUEST, webTools: true });
    await model.answer(REQUEST);
    await model.answer({ ...REQUEST, webTools: true, digest: true });
    await model.answer({ ...REQUEST, webTools: true, brief: true });
    const [member, guest, digest, triage] = create.mock.calls.map(([body]) => body);
    expect(member?.tools).toEqual([...TOOLS, ...WEB_TOOLS]);
    expect(guest?.tools).toEqual([...TOOLS]);
    expect(digest?.tools).toEqual([...TOOLS]);
    expect(triage).not.toHaveProperty("tools");
    // A web request may take longer than the client's own timeout; the rest keep it.
    expect(create.mock.calls.map(([, options]) => (options as { timeout?: number } | undefined)?.timeout)).toEqual([WEB_TIMEOUT_MS, undefined, undefined, undefined]);
  });

  it("resumes a paused turn by sending it back as it came, with nothing after it", async () => {
    const paused: Partial<BetaMessage> = { stop_reason: "pause_turn", content: [...searched("srvtoolu_1", "node lts", ["https://nodejs.org/en/blog"])] };
    const done: Partial<BetaMessage> = { stop_reason: "tool_use", content: [sending("toolu_1", "LTS-nya v26. https://nodejs.org/en/blog"), use("toolu_2", "finish_turn", {})] };
    const { model, create } = script(paused, done);
    const send = vi.fn<TurnActions["send"]>(async () => ({ content: "Terkirim." }));
    const answer = await model.answer({ ...REQUEST, webTools: true }, { actions: acting({ send }) });
    expect(create).toHaveBeenCalledTimes(2);
    const resumed = create.mock.calls[1]?.[0];
    expect(resumed?.messages.slice(0, -1)).toEqual(create.mock.calls[0]?.[0].messages);
    expect(resumed?.messages.at(-1)).toEqual({ role: "assistant", content: message(paused).content });
    expect(send).toHaveBeenCalledOnce();
    expect(answer).toMatchObject({ finished: true, requests: 2 });
  });

  it("stops resuming at the turn's rounds", async () => {
    const { model, create } = script({ stop_reason: "pause_turn", content: [...searched("srvtoolu_1", "node lts", ["https://nodejs.org/en/blog"]), said("Sebentar.")] });
    await model.answer({ ...REQUEST, webTools: true }, { actions: acting() });
    expect(create).toHaveBeenCalledTimes(MAX_ROUNDS);
  });

  it("tells the chat what the web brought back before the round's calls run, and returns what it searched, read and the errors", async () => {
    const order: string[] = [];
    const cite = vi.fn((links: readonly string[]) => void order.push(`cite ${links.join(" ")}`));
    const actions = acting({ send: vi.fn<TurnActions["send"]>(async ({ content }) => (order.push(`send ${content}`), { content: "Terkirim." })) });
    const first: Partial<BetaMessage> = {
      stop_reason: "tool_use",
      content: [
        ...searched("srvtoolu_1", "node lts terbaru", ["https://nodejs.org/en/blog", "https://github.com/nodejs/Release"]),
        ...read("srvtoolu_2", "https://nodejs.org/en/download"),
        ...read("srvtoolu_3", "https://example.org/blocked", "url_not_accessible"),
        sending("toolu_1", "Cek https://nodejs.org/en/blog"),
      ],
    };
    const { model, create } = script(first, { stop_reason: "tool_use", content: [...searched("srvtoolu_4", "node 26 eol", "too_many_requests"), use("toolu_2", "finish_turn", {})] });
    const answer = await model.answer({ ...REQUEST, webTools: true }, { actions, cite });
    expect(order).toEqual(["cite https://nodejs.org/en/blog https://github.com/nodejs/Release https://nodejs.org/en/download", "send Cek https://nodejs.org/en/blog"]);
    // A round that brought nothing back tells the chat nothing.
    expect(cite).toHaveBeenCalledOnce();
    expect(answer.web).toEqual({
      searches: ["node lts terbaru", "node 26 eol"],
      reads: ["https://nodejs.org/en/download", "https://example.org/blocked"],
      found: ["https://nodejs.org/en/blog", "https://github.com/nodejs/Release", "https://nodejs.org/en/download"],
      errors: ["url_not_accessible", "too_many_requests"],
    });
    // The server's blocks go back unchanged, with the calls' results after them.
    expect(create.mock.calls[1]?.[0].messages.at(-2)).toEqual({ role: "assistant", content: message(first).content });
  });

  it("returns no web use for a turn that used none", async () => {
    const { model } = script({ content: [said("Halo!")] });
    expect(await model.answer({ ...REQUEST, webTools: true })).not.toHaveProperty("web");
  });

  it("gives a turn with the web tools twice the time", async () => {
    const create = vi.fn(async (body: BetaMessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): Promise<BetaMessage> => {
      void body;
      // Longer than a turn without the web, shorter than one with it.
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (options?.signal?.aborted) throw new Anthropic.APIUserAbortError();
      return message({});
    });
    const model = createAnthropic({ apiKey: KEY, model: MODEL, thinkingLevel: "low", client: { beta: { messages: { create } } }, turnMs: 150 });
    expect((await failure(model.answer(REQUEST))).kind).toBe("timeout");
    await expect(model.answer({ ...REQUEST, webTools: true })).resolves.toMatchObject({ text: "Final daring 17 Januari 2027." });
  });
});

describe("incidentOf", () => {
  const spend = (message: string) => apiError(400, "invalid_request_error", {}, undefined, message);

  it("names the key, the billing, a rate limit or overload, and the connection", () => {
    expect(incidentOf(apiError(401, "authentication_error"))).toEqual({ kind: "key", status: 401, type: "authentication_error" });
    expect(incidentOf(apiError(403, "permission_error"))).toEqual({ kind: "key", status: 403, type: "permission_error" });
    expect(incidentOf(apiError(402, "billing_error"))).toEqual({ kind: "billing", status: 402, type: "billing_error" });
    expect(incidentOf(apiError(429, "rate_limit_error", {}, { error_code: "enforced_spend_limit_reached" }))).toMatchObject({ kind: "billing", status: 429 });
    expect(incidentOf(spend("You have reached your specified API usage limits."))).toEqual({ kind: "billing", status: 400, type: "invalid_request_error" });
    expect(incidentOf(spend("Your credit balance is too low to access the Anthropic API."))).toMatchObject({ kind: "billing" });
    expect(incidentOf(apiError(429, "rate_limit_error", { "retry-after": "20" }))).toEqual({ kind: "busy", status: 429, type: "rate_limit_error" });
    expect(incidentOf(apiError(529, "overloaded_error"))).toEqual({ kind: "busy", status: 529, type: "overloaded_error" });
    expect(incidentOf(apiError(500, "api_error"))).toMatchObject({ kind: "busy", status: 500 });
    expect(incidentOf(apiError(504, "timeout_error"))).toEqual({ kind: "connection", status: 504, type: "timeout_error" });
    expect(incidentOf(new Anthropic.APIConnectionTimeoutError())).toEqual({ kind: "connection", status: undefined, type: "timeout" });
    expect(incidentOf(new Anthropic.APIConnectionError({ message: "fetch failed" }))).toEqual({ kind: "connection", status: undefined, type: "connection" });
  });

  it("leaves out what is the request's own", () => {
    expect(incidentOf(apiError(400, "invalid_request_error"))).toBeUndefined();
    expect(incidentOf(apiError(404, "not_found_error"))).toBeUndefined();
    expect(incidentOf(apiError(413, "request_too_large"))).toBeUndefined();
  });
});
