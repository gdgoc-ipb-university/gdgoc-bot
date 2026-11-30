import { describe, expect, it, vi } from "vitest";
import { GEMINI_API, MAX_OUTPUT_TOKENS, ModelError, createGemini, type GeminiOptions } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";

const KEY = "test-gemini-key";
const REQUEST: ModelRequest = {
  system: "Kamu Gogo.",
  turns: [
    { role: "user", text: "<pesan>\nHalo\n</pesan>" },
    { role: "model", text: "Hai!" },
    { role: "user", text: "<pesan>\nKapan final Tech League?\n</pesan>" },
  ],
};

function setup(status: number, body: unknown, options: Partial<GeminiOptions> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  return { model: createGemini({ apiKey: KEY, model: "gemini-3.5-flash-lite", thinkingLevel: "low", fetch, ...options }), calls };
}

const answer = (parts: unknown[], extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: "model", parts }, finishReason: "STOP", ...extra }],
  usageMetadata: { promptTokenCount: 2100, candidatesTokenCount: 40, thoughtsTokenCount: 310, totalTokenCount: 2450 },
  modelVersion: "gemini-3.5-flash-lite",
});

async function failure(promise: Promise<unknown>): Promise<ModelError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ModelError)) throw new Error(`expected a ModelError, got ${String(error)}`);
  expect(error.message).not.toContain(KEY);
  expect(error.message).not.toContain("Tech League");
  return error;
}

describe("createGemini", () => {
  it("posts the instructions and the turns with the key in a header", async () => {
    const { model, calls } = setup(200, answer([{ text: "Final daring 17 Januari 2027." }]));
    await model.answer(REQUEST);
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [(typeof calls)[number]];
    expect(url).toBe(`${GEMINI_API}/models/gemini-3.5-flash-lite:generateContent`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "x-goog-api-key": KEY, "Content-Type": "application/json" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({
      systemInstruction: { parts: [{ text: "Kamu Gogo." }] },
      contents: [
        { role: "user", parts: [{ text: "<pesan>\nHalo\n</pesan>" }] },
        { role: "model", parts: [{ text: "Hai!" }] },
        { role: "user", parts: [{ text: "<pesan>\nKapan final Tech League?\n</pesan>" }] },
      ],
      generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS, thinkingConfig: { thinkingLevel: "low" } },
    });
    expect(url).not.toContain(KEY);
  });

  it("leaves the thinking level to the model when none is set, or at auto (#154)", async () => {
    for (const thinkingLevel of [undefined, "auto" as const]) {
      const { model, calls } = setup(200, answer([{ text: "Hai!" }]), { thinkingLevel });
      await model.answer(REQUEST);
      expect(JSON.parse(calls[0]?.init.body as string)).toMatchObject({ generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS } });
      expect(calls[0]?.init.body).not.toContain("thinkingConfig");
    }
  });

  it("returns the answer's text without thoughts, and its usage", async () => {
    const { model } = setup(200, answer([{ text: "mikir dulu", thought: true }, { text: "Final daring " }, { text: "17 Januari 2027. " }]));
    expect(await model.answer(REQUEST)).toEqual({
      text: "Final daring 17 Januari 2027.",
      finishReason: "STOP",
      promptTokens: 2100,
      answerTokens: 40,
      thoughtTokens: 310,
      model: "gemini-3.5-flash-lite",
    });
  });

  it("keeps an answer that was cut, saying so", async () => {
    const { model } = setup(200, answer([{ text: "Final daring" }], { finishReason: "MAX_TOKENS" }));
    expect(await model.answer(REQUEST)).toMatchObject({ text: "Final daring", finishReason: "MAX_TOKENS" });
  });

  describe("quota", () => {
    const exhausted = (quotaId: string, retryDelay = "41.5s") => ({
      error: {
        code: 429,
        message: "You exceeded your current quota. Tech League.",
        status: "RESOURCE_EXHAUSTED",
        details: [
          { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generate_content_free_tier_requests", quotaId }] },
          { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay },
        ],
      },
    });

    it("says how long to wait for a per-minute quota", async () => {
      const error = await failure(setup(429, exhausted("GenerateRequestsPerMinutePerProjectPerModel-FreeTier")).model.answer(REQUEST));
      expect(error).toMatchObject({ kind: "quota", status: 429, retryAfterMs: 41_500, daily: false });
      expect(error.message).toBe("gemini answered 429 RESOURCE_EXHAUSTED");
    });

    it("says when the day's quota is spent", async () => {
      const error = await failure(setup(429, exhausted("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "3600s")).model.answer(REQUEST));
      expect(error).toMatchObject({ kind: "quota", retryAfterMs: 3_600_000, daily: true });
    });

    it("handles a 429 without details", async () => {
      expect(await failure(setup(429, "Too Many Requests").model.answer(REQUEST))).toMatchObject({
        kind: "quota",
        retryAfterMs: undefined,
        daily: false,
      });
    });
  });

  it.each([
    [400, { error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }, "unauthorized"],
    [403, { error: { code: 403, status: "PERMISSION_DENIED" } }, "unauthorized"],
    [404, { error: { code: 404, status: "NOT_FOUND" } }, "request"],
    [400, { error: { code: 400, status: "INVALID_ARGUMENT" } }, "request"],
    [500, { error: { code: 500, status: "INTERNAL" } }, "unavailable"],
    [503, "<html>overloaded</html>", "unavailable"],
  ])("maps %i to %s", async (status, body, kind) => {
    const error = await failure(setup(status, body).model.answer(REQUEST));
    expect(error).toMatchObject({ kind, status });
  });

  it.each([
    ["a blocked question", { promptFeedback: { blockReason: "SAFETY" } }, "blocked"],
    ["a blocked answer", answer([], { finishReason: "SAFETY" }), "blocked"],
    ["an answer without text", answer([], { finishReason: "MAX_TOKENS" }), "invalid"],
    ["no candidate", { candidates: [] }, "invalid"],
    ["an array", [], "invalid"],
    ["something other than JSON", "<html>", "invalid"],
  ])("refuses %s", async (_, body, kind) => {
    expect(await failure(setup(200, body).model.answer(REQUEST))).toMatchObject({ kind });
  });

  it("tells a network failure from a timeout", async () => {
    const offline = createGemini({ apiKey: KEY, model: "m", fetch: () => Promise.reject(new TypeError("fetch failed")) });
    expect(await failure(offline.answer(REQUEST))).toMatchObject({ kind: "network" });

    const slow = createGemini({
      apiKey: KEY,
      model: "m",
      timeoutMs: 10,
      fetch: (_, init) =>
        new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    });
    expect(await failure(slow.answer(REQUEST))).toMatchObject({ kind: "timeout" });
  });
});
