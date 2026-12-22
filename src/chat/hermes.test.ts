import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { ALERT_COOLDOWN_MS, createChatAlerts } from "./alerts.ts";
import { BRIDGE_PATH, IMAGE_PATH, TURN_ID_PREFIX, createBridge, type Bridge } from "./bridge.ts";
import { ModelError, type AnswerOptions, type ChatModel, type ModelAnswer } from "./gemini.ts";
import { HERMES_REST_MS, createHermes, failureReason, type HermesOptions } from "./hermes.ts";
import type { ModelRequest } from "./prompt.ts";
import type { ImageActions, MadeImage, TurnActions } from "./tools.ts";

const SECRET = "a-fixed-loopback-secret-of-at-least-32-chars";
const URL_ = "http://127.0.0.1:8642";
const REQUEST: ModelRequest = {
  system: "Kamu Gogo.",
  turns: [
    { role: "user", text: "<pesan>\nHalo\n</pesan>" },
    { role: "model", text: "Hai!" },
    { role: "user", text: "<pesan>\nKapan final Tech League?\n</pesan>" },
  ],
};
const EXOSAI: ModelAnswer = { text: "Dari ExosAI.", finishReason: "STOP", promptTokens: 1, answerTokens: 1, thoughtTokens: undefined, model: "deepseek-v4.1-flash:free" };

let bridge: Bridge | undefined;
let port = 0;
let clock = Date.parse("2026-12-17T05:00:00Z");
const lines: string[] = [];

afterEach(async () => {
  await bridge?.close();
  bridge = undefined;
  lines.length = 0;
});

/** What the fake Hermes does on each poll of a run: call tools as the plugin would, then answer with a status. */
type Script = (run: { sessionId: string; poll: number; tool: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>> }) => Promise<Record<string, unknown>>;

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
  auth: string | null;
}

