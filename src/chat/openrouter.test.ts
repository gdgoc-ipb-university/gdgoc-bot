import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_OUTPUT_TOKENS, ModelError } from "./gemini.ts";
import { OPENROUTER_API, createExosAI, createOpenRouter, freeRequestsLeft, type OpenRouterOptions } from "./openrouter.ts";
import type { ModelRequest } from "./prompt.ts";
import { createChatModel } from "./start.ts";
import { TOOL_SPECS } from "./tools.ts";
import { MAX_ROUNDS } from "./turn.ts";

const KEY = "test-openrouter-key";
const MODELS = ["google/gemma-4-31b-it:free", "openrouter/free"];
const NOW = Date.parse("2026-11-13T05:00:00Z");
const REQUEST: ModelRequest = {
  system: "Kamu Gogo.",
  turns: [
    { role: "user", text: "<pesan>\nHalo\n</pesan>" },
    { role: "model", text: "Hai!" },
    { role: "user", text: "<pesan>\nKapan final Tech League?\n</pesan>" },
  ],
};

function setup(status: number, body: unknown, options: Partial<OpenRouterOptions> & { headers?: Record<string, string> } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: options.headers });
  });
  return { model: createOpenRouter({ apiKey: KEY, models: MODELS, thinkingLevel: "low", fetch, now: () => NOW, ...options }), calls };
}

const answer = (content: unknown, extra: Record<string, unknown> = {}) => ({
  id: "gen-1",
  model: "google/gemma-4-31b-it:free",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop", ...extra }],
  usage: { prompt_tokens: 2100, completion_tokens: 350, total_tokens: 2450, completion_tokens_details: { reasoning_tokens: 310 } },
});

async function failure(promise: Promise<unknown>): Promise<ModelError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ModelError)) throw new Error(`expected a ModelError, got ${String(error)}`);
  expect(error.message).toMatch(/^openrouter /);
  for (const secret of [KEY, "Tech League", "budi"]) expect(error.message).not.toContain(secret);
  return error;
}

