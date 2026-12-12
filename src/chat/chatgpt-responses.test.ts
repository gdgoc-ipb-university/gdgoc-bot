import { describe, expect, it, vi, type Mock } from "vitest";
import { ChatGptAuthError, type ChatGptAuth } from "./chatgpt-auth.ts";
import { ChatGptError, MODELS_URL, PLAN_REST_MS, RESPONSES_URL, createResponse, events, listModels } from "./chatgpt-responses.ts";

vi.mock("node:timers/promises", () => ({ setTimeout: () => Promise.resolve() }));

const auth = (renewed = "token-2"): ChatGptAuth & { renew: Mock } => ({ token: async () => "token-1", renew: vi.fn(async () => renewed) });

/** A stream of server-sent events, cut into uneven chunks so an event spans several. */
function sse(list: Record<string, unknown>[], tail = ""): Response {
  const text = list.map((event) => `event: ${String(event.type)}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join("") + tail;
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const MESSAGE = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Halo!", annotations: [] }] };
const USAGE = { input_tokens: 1200, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 40, output_tokens_details: { reasoning_tokens: 10 } };
const completed = (output: unknown[] = [MESSAGE]) => ({ type: "response.completed", response: { model: "gpt-test", status: "completed", output, usage: USAGE } });

function server(...answers: (() => Response)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("no more answers");
    return next();
  });
  return { fetch, calls };
}

const header = (init: RequestInit | undefined, name: string) => (init?.headers as Record<string, string> | undefined)?.[name];

async function failure(promise: Promise<unknown>): Promise<ChatGptError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ChatGptError)) throw new Error(`expected a ChatGptError, got ${String(error)}`);
  expect(error.message).not.toMatch(/token-\d|secret detail/);
  return error;
}

describe("a response on the plan", () => {
  it("streams with store false and stream true, and returns what response.completed carries", async () => {
    const { fetch, calls } = server(() => sse([{ type: "response.created" }, { type: "response.output_text.delta", delta: "Ha" }, completed()]));
    const result = await createResponse({ model: "gpt-test", input: [] }, { auth: auth(), fetch });
    expect(calls[0]?.url).toBe(RESPONSES_URL);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ model: "gpt-test", input: [], store: false, stream: true });
    expect(header(calls[0]?.init, "authorization")).toBe("Bearer token-1");
    expect(result).toEqual({ output: [MESSAGE], usage: USAGE, model: "gpt-test" });
  });

  it("takes the output from the items streamed when response.completed carries none", async () => {
    const call = { type: "function_call", namespace: "gogo", name: "finish_turn", call_id: "c1", arguments: "{}" };
    const { fetch } = server(() =>
      sse([{ type: "response.output_item.done", output_index: 1, item: call }, { type: "response.output_item.done", output_index: 0, item: MESSAGE }, completed([])]),
    );
    expect((await createResponse({}, { auth: auth(), fetch })).output).toEqual([MESSAGE, call]);
  });

  it("calls the plan's limit a quota error to rest on, with its own incident", async () => {
    const { fetch } = server(() => sse([{ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "secret detail" } } }]));
    const error = await failure(createResponse({}, { auth: auth(), fetch }));
    expect(error).toMatchObject({ kind: "quota", retryAfterMs: PLAN_REST_MS, incident: "plan", code: "subscription_sharing_usage_limit_exceeded" });
  });

  it("reads an error event in the stream by its code", async () => {
    const { fetch } = server(() => sse([{ type: "error", code: "subscription_sharing_usage_unavailable", message: "secret detail" }]));
    expect(await failure(createResponse({}, { auth: auth(), fetch }))).toMatchObject({ kind: "unavailable", incident: "busy" });
  });

  it("treats a response cut by the content filter as blocked", async () => {
    const { fetch } = server(() => sse([{ type: "response.incomplete", response: { incomplete_details: { reason: "content_filter" } } }]));
    expect((await failure(createResponse({}, { auth: auth(), fetch }))).kind).toBe("blocked");
  });

  it("fails a stream that ends without response.completed", async () => {
    const { fetch } = server(() => sse([{ type: "response.output_text.delta", delta: "Ha" }], "data: {\"type\":\"response.in"));
    expect(await failure(createResponse({}, { auth: auth(), fetch }))).toMatchObject({ kind: "invalid" });
    const { fetch: cut } = server(() => sse([{ type: "response.output_text.delta", delta: "Ha" }]));
    expect(await failure(createResponse({}, { auth: auth(), fetch: cut }))).toMatchObject({ kind: "network", incident: "connection" });
  });

  it("renews the token once after a 401, and fails a second", async () => {
    const signedIn = auth();
    const { fetch, calls } = server(() => Response.json({ error: { code: "invalid_token" } }, { status: 401 }), () => sse([completed()]));
    await createResponse({}, { auth: signedIn, fetch });
    expect(signedIn.renew).toHaveBeenCalledWith("token-1");
    expect(header(calls[1]?.init, "authorization")).toBe("Bearer token-2");

    const { fetch: twice } = server(
      () => new Response("", { status: 401 }),
      () => Response.json({ error: { code: "subscription_sharing_invalid_user" } }, { status: 401 }),
    );
    expect(await failure(createResponse({}, { auth: auth(), fetch: twice }))).toMatchObject({ kind: "unauthorized", incident: "key", status: 401 });
  });

  it.each([
    [403, { error: { code: "subscription_sharing_user_not_eligible", message: "secret detail" } }, { kind: "unauthorized", incident: "eligibility" }],
    [403, { detail: "secret detail" }, { kind: "unauthorized", incident: "eligibility" }],
    [400, { error: { code: "subscription_sharing_unsupported_capability", param: "tools[1]" } }, { kind: "request", incident: undefined, param: "tools[1]" }],
    [429, { error: { code: "rate_limit_exceeded" } }, { kind: "quota", incident: "busy" }],
  ])("maps a %i before the stream", async (status, body, expected) => {
    const { fetch } = server(() => Response.json(body, { status }));
    expect(await failure(createResponse({}, { auth: auth(), fetch }))).toMatchObject({ status, ...expected });
  });

  it("rests for as long as OpenAI says after the plan's limit", async () => {
    const { fetch } = server(() => Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded" } }, { status: 429, headers: { "retry-after": "120" } }));
    expect(await failure(createResponse({}, { auth: auth(), fetch }))).toMatchObject({ kind: "quota", retryAfterMs: 120_000, incident: "plan" });
  });

  it("tries a 5xx once more, then gives up", async () => {
    const { fetch } = server(() => new Response("", { status: 502 }), () => sse([completed()]));
    expect((await createResponse({}, { auth: auth(), fetch })).model).toBe("gpt-test");
    const { fetch: down } = server(() => new Response("", { status: 502 }), () => new Response("", { status: 503 }));
    expect(await failure(createResponse({}, { auth: auth(), fetch: down }))).toMatchObject({ kind: "unavailable", status: 503 });
  });

  it("says a sign-in without plan usage is the workspace's or the consent's, and a missing one the sign-in's", async () => {
    const refused = (kind: "plan" | "missing"): ChatGptAuth => ({ token: () => Promise.reject(new ChatGptAuthError(kind, "no")), renew: () => Promise.reject(new Error("unused")) });
    const { fetch } = server();
    expect(await failure(createResponse({}, { auth: refused("plan"), fetch }))).toMatchObject({ kind: "unauthorized", incident: "eligibility" });
    expect(await failure(createResponse({}, { auth: refused("missing"), fetch }))).toMatchObject({ kind: "unauthorized", incident: "key" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the account's models", () => {
  it("lists those meant for a picker, in OpenAI's order", async () => {
    const { fetch, calls } = server(() =>
      Response.json({ models: [{ slug: "b-model", display_name: "B", visibility: "list" }, { slug: "hidden", visibility: "hide" }, { slug: "a-model", visibility: "list" }] }),
    );
    expect(await listModels({ auth: auth(), fetch })).toEqual([
      { slug: "b-model", name: "B" },
      { slug: "a-model", name: "a-model" },
    ]);
    expect(calls[0]?.url).toBe(MODELS_URL);
  });
});

describe("server-sent events", () => {
  it("joins multi-line data and skips comments and [DONE]", async () => {
    const text = ': keep-alive\n\ndata: {"type":"a",\ndata: "n":1}\n\ndata: [DONE]\n\n';
    const parsed: unknown[] = [];
    for await (const event of events(new Response(text).body as ReadableStream<Uint8Array>)) parsed.push(event);
    expect(parsed).toEqual([{ type: "a", n: 1 }]);
  });
});