async function setup(script: Script, create: (body: Record<string, unknown>) => Response | Promise<Response> = () => Response.json({ run_id: "run_1", status: "started" }, { status: 202 }), extra: Partial<HermesOptions> = {}) {
  bridge = createBridge({ secret: SECRET, log: createLogger({ level: "error", write: () => undefined }) });
  port = await bridge.listen(0);
  const calls: Call[] = [];
  const runs = new Map<string, { sessionId: string; polls: number }>();
  let created = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice(URL_.length);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, path, body, auth: new Headers(init.headers).get("authorization") });
    if (method === "POST" && path === "/v1/runs") {
      const response = await create(body ?? {});
      if (response.status === 202) runs.set(`run_${++created}`, { sessionId: String(body?.session_id), polls: 0 });
      return response;
    }
    const polled = /^\/v1\/runs\/([^/]+)$/.exec(path);
    if (method === "GET" && polled) {
      const run = runs.get(polled[1] ?? "");
      if (!run) return Response.json({ error: "run_not_found" }, { status: 404 });
      const tool = async (name: string, args: Record<string, unknown> = {}) => {
        const response = await globalThis.fetch(`http://127.0.0.1:${port}${BRIDGE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
          body: JSON.stringify({ session_id: run.sessionId, tool: name, args }),
        });
        return (await response.json()) as Record<string, unknown>;
      };
      return Response.json({ object: "hermes.run", run_id: polled[1], ...(await script({ sessionId: run.sessionId, poll: ++run.polls, tool })) });
    }
    if (method === "POST" && path.endsWith("/stop")) return Response.json({ status: "stopping" });
    if (method === "DELETE" && path.startsWith("/api/sessions/")) return Response.json({ object: "hermes.session.deleted", deleted: true });
    return Response.json({}, { status: 404 });
  });
  const fallback = { answer: vi.fn<ChatModel["answer"]>(async () => ({ ...EXOSAI })) };
  const model = createHermes({ url: URL_, apiKey: "hermes-key", bridge, fallback, log: createLogger({ level: "debug", write: (line) => void lines.push(line) }), fetch, now: () => clock, pollMs: 1, ...extra });
  return { model, calls, fallback };
}

function actions(sent: string[] = []): TurnActions {
  return {
    send: vi.fn<TurnActions["send"]>(async ({ content }) => {
      sent.push(content);
      return { content: "Terkirim." };
    }),
    react: vi.fn(async () => ({ content: "Direaksi." })),
    finish: vi.fn(() => ({ content: "Giliran selesai.", end: true })),
  };
}

const completed = (output = "", extra: Record<string, unknown> = {}) => ({ status: "completed", output, usage: { input_tokens: 1200, output_tokens: 80, total_tokens: 1280, cache_read_tokens: 900 }, runtime: { provider: "google", model: "gemini-4-neon" }, ...extra });

describe("the hermes provider (#236)", () => {
  it("runs the turn on /v1/runs with the turn id as its session, the history, and the current message", async () => {
    const { model, calls, fallback } = await setup(async () => completed("Final Tech League tanggal 20."));
    const answer = await model.answer(REQUEST, { actions: actions() });
    await model.settled();
    expect(answer).toMatchObject({ text: "Final Tech League tanggal 20.", model: "gemini-4-neon", promptTokens: 1200, answerTokens: 80, cacheReadTokens: 900 });
    expect(answer.fallback).toBeUndefined();
    expect(fallback.answer).not.toHaveBeenCalled();
    const [create] = calls;
    expect(create).toMatchObject({ method: "POST", path: "/v1/runs", auth: "Bearer hermes-key" });
    const sessionId = String(create?.body?.session_id);
    expect(sessionId).toMatch(new RegExp(`^${TURN_ID_PREFIX}[0-9a-f]{32}$`));
    expect(create?.body).toEqual({
      session_id: sessionId,
      instructions: "Kamu Gogo.",
      conversation_history: [
        { role: "user", content: "<pesan>\nHalo\n</pesan>" },
        { role: "assistant", content: "Hai!" },
      ],
      input: "<pesan>\nKapan final Tech League?\n</pesan>",
    });
    // The session goes once the run is over; a finished run isn't stopped.
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: `/api/sessions/${sessionId}` });
    expect(calls.some((call) => call.path.endsWith("/stop"))).toBe(false);
  });

  it("sends the current message's images in the input", async () => {
    const { model, calls } = await setup(async () => completed("Itu kucing."));
    const turns = [{ role: "user" as const, text: "ini apa", images: [{ mediaType: "image/png" as const, data: "iVBORw0KGgo=" }] }];
    await model.answer({ system: "Kamu Gogo.", turns }, { actions: actions() });
    expect(calls[0]?.body?.input).toEqual([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }, { type: "text", text: "ini apa" }] }]);
    expect(calls[0]?.body?.conversation_history).toEqual([]);
  });

  it("runs the plugin's calls with the turn's own actions, and closes the capability after the turn", async () => {
    const sent: string[] = [];
    let sessionId = "";
    const { model } = await setup(async (run) => {
      sessionId = run.sessionId;
      expect(await run.tool("send_message", { content: "Tanggal 20 ya." })).toEqual({ content: "Terkirim.", error: false });
      expect(await run.tool("finish_turn")).toMatchObject({ error: false });
      return completed("Done.");
    });
    const answer = await model.answer({ ...REQUEST, noteTool: true }, { actions: actions(sent) });
    expect(sent).toEqual(["Tanggal 20 ya."]);
    // The run's closing words after finish_turn are not for anyone.
    expect(answer).toMatchObject({ text: "", finished: true });
    const after = await globalThis.fetch(`http://127.0.0.1:${port}${BRIDGE_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
      body: JSON.stringify({ session_id: sessionId, tool: "send_message", args: { content: "lagi" } }),
    }).then((response) => response.json() as Promise<Record<string, unknown>>);
    expect(after.error).toBe("unknown_turn");
    expect(sent).toHaveLength(1);
  });

  it("returns the note the model wrote", async () => {
    const { model } = await setup(async (run) => {
      await run.tool("update_note", { note: "Suka Go." });
      return completed("Siap, dicatat.");
    });
    expect(await model.answer({ ...REQUEST, noteTool: true }, { actions: actions() })).toMatchObject({ note: "Suka Go.", text: "Siap, dicatat." });
  });
});