describe("createOpenRouter", () => {
  it("posts the free models in order, the turns as chat messages and the reasoning effort", async () => {
    const { model, calls } = setup(200, answer("Final daring 17 Januari 2027."));
    await model.answer({ ...REQUEST, turns: REQUEST.turns.map((turn) => ({ ...turn, images: [{ mediaType: "image/png", data: "AA==" }] })) });
    const [{ url, init }] = calls as [(typeof calls)[number]];
    expect(url).toBe(`${OPENROUTER_API}/chat/completions`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://www.gdgocipb.com",
      "X-Title": "Gogo · GDGoC IPB",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      models: MODELS,
      messages: [
        { role: "system", content: "Kamu Gogo." },
        { role: "user", content: "<pesan>\nHalo\n</pesan>" },
        { role: "assistant", content: "Hai!" },
        { role: "user", content: "<pesan>\nKapan final Tech League?\n</pesan>" },
      ],
      max_tokens: MAX_OUTPUT_TOKENS,
      reasoning: { effort: "low", exclude: true },
    });
    expect(url).not.toContain(KEY);
  });

  it("leaves the reasoning to each model when no level is set, or at auto (#154)", async () => {
    for (const thinkingLevel of [undefined, "auto" as const]) {
      const { model, calls } = setup(200, answer("Hai!"), { thinkingLevel });
      await model.answer(REQUEST);
      expect(calls[0]?.init.body).not.toContain("reasoning");
    }
  });

  it("returns the text, the model that answered and the tokens, reasoning apart", async () => {
    const { model } = setup(200, answer("  Final daring 17 Januari 2027.  "));
    expect(await model.answer(REQUEST)).toEqual({
      text: "Final daring 17 Januari 2027.",
      finishReason: "STOP",
      promptTokens: 2100,
      answerTokens: 40,
      thoughtTokens: 310,
      model: "google/gemma-4-31b-it:free",
    });
  });

  it("reads a cut answer as Gemini's, so the chat marks it", async () => {
    const { model } = setup(200, answer("Final daring", { finish_reason: "length" }));
    expect(await model.answer(REQUEST)).toMatchObject({ text: "Final daring", finishReason: "MAX_TOKENS" });
  });

  describe("errors", () => {
    const error = (code: number, message: string, metadata?: Record<string, unknown>) => ({ error: { code, message, metadata } });

    it("rests until the next free day on the daily limit, and for the delay given on a minute's", async () => {
      const reset = String(NOW + 40_000);
      const limited = (limit: string, resetAt: string) => ({ headers: { "X-RateLimit-Limit": limit, "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": resetAt } });
      const tomorrow = String(Date.parse("2026-11-14T00:00:00Z"));
      // The same message for both limits: the day's is told by its limit and its reset.
      const daily = await failure(setup(429, error(429, "Rate limit exceeded", { error_type: "rate_limit_exceeded" }), limited("50", tomorrow)).model.answer(REQUEST));
      expect(daily).toMatchObject({ kind: "quota", status: 429, daily: true, retryAfterMs: 19 * 60 * 60_000 });
      const minute = await failure(setup(429, error(429, "Rate limit exceeded", { error_type: "rate_limit_exceeded" }), limited("20", reset)).model.answer(REQUEST));
      expect(minute).toMatchObject({ kind: "quota", daily: false, retryAfterMs: 40_000 });
      const inSeconds = await failure(setup(429, error(429, "Rate limit exceeded"), limited("20", String((NOW + 30_000) / 1000))).model.answer(REQUEST));
      expect(inSeconds).toMatchObject({ daily: false, retryAfterMs: 30_000 });
      const said = await failure(setup(429, error(429, "Rate limit exceeded: free-models-per-day")).model.answer(REQUEST));
      expect(said).toMatchObject({ daily: true });
    });

    it("rests briefly, not for the day, when the provider's shared free pool is full", async () => {
      // As the live eval met it on Gemma: no rate-limit headers, the provider named as the source.
      const pool = error(429, "Provider returned error", { limit_source: "upstream_provider_shared_pool", provider_name: "Google AI Studio", raw: "budi temporarily rate-limited upstream" });
      expect(await failure(setup(429, pool).model.answer(REQUEST))).toMatchObject({ kind: "quota", daily: false, retryAfterMs: undefined });
      // Even with a far reset, the provider's limit says nothing of the account's day.
      const far = { headers: { "X-RateLimit-Reset": String(NOW + 60 * 60_000) } };
      expect(await failure(setup(429, pool, far).model.answer(REQUEST))).toMatchObject({ daily: false });
      const upstream = await failure(setup(429, error(429, "budi is temporarily rate-limited upstream"), { headers: { "Retry-After": "12" } }).model.answer(REQUEST));
      expect(upstream).toMatchObject({ kind: "quota", daily: false, retryAfterMs: 12_000 });
    });

    it.each([
      [401, "No auth credentials found", {}, "unauthorized"],
      [403, "Your input was flagged", { reasons: ["harassment"], flagged_input: "budi …" }, "blocked"],
      [403, "Key disabled", {}, "unauthorized"],
      [402, "Insufficient credits", {}, "quota"],
      [408, "Request timed out", {}, "timeout"],
      [502, "Model is down", {}, "unavailable"],
      [503, "No endpoints found matching your data policy", {}, "unavailable"],
      [400, "Context length exceeded", {}, "request"],
    ] as const)("maps %i (%s) to %s", async (status, message, metadata, kind) => {
      expect(await failure(setup(status, error(status, message, metadata)).model.answer(REQUEST))).toMatchObject({ kind, status });
    });

    it("finds an error inside a 200, on the response or its choice", async () => {
      expect(await failure(setup(200, error(502, "Provider returned error")).model.answer(REQUEST))).toMatchObject({ kind: "unavailable", status: 502 });
      const choice = { ...answer(null), choices: [{ index: 0, message: { content: null }, finish_reason: "error", error: { code: 429, message: "rate limited" } }] };
      expect(await failure(setup(200, choice).model.answer(REQUEST))).toMatchObject({ kind: "quota" });
    });

    it.each([
      ["an answer filtered by the provider", answer(null, { finish_reason: "content_filter" }), "blocked"],
      ["an answer whose reasoning used every token", answer("", { finish_reason: "length" }), "invalid"],
      ["no choices", { model: "x", choices: [] }, "invalid"],
      ["something else than JSON", "<html>bad gateway</html>", "invalid"],
    ])("calls %s what it is", async (_, body, kind) => {
      expect(await failure(setup(200, body).model.answer(REQUEST))).toMatchObject({ kind });
    });

    it("tells a timeout from a network failure", async () => {
      const slow = createOpenRouter({ apiKey: KEY, models: MODELS, timeoutMs: 5, fetch: (_, init) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted")))) });
      expect(await failure(slow.answer(REQUEST))).toMatchObject({ kind: "timeout" });
      const down = createOpenRouter({ apiKey: KEY, models: MODELS, fetch: () => Promise.reject(new Error("ECONNREFUSED")) });
      expect(await failure(down.answer(REQUEST))).toMatchObject({ kind: "network" });
    });
  });
});

describe("ExosAI", () => {
  afterEach(() => vi.unstubAllGlobals());

  const call = (id: string, name: string, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
  const round = (...calls: unknown[]) => answer(null, { finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: calls } });

  it("sends images before text, pinned model and only Gogo's functions, returning no reasoning or arbitrary fields", async () => {
    const message = { role: "assistant", reasoning: "private", reasoning_content: "private", content: "<think>private\nthoughts</think>\nHai!" };
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ ...answer(null, { message }), model: "untrusted" }));
    vi.stubGlobal("fetch", fetch);
    const model = createChatModel({ provider: "exosai", apiKey: KEY, models: ["paid", ...MODELS], thinkingLevel: "high" });
    const result = await model.answer({
      ...REQUEST,
      noteTool: true,
      webTools: true,
      turns: [...REQUEST.turns, { role: "user", text: "Halo!", images: [{ mediaType: "image/png", data: "AA==" }, { mediaType: "image/webp", data: "AQ==" }] }],
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.exosai.tech/v1/chat/completions");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "deepseek-v4.1-flash:free",
      messages: [
        { role: "system", content: REQUEST.system },
        { role: "user", content: REQUEST.turns[0]?.text },
        { role: "assistant", content: "Hai!" },
        { role: "user", content: REQUEST.turns[2]?.text },
        { role: "user", content: [
          { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
          { type: "image_url", image_url: { url: "data:image/webp;base64,AQ==" } },
          { type: "text", text: "Halo!" },
        ] },
      ],
      tools: TOOL_SPECS.map(({ name, description, input_schema }) => ({ type: "function", function: { name, description, parameters: input_schema } })),
      max_tokens: MAX_OUTPUT_TOKENS,
    });
    expect(model.searchesWeb?.()).toBe(false);
    expect(result).toEqual({ text: "Hai!", model: "deepseek-v4.1-flash:free", finishReason: "STOP", promptTokens: 2100, answerTokens: 40, thoughtTokens: 310 });
  });

  it("replays each assistant call and its reasoning only inside this turn, with ordered results and total usage", async () => {
    const first = { role: "assistant", content: null, reasoning_content: "opaque-1", tool_calls: [call("a", "read_site", { topic: "events" }), call("b", "update_note", { note: "Web" })] };
    const second = { role: "assistant", content: "", reasoning_content: "opaque-2", tool_calls: [call("c", "send_message", { content: "Hari Minggu.", reply_to: null })] };
    const responses = [first, second].map((message) => answer(null, { finish_reason: "tool_calls", message }));
    const bodies: { messages: unknown[] }[] = [];
    const send = vi.fn(async () => ({ content: "sent" }));
    const model = createExosAI({
      apiKey: KEY,
      fetch: async (_, init) => {
        bodies.push(JSON.parse(init.body as string) as { messages: unknown[] });
        return Response.json(responses.shift() ?? round(call("d", "finish_turn")));
      },
    });
    const actions = { send, site: async () => ({ content: "Minggu" }), react: async () => ({ content: "ok" }), finish: () => ({ content: "done", end: true }) };
    const result = await model.answer({ ...REQUEST, noteTool: true }, { actions });
    expect(send).toHaveBeenCalledWith({ content: "Hari Minggu." }, expect.any(AbortSignal));
    expect(bodies).toHaveLength(3);
    expect(bodies[2]?.messages.slice(-5)).toEqual([
      first,
      { role: "tool", tool_call_id: "a", content: "Minggu" },
      { role: "tool", tool_call_id: "b", content: expect.stringContaining("Catatan disimpan") as unknown },
      second,
      { role: "tool", tool_call_id: "c", content: "sent" },
    ]);
    expect(result).toMatchObject({ text: "", finished: true, note: "Web", requests: 3, promptTokens: 6300, answerTokens: 120, thoughtTokens: 930 });
    expect(JSON.stringify(result)).not.toContain("opaque");
    await model.answer(REQUEST);
    expect(bodies[3]?.messages).toEqual(bodies[0]?.messages);
  });

  it("omits tools on triage and never executes a stray call", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json(round(call("x", "finish_turn"))));
    await expect(createExosAI({ apiKey: KEY, fetch }).answer({ ...REQUEST, brief: true })).rejects.toMatchObject({ kind: "invalid" });
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).not.toHaveProperty("tools");
  });

  it("continues without inventing reasoning when none was returned and accepts an empty stop after delivery", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json(round(call("a", "send_message", { content: "Hai!" }))))
      .mockResolvedValueOnce(Response.json(answer(null)));
    const actions = { send: async () => ({ content: "sent" }), react: async () => ({ content: "ok" }), finish: () => ({ content: "done", end: true }) };
    const result = await createExosAI({ apiKey: KEY, fetch }).answer(REQUEST, { actions });
    expect(result).toMatchObject({ text: "", requests: 2, finishReason: "STOP" });
    expect(fetch.mock.calls[1]![1].body).not.toContain("reasoning_content");
  });

  it("bounds repeated calls and charges every round to the same rolling minute, even across turns", async () => {
    let now = NOW;
    const fetch = vi.fn(async () => Response.json(round(call("a", "read_site", { topic: "events" }))));
    const model = createExosAI({ apiKey: KEY, fetch, now: () => now });
    for (let i = 0; i < Math.floor(50 / MAX_ROUNDS); i++) await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "timeout" });
    await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "quota", daily: false, retryAfterMs: 60_000 });
    expect(fetch).toHaveBeenCalledTimes(50);
    now += 60_000;
    await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "timeout" });
    expect(fetch).toHaveBeenCalledTimes(50 + MAX_ROUNDS);
  });

  it.each([null, "", "<think>private", "<think>private</think>"])("rejects reasoning without an answer (%s)", async (content) => {
    const body = answer(null, { message: { content, reasoning_content: "private" }, finish_reason: "private" });
    const model = createExosAI({ apiKey: KEY, fetch: async () => Response.json(body) });
    const result = model.answer(REQUEST);
    await expect(result).rejects.toMatchObject({ kind: "invalid" });
    await expect(result).rejects.toThrow(/^exosai (?!.*private)/);
  });

  it.each([
    ["rate_limit_error", "12", false, 12_000],
    ["rate_limit_error", new Date(NOW + 30_000).toUTCString(), false, 30_000],
    ["model_daily_quota_exceeded", "3600", true, 3_600_000],
  ] as const)("reads %s and Retry-After %s without OpenRouter's heuristics", async (code, delay, daily, retryAfterMs) => {
    const headers = { "Retry-After": delay, "X-RateLimit-Limit": "50" };
    const fetch = vi.fn(async () => Response.json({ error: { code, message: `daily ${KEY} Tech League` } }, { status: 429, headers }));
    const model = createExosAI({ apiKey: KEY, fetch, now: () => NOW });
    await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "quota", status: 429, message: "exosai answered 429", retryAfterMs, daily });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([400, 429])("blocks just this request for a %i content policy rejection, without retrying or exposing the reason", async (status) => {
    const body = { error: { code: "content_policy_violation", message: `Tech League ${KEY}` } };
    const fetch = vi.fn(async () => Response.json(body, { status, headers: { "Retry-After": "60" } }));
    const model = createExosAI({ apiKey: KEY, fetch });
    await expect(model.answer(REQUEST)).rejects.toMatchObject({ kind: "blocked", status, daily: false, retryAfterMs: undefined, message: `exosai answered ${status}` });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not retain a fetch error quoting credentials and distinguishes a timeout", async () => {
    const down = createExosAI({ apiKey: KEY, fetch: () => Promise.reject(new Error(`Bearer ${KEY} Tech League`)) });
    await expect(down.answer(REQUEST)).rejects.toMatchObject({ kind: "network", message: "exosai could not be reached", cause: undefined });
    const slow = createExosAI({
      apiKey: KEY,
      timeoutMs: 5,
      fetch: (_, init) => {
        const { promise, reject } = Promise.withResolvers<Response>();
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        return promise;
      },
    });
    await expect(slow.answer(REQUEST)).rejects.toMatchObject({ kind: "timeout", message: "exosai did not answer within 5 ms" });
  });
});

