import { describe, expect, it, vi, type Mock } from "vitest";
import type { ChatGptAuth } from "./chatgpt-auth.ts";
import { ChatGptError } from "./chatgpt-responses.ts";
import { TOOL_NAMESPACE, createChatGpt, type ChatGptOptions } from "./chatgpt.ts";
import type { ModelRequest } from "./prompt.ts";
import type { TurnActions } from "./tools.ts";

vi.mock("node:timers/promises", () => ({ setTimeout: () => Promise.resolve() }));

const auth: ChatGptAuth = { token: async () => "token-1", renew: async () => "token-2" };
const REQUEST: ModelRequest = {
  system: "Kamu Gogo.",
  turns: [
    { role: "user", text: "<pesan>\nHalo\n</pesan>" },
    { role: "model", text: "Hai!" },
    { role: "user", text: "<pesan>\nIni gambar apa?\n</pesan>", images: [{ mediaType: "image/png", data: "iVBORw0KGgo=" }] },
  ],
};

const usage = (input: number, output: number, reasoning = 0, cached = 0) => ({ input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: output, output_tokens_details: { reasoning_tokens: reasoning } });
const message = (text: string, annotations: unknown[] = []) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations }] });
const call = (name: string, args: Record<string, unknown>, id = `call-${name}`) => ({ type: "function_call", namespace: TOOL_NAMESPACE, name, call_id: id, arguments: JSON.stringify(args) });
const REASONING = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "opaque" };

/** OpenAI streaming each answer in turn: a completed response's output and usage, or an HTTP error. */
function server(...answers: ({ output: unknown[]; usage?: unknown } | { status: number; error: Record<string, unknown> })[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string) as Record<string, unknown>);
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    if ("status" in next) return Response.json({ error: next.error }, { status: next.status });
    const event = { type: "response.completed", response: { model: "gpt-test", output: next.output, usage: next.usage ?? usage(100, 10) } };
    return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 });
  });
  return { fetch, bodies };
}

function setup(options: Partial<ChatGptOptions>, fetch: ChatGptOptions["fetch"]) {
  return createChatGpt({ auth, model: "gpt-test", thinkingLevel: "low", fetch, ...options });
}

const actions = (): TurnActions & { send: Mock<TurnActions["send"]> } => ({
  send: vi.fn<TurnActions["send"]>(async () => ({ content: "Terkirim." })),
  react: vi.fn(async () => ({ content: "Direaksi." })),
  finish: () => ({ content: "Giliran selesai.", end: true }),
});