describe("the hermes provider's fallback to ExosAI (#236)", () => {
  const options = (): AnswerOptions => ({ actions: actions() });

  it("answers through ExosAI when Hermes is busy, without resting it", async () => {
    const { model, calls, fallback } = await setup(async () => completed("x"), () => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429, headers: { "retry-after": "1" } }));
    const answering = options();
    expect(await model.answer(REQUEST, answering)).toEqual({ ...EXOSAI, fallback: "busy" });
    // The same request and the same actions.
    expect(fallback.answer).toHaveBeenCalledWith(REQUEST, answering);
    await model.answer(REQUEST, options());
    await model.settled();
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(2);
    // No run, so no session to delete.
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(lines.join("")).toMatch(/"msg":"hermes did not answer, so exosai answers","reason":"busy"/);
  });

  it("answers through ExosAI when Hermes can't be reached", async () => {
    const { model } = await setup(async () => completed("x"), () => {
      throw new TypeError("fetch failed");
    });
    expect((await model.answer(REQUEST, options())).fallback).toBe("unreachable");
  });

  it.each([
    ["signin", "Error code: HTTP 401: invalid_grant, reconnect the Google AI Ultra plan"],
    ["plan", "This Google Account doesn't have an active Google AI Ultra plan. Upgrade to Google AI Ultra or switch to a Gemini API key."],
    ["billing", "HTTP 400: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."],
    ["quota", "HTTP 429: monthly quota allowance reached"],
  ] as const)("after a failed run (%s) answers through ExosAI and rests Hermes, then tries it again", async (reason, error) => {
    const { model, calls, fallback } = await setup(async () => ({ status: "failed", error, output: error }));
    expect((await model.answer(REQUEST, options())).fallback).toBe(reason);
    // Straight to ExosAI while Hermes rests.
    clock += HERMES_REST_MS - 1;
    expect((await model.answer(REQUEST, options())).fallback).toBe(reason);
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(1);
    clock += 1;
    await model.answer(REQUEST, options());
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(2);
    expect(fallback.answer).toHaveBeenCalledTimes(3);
    // The reason is logged, never Hermes's text.
    expect(lines.join("")).not.toMatch(/invalid_grant|monthly|Google Account|credit balance/);
  });

  it("rests Hermes when its API server refuses the key", async () => {
    const { model } = await setup(async () => completed("x"), () => Response.json({ error: { code: "gateway_auth_failed" } }, { status: 401 }));
    expect((await model.answer(REQUEST, options())).fallback).toBe("rejected");
  });

  it("answers through ExosAI when a run fails otherwise, without resting Hermes", async () => {
    const { model, calls } = await setup(async () => ({ status: "failed", error: "Provider returned an empty response" }));
    expect((await model.answer(REQUEST, options())).fallback).toBe("failed");
    await model.answer(REQUEST, options());
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(2);
  });

  it("stops a run that said nothing in time, deletes its session, and answers through ExosAI", async () => {
    const { model, calls } = await setup(async () => ({ status: "running" }), undefined, { silentMs: 0 });
    expect((await model.answer(REQUEST, options())).fallback).toBe("timeout");
    await model.settled();
    expect(calls.map(({ method, path }) => `${method} ${path}`).slice(-2)).toEqual(["POST /v1/runs/run_1/stop", expect.stringMatching(/^DELETE \/api\/sessions\/gogo-turn-/) as string]);
  });

  it("never answers again on ExosAI once Hermes said something", async () => {
    const sent: string[] = [];
    const { model, fallback } = await setup(async (run) => {
      if (run.poll === 1) await run.tool("send_message", { content: "Sebentar ya." });
      return { status: "failed", error: "HTTP 429: quota" };
    });
    const error = await model.answer(REQUEST, { actions: actions(sent) }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ModelError);
    expect(error).toMatchObject({ provider: "hermes", kind: "unavailable" });
    expect(sent).toEqual(["Sebentar ya."]);
    expect(fallback.answer).not.toHaveBeenCalled();
  });

  it("keeps what Hermes said when its turn runs out of time, without ExosAI", async () => {
    const { model, fallback } = await setup(async (run) => {
      if (run.poll === 1) await run.tool("send_message", { content: "Sebentar ya." });
      return { status: "running" };
    }, undefined, { budgetMs: 50 });
    await expect(model.answer(REQUEST, options())).rejects.toMatchObject({ provider: "hermes", kind: "timeout" });
    expect(fallback.answer).not.toHaveBeenCalled();
  });

  it("lets a finished run go only once its image is back, and never falls back while it's being made (#251)", async () => {
    const posted: MadeImage[] = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const image: ImageActions = {
      reserve: async ({ prompt, aspect }) => ({ prompt, aspect, reference: undefined, settle: () => undefined }),
      post: async (made) => (posted.push(made), { content: "Gambar terkirim." }),
    };
    let grant = "";
    const { model, calls, fallback } = await setup(async (run) => {
      if (run.poll === 1) {
        grant = ((await run.tool("generate_image", { prompt: "a cat" })).grant as { id: string }).id;
        // The model finished beside the image, as parallel calls can.
        await run.tool("finish_turn");
      }
      // Making it takes longer than the grace after a finish, and than Hermes's silence before a fallback.
      if (run.poll === 2) clock += 50_000;
      if (run.poll === 3) {
        const back = await globalThis.fetch(`http://127.0.0.1:${port}${IMAGE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
          body: JSON.stringify({ session_id: run.sessionId, grant, outcome: "image", image: png.toString("base64"), mime: "image/png" }),
        });
        expect(await back.json()).toEqual({ content: "Gambar terkirim.", error: false });
      }
      return run.poll < 4 ? { status: "running" } : completed("Done.");
    });
    const answer = await model.answer(REQUEST, { actions: { ...actions(), image } });
    expect(posted).toEqual([{ data: png, mediaType: "image/png" }]);
    expect(answer).toMatchObject({ finished: true });
    expect(fallback.answer).not.toHaveBeenCalled();
    expect(calls.some((call) => call.path.endsWith("/stop"))).toBe(false);
  });

  it("stops the run and answers nothing when the turn is superseded", async () => {
    const controller = new AbortController();
    const { model, calls, fallback } = await setup(async () => {
      controller.abort();
      return { status: "running" };
    });
    await expect(model.answer(REQUEST, { ...options(), signal: controller.signal })).rejects.toMatchObject({ kind: "timeout" });
    await model.settled();
    expect(fallback.answer).not.toHaveBeenCalled();
    expect(calls.some((call) => call.path === "/v1/runs/run_1/stop")).toBe(true);
  });

  it("tells the alerts of a failed sign-in only, and of each answer from Hermes, not ExosAI's", async () => {
    const watch = { failed: vi.fn(), answered: vi.fn() };
    let status: Record<string, unknown> = { status: "failed", error: "HTTP 401: invalid_grant" };
    let create = 429;
    const { model } = await setup(async () => status, () => (create === 429 ? Response.json({}, { status: 429 }) : Response.json({ run_id: "run_1" }, { status: 202 })), { watch });
    await model.answer(REQUEST, options());
    expect(watch.failed).not.toHaveBeenCalled();
    expect(watch.answered).not.toHaveBeenCalled();
    create = 202;
    await model.answer(REQUEST, options());
    expect(watch.failed).toHaveBeenCalledExactlyOnceWith({ kind: "key", status: undefined, type: "signin" });
    expect(watch.answered).not.toHaveBeenCalled();
    clock += HERMES_REST_MS;
    status = completed("Halo.");
    await model.answer(REQUEST, options());
    expect(watch.answered).toHaveBeenCalledOnce();
  });

  it("tells the alerts of a lost plan as its own incident, once per run that fails", async () => {
    const watch = { failed: vi.fn(), answered: vi.fn() };
    const { model } = await setup(async () => ({ status: "failed", error: "HTTP 403: {\"detail\":{\"code\":\"3p_delegated_access_policy_denied\"}}" }), undefined, { watch });
    expect((await model.answer(REQUEST, options())).fallback).toBe("plan");
    // Resting: no second run, so no second report.
    await model.answer(REQUEST, options());
    expect(watch.failed).toHaveBeenCalledExactlyOnceWith({ kind: "plan", status: undefined, type: "plan" });
  });

  it("posts one alert for a billing outage however long it lasts, then one that Hermes recovered (#291)", async () => {
    const posts: string[] = [];
    const watch = createChatAlerts({ provider: "hermes", post: async (content) => (posts.push(content), true), log: createLogger({ level: "error", write: () => undefined }), now: () => clock });
    let status: Record<string, unknown> = { status: "failed", error: "HTTP 400: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." };
    const { model, calls } = await setup(async () => status, undefined, { watch });

    expect(await model.answer(REQUEST, options())).toEqual({ ...EXOSAI, fallback: "billing" });
    await watch.settled();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("the credits ran out or a spend limit was reached");
    // Neither the provider's own words nor the member's.
    expect(posts[0]).not.toMatch(/credit balance is too low|Plans & Billing|Tech League/);

    // Resting: ExosAI answers, and Hermes isn't asked.
    clock += HERMES_REST_MS - 1;
    expect(await model.answer(REQUEST, options())).toEqual({ ...EXOSAI, fallback: "billing" });
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(1);

    // Asked again after the rest, and past the other providers' cooldown, it still fails: no second post.
    clock += ALERT_COOLDOWN_MS;
    expect((await model.answer(REQUEST, options())).fallback).toBe("billing");
    expect(calls.filter((call) => call.path === "/v1/runs")).toHaveLength(2);
    await watch.settled();
    expect(posts).toHaveLength(1);

    clock += HERMES_REST_MS;
    status = completed("Halo.");
    expect((await model.answer(REQUEST, options())).fallback).toBeUndefined();
    await model.answer(REQUEST, options());
    await watch.settled();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatch(/recovered: Hermes answered again at .+, after the billing problem\.$/);
  });

  it("passes ExosAI's own failure on", async () => {
    const { model, fallback } = await setup(async () => completed("x"), () => Response.json({}, { status: 429 }));
    fallback.answer.mockRejectedValueOnce(new ModelError("quota", "answered 429", { provider: "exosai", status: 429 }));
    await expect(model.answer(REQUEST, options())).rejects.toMatchObject({ provider: "exosai", kind: "quota" });
  });
});

describe("failureReason", () => {
  it("tells a lost sign-in and a spent quota from other failures, by Google's words", () => {
    expect(failureReason("HTTP 401: Request had invalid authentication credentials")).toBe("signin");
    expect(failureReason("invalid_dpop_proof")).toBe("signin");
    expect(failureReason("HTTP 403: The caller does not have permission")).toBe("signin");
    expect(failureReason("HTTP 429: RESOURCE_EXHAUSTED")).toBe("quota");
    expect(failureReason("Provider rate-limited: too many requests")).toBe("quota");
    expect(failureReason("HTTP 503: The model is overloaded")).toBe("failed");
    expect(failureReason("")).toBe("failed");
  });

  /** How Hermes 1.0.4 words a terminal rejection: its own copy, then the provider's summary. */
  const signedOut = (said: string) => `OpenAI Codex rejected your sign-in, so the model can't be reached. Sign in again: \`hermes auth add openai-codex --type oauth\`.\n\nProvider said: ${said}`;
  const rejected = (said: string) => `OpenAI Codex rejected the request and retrying won't help. Pick another model with /model, or check the details in \`/srv/gogo-hermes/logs/agent.log\`.\n\nProvider said: ${said}`;

  it.each([
    "This Google Account doesn't have an active Google AI Ultra plan. Upgrade to Google AI Ultra or switch to a Gemini API key.",
    "This Google Account doesn’t have an active Google AI Ultra plan.",
    "The account does not have an active ChatGPT subscription",
    "No active seat for this user",
    "Your ChatGPT Business plan has ended",
    "The seat was cancelled by the workspace admin",
    "HTTP 403: {\"detail\":{\"code\":\"3p_delegated_access_policy_denied\"}}",
    "HTTP 403: {\"detail\":{\"code\":\"codex_workspace_access_denied\"}}",
    "HTTP 403: {\"detail\":{\"code\":\"invalid_workspace_selected\"}}",
    "HTTP 403: {\"error\":{\"code\":\"access_program_not_enabled\"}}",
    "HTTP 429: {\"error\":{\"type\":\"usage_not_included\"}}",
    "HTTP 401: Your workspace has been deactivated.",
    "HTTP 401: {\"detail\":{\"code\":\"deactivated_workspace\"}}",
    "HTTP 403: This account is deactivated",
    "HTTP 403: {\"error\":{\"code\":\"account_deactivated\"}}",
    "HTTP 403: Your plan does not include this model",
    "HTTP 403: This model requires a subscription",
    "HTTP 400: The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.",
  ])("tells a lost plan, seat or workspace access, even under Hermes's sign-in copy: %s", (said) => {
    expect(failureReason(said)).toBe("plan");
    expect(failureReason(signedOut(said))).toBe("plan");
    expect(failureReason(rejected(said))).toBe("plan");
  });

  /** Hermes 1.0.4's own copy around what it takes for a billing failure on its `anthropic` provider. */
  const outOfCredits = (said: string) => `Billing or credits exhausted: ${said}\n\nanthropic reported that your Claude subscription usage is exhausted for claude-sonnet-5-6 (included quota + extra-usage credits).\nOptions: wait for the billing cycle to reset, or add extra usage at https://claude.ai/settings/usage\nYou can also switch to an Anthropic API key or another provider with /model <model> --provider <provider>.`;

  it.each([
    "HTTP 429: The usage limit has been reached",
    "The usage limit has been reached",
    "usage_limit_reached",
    "You've hit your usage limit. Try again at 3:00 PM.",
    "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), or try again at 3:00 PM.",
    "Codex usage limit reached.",
    "Codex provider quota exhausted (429). Credentials are still valid; retry after the usage limit resets.",
  ])("counts Codex's usage limits, which reset by themselves, as a quota: %s", (text) => {
    expect(failureReason(text)).toBe("quota");
    // Hermes calls some of them a billing failure too.
    expect(failureReason(outOfCredits(text))).toBe("quota");
  });

  it.each([
    // Anthropic's documented messages, as Hermes 1.0.4 passes them on: `HTTP <status>: <error.message>`.
    "HTTP 400: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    "HTTP 400: You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.",
    "HTTP 400: You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.",
    "HTTP 429: You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API tier. You will regain access on 2027-01-01 at 00:00 UTC.",
    // Documented statuses, types and codes whose message isn't: Hermes shows the body when it finds no message.
    "HTTP 402: Payment required",
    "HTTP 402: Check your payment details.",
    "Error code: 402 - {'type': 'error', 'error': {'type': 'billing_error'}}",
    "HTTP 429: {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"details\":{\"error_code\":\"enforced_spend_limit_reached\"}}}",
    // Codex's, for a limit an administrator set: unlike its usage limits, someone has to raise it.
    "HTTP 429: You've reached your spend limit. Contact your administrator for more access.",
  ])("tells that the provider won't bill (#291): %s", (said) => {
    expect(failureReason(said)).toBe("billing");
    expect(failureReason(outOfCredits(said))).toBe("billing");
  });

  it.each([
    ["quota", "HTTP 429: This request would exceed your organization's rate limit of 50,000 input tokens per minute."],
    ["quota", "HTTP 429: Number of request tokens has exceeded your per-minute rate limit"],
    ["failed", "HTTP 529: Overloaded"],
    ["failed", "HTTP 400: max_tokens: 402 is less than the thinking budget"],
    // A Claude subscription's extra usage: Anthropic also words a content refusal this way, so Hermes doesn't trust it either.
    ["failed", "HTTP 400: You're out of extra usage. Add more at claude.ai/settings/usage and keep going."],
    ["plan", "HTTP 402: {\"detail\":{\"code\":\"deactivated_workspace\"}}"],
    ["signin", "HTTP 401: invalid x-api-key"],
    // Hermes 1.0.4's copy for a refused API key.
    ["signin", "Anthropic rejected your API key, so the model can't be reached. Update it in Settings → Providers, or run `hermes setup` in a terminal.\n\nProvider said: HTTP 401: invalid x-api-key"],
    ["signin", "HTTP 403: Your API key does not have permission to use the specified resource."],
    ["signin", "Provider authentication failed: No Anthropic credentials found. Run 'hermes auth add anthropic' to sign in, or set ANTHROPIC_TOKEN / ANTHROPIC_API_KEY."],
  ] as const)("doesn't take other failures for billing (%s): %s", (reason, said) => {
    expect(failureReason(said)).toBe(reason);
  });

  it.each([
    ["failed", "Provider returned an empty response"],
    ["failed", "Request timed out."],
    ["failed", "There is no active session for this run"],
    ["failed", "The plan step was skipped"],
    ["failed", "Plugin gogo-image deactivated"],
    ["failed", "invalid_prompt: Request blocked."],
    ["failed", "OpenAI Codex's safety filter refused this request, so the model didn't answer. That message has been left out of this conversation, so you're not stuck — just ask something else and you can keep going."],
    ["failed", "This request was blocked due to a misalignment policy violation."],
    ["failed", "OpenAI Codex refused this request because of a policy on your account (its data/privacy settings, or a block the model's upstream provider placed on the account), so the model didn't answer and retrying won't help."],
    ["signin", "HTTP 401: Your authentication token has expired. Please try signing in again."],
    ["signin", "HTTP 401: {\"detail\":\"Failed to extract accountId from token\"}"],
  ] as const)("leaves other failures alone (%s): %s", (reason, said) => {
    expect(failureReason(said)).toBe(reason);
    // Hermes's copy adds nothing that reads as a lost plan.
    expect(failureReason(rejected(said))).not.toBe("plan");
    expect(failureReason(signedOut(said))).toBe("signin");
  });
});