describe("createChatModel", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["openrouter", ["openrouter/free"], `${OPENROUTER_API}/chat/completions`],
    ["gemini", ["gemini-3.5-flash-lite"], "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"],
  ] as const)("asks %s's API", async (provider, models, url) => {
    const fetch = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetch);
    await createChatModel({ provider, apiKey: KEY, models, thinkingLevel: "low" })
      .answer(REQUEST)
      .catch(() => undefined);
    expect(fetch).toHaveBeenCalledWith(url, expect.anything());
  });
});

describe("freeRequestsLeft", () => {
  it("reads the free requests left today from the key, without spending one", async () => {
    const fetch = vi.fn(async () => Response.json({ data: { is_free_tier: true, free_model_daily_requests: { used: 12, limit: 50, remaining: 38 } } }));
    expect(await freeRequestsLeft(KEY, fetch)).toBe(38);
    expect(fetch).toHaveBeenCalledWith(`${OPENROUTER_API}/key`, expect.objectContaining({ headers: { Authorization: `Bearer ${KEY}` } }));
  });

  it("says nothing when OpenRouter doesn't", async () => {
    expect(await freeRequestsLeft(KEY, async () => Response.json({ data: {} }))).toBeUndefined();
    expect(await freeRequestsLeft(KEY, async () => Response.json({ error: { code: 401 } }, { status: 401 }))).toBeUndefined();
    expect(await freeRequestsLeft(KEY, () => Promise.reject(new Error("offline")))).toBeUndefined();
  });
});