describe("the ChatGPT provider", () => {
  it("sends the prompt as instructions, the history and images as input, and the tools in a namespace", async () => {
    const { fetch, bodies } = server({ output: [message("Itu logo.")] });
    const answer = await setup({}, fetch).answer(REQUEST);
    expect(answer).toMatchObject({ text: "Itu logo.", finishReason: "STOP", promptTokens: 100, answerTokens: 10, model: "gpt-test" });
    const body = bodies[0] ?? {};
    expect(body).toMatchObject({ model: "gpt-test", instructions: "Kamu Gogo.", store: false, stream: true, reasoning: { effort: "low" } });
    for (const refused of ["max_output_tokens", "temperature", "previous_response_id", "metadata", "user"]) expect(body).not.toHaveProperty(refused);
    expect(body.input).toEqual([
      { role: "user", content: [{ type: "input_text", text: "<pesan>\nHalo\n</pesan>" }] },
      { role: "assistant", content: "Hai!" },
      { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,iVBORw0KGgo=", detail: "auto" }, { type: "input_text", text: "<pesan>\nIni gambar apa?\n</pesan>" }] },
    ]);
    const tools = body.tools as { type: string; name: string; tools: { type: string; name: string; strict: boolean }[] }[];
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ type: "namespace", name: TOOL_NAMESPACE });
    expect(tools[0]?.tools.map((tool) => tool.name)).toContain("send_message");
    expect(tools[0]?.tools.every((tool) => tool.type === "function" && tool.strict === false)).toBe(true);
  });

  it("triages without tools at the lowest effort, and leaves auto to the model", async () => {
    const { fetch, bodies } = server({ output: [message("[diam]")] }, { output: [message("Halo")] });
    expect((await setup({ thinkingLevel: "high" }, fetch).answer({ ...REQUEST, brief: true })).text).toBe("[diam]");
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(bodies[0]?.reasoning).toEqual({ effort: "low" });
    await setup({ thinkingLevel: "auto" }, fetch).answer(REQUEST);
    expect(bodies[1]).not.toHaveProperty("reasoning");
  });

  it("runs the tool calls and sends the whole response back, reasoning included, with each call's output", async () => {
    const { fetch, bodies } = server(
      { output: [REASONING, call("send_message", { content: "Halo!", reply_to: null })], usage: usage(1000, 50, 30, 800) },
      { output: [call("finish_turn", {})], usage: usage(1100, 5, 0, 1000) },
    );
    const turn = actions();
    const answer = await setup({}, fetch).answer(REQUEST, { actions: turn });
    expect(turn.send).toHaveBeenCalledWith({ content: "Halo!" }, expect.any(AbortSignal));
    expect(bodies[1]?.input).toEqual([
      ...(bodies[0]?.input as unknown[]),
      REASONING,
      call("send_message", { content: "Halo!", reply_to: null }),
      { type: "function_call_output", call_id: "call-send_message", output: "Terkirim." },
    ]);
    expect(answer).toMatchObject({ finished: true, requests: 2, promptTokens: 2100, cacheReadTokens: 1800, answerTokens: 25, thoughtTokens: 30, finishReason: "TOOL_CALLS" });
  });

  it("searches the web for a member, and tells the chat the links it found before running the calls", async () => {
    const search = { type: "web_search_call", status: "completed", action: { type: "search", query: "jadwal devfest 2026", sources: [{ type: "url", url: "https://example.com/devfest" }] } };
    const { fetch, bodies } = server({ output: [search, call("send_message", { content: "Lihat https://example.com/devfest" })] }, { output: [call("finish_turn", {})] });
    const order: string[] = [];
    const turn = actions();
    turn.send.mockImplementation(async () => {
      order.push("send");
      return { content: "Terkirim." };
    });
    const answer = await setup({}, fetch).answer({ ...REQUEST, webTools: true }, { actions: turn, cite: (links) => order.push(`cite ${links.join(",")}`) });
    expect((bodies[0]?.tools as { type: string }[]).map((tool) => tool.type)).toEqual(["namespace", "web_search"]);
    expect(bodies[0]?.include).toEqual(["web_search_call.action.sources"]);
    expect(order).toEqual(["cite https://example.com/devfest", "send"]);
    expect(answer.web).toEqual({ searches: ["jadwal devfest 2026"], reads: [], found: ["https://example.com/devfest"], errors: [] });
  });

  it("turns web search off for good when OpenAI refuses it, and answers without it", async () => {
    const refused = { status: 400, error: { code: "subscription_sharing_unsupported_capability", param: "tools[1]" } };
    const { fetch, bodies } = server(refused, { output: [message("Tidak bisa mencari, tapi ini jawabannya.")] }, { output: [message("Lagi.")] });
    const model = setup({}, fetch);
    expect((await model.answer({ ...REQUEST, webTools: true })).text).toBe("Tidak bisa mencari, tapi ini jawabannya.");
    expect(model.searchesWeb()).toBe(false);
    await model.answer({ ...REQUEST, webTools: true });
    expect(bodies.map((body) => (body.tools as unknown[]).length)).toEqual([2, 1, 1]);
  });

  it("reports the plan's limit to the alerts and fails as a quota error", async () => {
    const watch = { failed: vi.fn(), answered: vi.fn() };
    const { fetch } = server({ status: 429, error: { code: "subscription_sharing_usage_limit_exceeded" } });
    const error = await setup({ watch }, fetch).answer(REQUEST).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ChatGptError);
    expect(error).toMatchObject({ kind: "quota" });
    expect(watch.failed).toHaveBeenCalledWith({ kind: "plan", status: 429, type: "subscription_sharing_usage_limit_exceeded" });
    expect(watch.answered).not.toHaveBeenCalled();
  });

  it("treats a refusal as a blocked answer", async () => {
    const { fetch } = server({ output: [{ type: "message", role: "assistant", content: [{ type: "refusal", refusal: "no" }] }] });
    await expect(setup({}, fetch).answer(REQUEST)).rejects.toMatchObject({ kind: "blocked" });
  });

  it("asks once more after a first answer with neither words nor a call", async () => {
    const { fetch } = server({ output: [REASONING] }, { output: [message("Halo!")] });
    expect(await setup({}, fetch).answer(REQUEST)).toMatchObject({ text: "Halo!", requests: 2 });
  });
});
