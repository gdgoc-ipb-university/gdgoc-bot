import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { BRIDGE_PATH, CAPABILITY_TTL_MS, IMAGE_PATH, SEARCH_PATH, TURN_ID_PREFIX, createBridge, foundWeb, madeImage, type Bridge } from "./bridge.ts";
import type { AnswerOptions } from "./gemini.ts";
import { IMAGE_TEXT, OUTCOME_TEXT } from "./images.ts";
import type { ModelRequest } from "./prompt.ts";
import { SEARCH_OUTCOME_TEXT, SEARCH_TEXT } from "./searches.ts";
import type { FoundWeb, GenerateImageInput, ImageActions, ImageGrant, ImageOutcome, MadeImage, SearchInput, ToolResult, TurnActions, WebActions, WebGrant, WebOutcome } from "./tools.ts";
import { CLOSED_TOOL, ENDED, MAX_CALLS, NOT_FINISHED } from "./turn.ts";

const SECRET = "a-fixed-loopback-secret-of-at-least-32-chars";
const REQUEST: ModelRequest = { system: "Kamu Gogo.", turns: [{ role: "user", text: "<pesan>\nHalo\n</pesan>" }] };

let bridge: Bridge | undefined;
let port = 0;
let clock = Date.parse("2026-12-17T05:00:00Z");
const lines: string[] = [];

afterEach(async () => {
  await bridge?.close();
  bridge = undefined;
  lines.length = 0;
});

async function start(): Promise<Bridge> {
  bridge = createBridge({ secret: SECRET, log: createLogger({ level: "debug", write: (line) => void lines.push(line) }), now: () => clock });
  port = await bridge.listen(0);
  return bridge;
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

async function post(body: unknown, init: { secret?: string | null; contentType?: string; method?: string; path?: string } = {}) {
  const { secret = SECRET, contentType = "application/json", method = "POST", path = BRIDGE_PATH } = init;
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "content-type": contentType, ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) },
    ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const call = (sessionId: string, tool: string, args: Record<string, unknown> = {}, init?: Parameters<typeof post>[1]) => post({ session_id: sessionId, tool, args }, init);

/** The calls go over real HTTP, so wait for what they did rather than for a guessed time. */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise((resolve) => setImmediate(resolve));
}

describe("the Hermes bridge's capability (#234)", () => {
  it("gives each turn a random id and keeps who, where, the memory mode, the tools and the expiry", async () => {
    const opened = await start();
    const options: AnswerOptions = { actions: actions(), remember: () => "Disimpan." };
    const a = opened.open({ request: { ...REQUEST, noteTool: true, memoryTool: false }, options, asker: "u1", channel: "c1" });
    const b = opened.open({ request: REQUEST, options });
    expect(a.id).toMatch(new RegExp(`^${TURN_ID_PREFIX}[0-9a-f]{32}$`));
    expect(b.id).not.toBe(a.id);
    expect(a.capability).toMatchObject({ asker: "u1", channel: "c1", memory: { note: true, community: false }, expiresAt: clock + CAPABILITY_TTL_MS });
    expect([...a.capability.tools].sort()).toEqual(["finish_turn", "react", "send_message", "update_note"]);
  });

  it("allows no tool on a triage request, and only what the turn's actions and memory allow otherwise", async () => {
    const opened = await start();
    expect(opened.open({ request: { ...REQUEST, brief: true }, options: { actions: actions() } }).capability.tools.size).toBe(0);
    const read = vi.fn(async () => ({ content: "Pesan." }));
    const tools = opened.open({ request: { ...REQUEST, memoryTool: true }, options: { actions: { ...actions(), read }, remember: () => "Disimpan." } }).capability.tools;
    expect([...tools].sort()).toEqual(["finish_turn", "react", "read_recent_messages", "send_message", "update_memory"]);
    // A digest: no one to answer, so nothing to send.
    expect([...opened.open({ request: { ...REQUEST, memoryTool: true, digest: true }, options: { remember: () => "Disimpan." } }).capability.tools].sort()).toEqual(["finish_turn", "update_memory"]);
  });
});

describe("the Hermes bridge's endpoint (#234)", () => {
  it("runs a live turn's tool with the turn's own actions and checks", async () => {
    const opened = await start();
    const sent: string[] = [];
    const turn = opened.open({ request: REQUEST, options: { actions: actions(sent) } });
    expect(await call(turn.id, "send_message", { content: "Halo juga!", reply_to: null })).toEqual({ status: 200, json: { content: "Terkirim.", error: false } });
    expect(sent).toEqual(["Halo juga!"]);
    // Malformed input goes back to the model, as on every provider.
    const malformed = await call(turn.id, "send_message", {});
    expect(malformed.status).toBe(200);
    expect(malformed.json.error).toBe(true);
    expect(malformed.json.content).toMatch(/Input send_message tidak valid/);
    expect(turn.tools).toMatchObject({ sent: 1, calls: 2 });
  });

  it("refuses a missing or wrong secret before reading the turn", async () => {
    const opened = await start();
    const send = vi.fn();
    const turn = opened.open({ request: REQUEST, options: { actions: { ...actions(), send } } });
    expect(await call(turn.id, "send_message", { content: "x" }, { secret: null })).toEqual({ status: 401, json: { error: "unauthorized" } });
    expect(await call(turn.id, "send_message", { content: "x" }, { secret: `${SECRET}x` })).toEqual({ status: 401, json: { error: "unauthorized" } });
    expect(await call(turn.id, "send_message", { content: "x" }, { secret: "" })).toEqual({ status: 401, json: { error: "unauthorized" } });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses an unknown turn, a closed one and an expired one", async () => {
    const opened = await start();
    const send = vi.fn(async () => ({ content: "Terkirim." }));
    expect(await call(`${TURN_ID_PREFIX}${"0".repeat(32)}`, "finish_turn")).toEqual({ status: 403, json: { error: "unknown_turn", content: ENDED } });

    const closed = opened.open({ request: REQUEST, options: { actions: { ...actions(), send } } });
    closed.close();
    expect(await call(closed.id, "send_message", { content: "x" })).toEqual({ status: 403, json: { error: "unknown_turn", content: ENDED } });

    const expiring = opened.open({ request: REQUEST, options: { actions: { ...actions(), send } } });
    clock += CAPABILITY_TTL_MS;
    expect(await call(expiring.id, "send_message", { content: "x" })).toEqual({ status: 403, json: { error: "expired_turn", content: ENDED } });
    // Gone once expired.
    expect((await call(expiring.id, "send_message", { content: "x" })).json.error).toBe("unknown_turn");
    expect(send).not.toHaveBeenCalled();
    // Logged with the reason and the tool, never the arguments.
    expect(lines.join("")).toMatch(/"reason":"expired_turn","tool":"send_message"/);
    expect(lines.join("")).not.toMatch(/"content"/);
  });

  it("refuses a tool outside the turn's scope, and one that doesn't exist", async () => {
    const opened = await start();
    const turn = opened.open({ request: { ...REQUEST, noteTool: false }, options: { actions: actions() } });
    expect(await call(turn.id, "update_note", { note: "Suka Go." })).toEqual({ status: 403, json: { error: "tool_not_allowed", content: CLOSED_TOOL } });
    expect(await call(turn.id, "read_recent_messages")).toEqual({ status: 403, json: { error: "tool_not_allowed", content: CLOSED_TOOL } });
    expect((await call(turn.id, "web_search", { query: "x" })).json.error).toBe("tool_not_allowed");
    expect(turn.tools.note).toBeUndefined();
    expect(turn.tools.calls).toBe(0);
    const triage = opened.open({ request: { ...REQUEST, brief: true }, options: { actions: actions() } });
    expect((await call(triage.id, "send_message", { content: "x" })).json.error).toBe("tool_not_allowed");
  });

  it("refuses every call once the turn finished", async () => {
    const opened = await start();
    const send = vi.fn(async () => ({ content: "Terkirim." }));
    const turn = opened.open({ request: REQUEST, options: { actions: { ...actions(), send } } });
    expect(await call(turn.id, "FINISH_TURN")).toEqual({ status: 200, json: { content: "Giliran selesai.", error: false } });
    expect(turn.ended()).toBe(true);
    expect(turn.tools.finished).toBe(true);
    expect(await call(turn.id, "send_message", { content: "x" })).toEqual({ status: 403, json: { error: "finished_turn", content: ENDED } });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the turn going when it finishes while a refused message waits to be sent again", async () => {
    const opened = await start();
    let refuse = true;
    const send = vi.fn(async () => (refuse ? { content: "Tidak terkirim: link itu tidak boleh.", error: true } : { content: "Terkirim." }));
    const turn = opened.open({ request: REQUEST, options: { actions: { ...actions(), send } } });
    await call(turn.id, "send_message", { content: "lihat https://contoh.test" });
    expect(await call(turn.id, "finish_turn")).toEqual({ status: 200, json: { content: NOT_FINISHED, error: true } });
    expect(turn.ended()).toBe(false);
    refuse = false;
    await call(turn.id, "send_message", { content: "Sudah tanpa link." });
    expect((await call(turn.id, "finish_turn")).json.error).toBe(false);
    expect(turn.ended()).toBe(true);
  });

  it("keeps the turn's cap on calls, as on the other providers", async () => {
    const opened = await start();
    const turn = opened.open({ request: REQUEST, options: { actions: actions() } });
    for (let i = 0; i < MAX_CALLS; i++) expect((await call(turn.id, "react", { emoji: "👍" })).json.error).toBe(false);
    const spent = await call(turn.id, "react", { emoji: "👍" });
    expect(spent.json.error).toBe(true);
    expect(spent.json.content).toMatch(/sudah sampai batasnya/);
    expect(turn.ended()).toBe(true);
  });

  it("keeps the note the model wrote, only where the turn may write it", async () => {
    const opened = await start();
    const turn = opened.open({ request: { ...REQUEST, noteTool: true }, options: { actions: actions() } });
    expect((await call(turn.id, "update_note", { note: "Suka Go." })).status).toBe(200);
    expect(turn.tools.note).toBe("Suka Go.");
  });

  it("keeps two concurrent turns apart, and runs each turn's calls one at a time, in order", async () => {
    const opened = await start();
    const sentA: string[] = [];
    const sentB: string[] = [];
    const releases: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const slow = (sent: string[]): TurnActions["send"] =>
      vi.fn<TurnActions["send"]>(async ({ content }) => {
        running++;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => releases.push(resolve));
        running--;
        sent.push(content);
        return { content: "Terkirim." };
      });
    const a = opened.open({ request: REQUEST, options: { actions: { ...actions(), send: slow(sentA) } }, channel: "c1" });
    const b = opened.open({ request: { ...REQUEST, noteTool: true }, options: { actions: { ...actions(), send: slow(sentB) } }, channel: "c2" });
    const calls = [
      call(a.id, "send_message", { content: "A1" }),
      call(b.id, "send_message", { content: "B1" }),
      call(a.id, "send_message", { content: "A2" }),
      // B may write the note, A may not, whichever order the calls come in.
      call(a.id, "update_note", { note: "punya A" }),
      call(b.id, "update_note", { note: "punya B" }),
    ];
    await until(() => releases.length === 2);
    // One send of each turn at once: A2 waits for A1.
    expect(most).toBe(2);
    releases.shift()?.();
    releases.shift()?.();
    await until(() => releases.length === 1);
    releases.shift()?.();
    const results = await Promise.all(calls);
    expect(most).toBe(2);
    expect(sentA).toEqual(["A1", "A2"]);
    expect(sentB).toEqual(["B1"]);
    expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 403, 200]);
    expect(a.tools.note).toBeUndefined();
    expect(b.tools.note).toBe("punya B");
    // Closing one leaves the other.
    a.close();
    expect((await call(a.id, "react", { emoji: "👍" })).json.error).toBe("unknown_turn");
    expect((await call(b.id, "react", { emoji: "👍" })).json.error).toBe(false);
  });

  it("answers only POSTs of JSON to its path, and refuses malformed bodies", async () => {
    const opened = await start();
    const turn = opened.open({ request: REQUEST, options: { actions: actions() } });
    expect((await post({}, { path: "/other" })).status).toBe(404);
    expect((await post(undefined, { method: "GET" })).status).toBe(405);
    expect((await post("{}", { contentType: "text/plain" })).status).toBe(415);
    expect(await post("{not json")).toEqual({ status: 400, json: { error: "bad_request" } });
    expect((await post({ session_id: turn.id })).status).toBe(400);
    expect((await post({ session_id: turn.id, tool: "react", args: ["👍"] })).status).toBe(400);
    expect((await post({ session_id: turn.id, tool: "react", args: { emoji: "👍", pad: "x".repeat(70_000) } })).status).toBe(413);
  });

  it("listens on loopback only, and refuses a port that's taken", async () => {
    const opened = await start();
    expect(port).toBeGreaterThan(0);
    const other = createBridge({ secret: SECRET, log: createLogger({ level: "error", write: () => undefined }) });
    await expect(other.listen(port)).rejects.toThrow();
    await opened.close();
    await expect(fetch(`http://127.0.0.1:${port}${BRIDGE_PATH}`, { method: "POST" })).rejects.toThrow();
  });
});

describe("the Hermes bridge's images (#251)", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("pixels")]);
  const REFERENCE = "data:image/jpeg;base64,/9j/4AAQ";

  /** A turn that may make an image: what it reserved, how it settled, and what it posted. */
  function imaging(reserve?: (input: GenerateImageInput) => Promise<ImageGrant | ToolResult>) {
    const settled: ImageOutcome[] = [];
    const posted: MadeImage[] = [];
    const granting = async (input: GenerateImageInput): Promise<ImageGrant> => ({
      prompt: input.prompt,
      aspect: input.aspect,
      reference: input.useImage ? REFERENCE : undefined,
      settle: (outcome: ImageOutcome) => void settled.push(outcome),
    });
    const image: ImageActions = {
      reserve: vi.fn(reserve ?? granting),
      post: vi.fn(async (made: MadeImage) => {
        posted.push(made);
        return { content: "Gambar terkirim." };
      }),
    };
    return { options: { actions: { ...actions(), image } } satisfies AnswerOptions, image, settled, posted };
  }

  const back = (sessionId: string, grant: unknown, outcome: string, extra: Record<string, unknown> = {}) => post({ session_id: sessionId, grant, outcome, ...extra }, { path: IMAGE_PATH });

  it("opens generate_image only to a turn that may make an image", async () => {
    const opened = await start();
    expect(opened.open({ request: REQUEST, options: { actions: actions() } }).capability.tools.has("generate_image")).toBe(false);
    expect(opened.open({ request: REQUEST, options: imaging().options }).capability.tools.has("generate_image")).toBe(true);
  });

  it("grants the approved prompt once, then posts the image it brings back and counts it as delivered", async () => {
    const opened = await start();
    const { options, image, settled, posted } = imaging();
    const turn = opened.open({ request: REQUEST, options });
    const asked = await call(turn.id, "generate_image", { prompt: "  a cat reading  ", aspect: "portrait", use_image: true });
    expect(asked.status).toBe(200);
    const grant = asked.json.grant as Record<string, unknown>;
    expect(grant).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown, prompt: "a cat reading", aspect: "portrait", reference: REFERENCE });
    expect(image.reserve).toHaveBeenCalledWith({ prompt: "a cat reading", aspect: "portrait", useImage: true });
    // Making it is acting: Hermes doesn't fall back to ExosAI meanwhile.
    expect(turn.tools.acted).toBe(1);
    expect(turn.making()).toBe(true);
    // One image a turn.
    expect((await call(turn.id, "generate_image", { prompt: "another" })).json).toEqual({ content: "Tidak dibuat: paling banyak satu gambar per pesan.", error: true });

    expect((await back(turn.id, "f".repeat(32), "image", { image: PNG.toString("base64"), mime: "image/png" })).json.error).toBe("unknown_grant");
    expect((await back(turn.id, grant.id, "image", { image: PNG.toString("base64"), mime: "image/png" })).json).toEqual({ content: "Gambar terkirim.", error: false });
    expect(settled).toEqual(["image"]);
    expect(posted).toEqual([{ data: PNG, mediaType: "image/png" }]);
    expect(turn.tools.delivered).toBe(1);
    expect(turn.making()).toBe(false);
    // A grant is used once.
    expect((await back(turn.id, grant.id, "image", { image: PNG.toString("base64"), mime: "image/png" })).json.error).toBe("unknown_grant");
    expect(posted).toHaveLength(1);
  });

  it("tells the model why when nothing was made, and posts nothing", async () => {
    const opened = await start();
    for (const [outcome, content] of [
      ["refused", OUTCOME_TEXT.refused],
      ["signin", OUTCOME_TEXT.signin],
    ] as const) {
      const { options, settled, posted } = imaging();
      const turn = opened.open({ request: REQUEST, options });
      const { grant } = (await call(turn.id, "generate_image", { prompt: "a cat" })).json as { grant: { id: string } };
      expect((await back(turn.id, grant.id, outcome)).json).toEqual({ content, error: true });
      expect(settled).toEqual([outcome]);
      expect(posted).toEqual([]);
    }
  });

  it("posts only a PNG, JPEG or WEBP image whose bytes say so", async () => {
    const opened = await start();
    const { options, settled, posted } = imaging();
    const turn = opened.open({ request: REQUEST, options });
    const { grant } = (await call(turn.id, "generate_image", { prompt: "a cat" })).json as { grant: { id: string } };
    expect((await back(turn.id, grant.id, "image", { image: Buffer.from("<svg/>").toString("base64"), mime: "image/png" })).json).toEqual({ content: IMAGE_TEXT.failed, error: true });
    // It still reached OpenAI.
    expect(settled).toEqual(["image"]);
    expect(posted).toEqual([]);
    expect(madeImage(PNG.toString("base64"), "image/svg+xml")).toBeUndefined();
    expect(madeImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64"), "image/jpeg")?.mediaType).toBe("image/jpeg");
  });

  it("refuses malformed input and the chat's refusals without granting anything", async () => {
    const opened = await start();
    const { options, image } = imaging(async () => ({ content: "Tidak dibuat: jatah gambar server hari ini sudah habis.", error: true }));
    const turn = opened.open({ request: REQUEST, options });
    expect((await call(turn.id, "generate_image", { prompt: "" })).json.content).toMatch(/^Input generate_image tidak valid: prompt harus teks/);
    expect((await call(turn.id, "generate_image", { prompt: "a cat", aspect: "wide" })).json.content).toMatch(/aspect harus salah satu dari square, landscape, portrait/);
    expect(image.reserve).not.toHaveBeenCalled();
    expect((await call(turn.id, "generate_image", { prompt: "a cat" })).json).toEqual({ content: "Tidak dibuat: jatah gambar server hari ini sudah habis.", error: true });
    expect(turn.tools.acted).toBe(0);
    expect(turn.making()).toBe(false);
    // Each counts within the turn's calls.
    expect(turn.tools.calls).toBe(3);
  });

  it("drops an image that comes back after its turn closed", async () => {
    const opened = await start();
    const { options, settled, posted } = imaging();
    const turn = opened.open({ request: REQUEST, options });
    const { grant } = (await call(turn.id, "generate_image", { prompt: "a cat" })).json as { grant: { id: string } };
    turn.close();
    expect((await back(turn.id, grant.id, "image", { image: PNG.toString("base64"), mime: "image/png" })).json.error).toBe("unknown_grant");
    expect(settled).toEqual([]);
    expect(posted).toEqual([]);
    expect((await post({ session_id: turn.id, grant: grant.id, outcome: "maybe" }, { path: IMAGE_PATH })).status).toBe(400);
  });

  it("refuses an image without the secret before reading it", async () => {
    await start();
    const big = { session_id: "gogo-turn-x", grant: "g", outcome: "image", image: "A".repeat(1_000_000), mime: "image/png" };
    expect(await post(big, { path: IMAGE_PATH, secret: "wrong-secret-of-at-least-32-characters" })).toEqual({ status: 401, json: { error: "unauthorized" } });
    expect((await post(big, { path: IMAGE_PATH, secret: null })).status).toBe(401);
  });
});

describe("the Hermes bridge's web search (#269)", () => {
  /** A turn that may search: what it reserved, how each settled, and what it handed the model. */
  function searching(reserve?: (input: SearchInput) => WebGrant | ToolResult) {
    const settled: WebOutcome[] = [];
    const found: FoundWeb[] = [];
    const web: WebActions = {
      reserve: vi.fn(reserve ?? (({ query }: SearchInput): WebGrant => ({ query, settle: (outcome: WebOutcome) => void settled.push(outcome) }))),
      found: vi.fn((result: FoundWeb) => {
        found.push(result);
        return { content: `<hasil_web>${result.answer}</hasil_web>` };
      }),
    };
    return { options: { actions: { ...actions(), web } } satisfies AnswerOptions, web, settled, found };
  }

  const back = (sessionId: string, grant: unknown, outcome: string, extra: Record<string, unknown> = {}) => post({ session_id: sessionId, grant, outcome, ...extra }, { path: SEARCH_PATH });
  const grantOf = async (sessionId: string, query = "rilis python 3.15") => ((await call(sessionId, "web_search", { query })).json as { grant: { id: string; query: string } }).grant;

  it("opens web_search only to a turn that may search", async () => {
    const opened = await start();
    expect(opened.open({ request: REQUEST, options: { actions: actions() } }).capability.tools.has("web_search")).toBe(false);
    expect(opened.open({ request: REQUEST, options: searching().options }).capability.tools.has("web_search")).toBe(true);
  });

  it("grants the approved query, then hands the model the answer it brings back, once", async () => {
    const opened = await start();
    const { options, web, settled, found } = searching();
    const turn = opened.open({ request: REQUEST, options });
    const asked = await call(turn.id, "web_search", { query: "  rilis   python 3.15 " });
    expect(asked.json).toEqual({ content: "Sedang mencari.", error: false, grant: { id: expect.stringMatching(/^[0-9a-f]{32}$/) as unknown, query: "rilis python 3.15" } });
    expect(web.reserve).toHaveBeenCalledWith({ query: "rilis python 3.15" });
    // Searching is acting: Hermes doesn't fall back to ExosAI meanwhile.
    expect(turn.tools.acted).toBe(1);
    expect(turn.making()).toBe(true);
    const { grant } = asked.json as { grant: { id: string } };
    expect((await back(turn.id, "f".repeat(32), "answer", { answer: "x" })).json.error).toBe("unknown_grant");
    const sources = ["https://www.python.org/downloads/", "https://www.python.org/downloads/", "javascript:alert(1)", 7, "ftp://files.example/a"];
    expect((await back(turn.id, grant.id, "answer", { answer: "  Python 3.15 rilis Oktober. ", sources })).json).toEqual({ content: "<hasil_web>Python 3.15 rilis Oktober.</hasil_web>", error: false });
    expect(settled).toEqual(["answer"]);
    expect(found).toEqual([{ answer: "Python 3.15 rilis Oktober.", sources: ["https://www.python.org/downloads/"] }]);
    expect(turn.making()).toBe(false);
    expect((await back(turn.id, grant.id, "answer", { answer: "again" })).json.error).toBe("unknown_grant");
    expect(found).toHaveLength(1);
  });

  it("allows two searches a turn, each within the turn's calls", async () => {
    const opened = await start();
    const { options, web } = searching();
    const turn = opened.open({ request: REQUEST, options });
    await grantOf(turn.id);
    await grantOf(turn.id, "harga gpu");
    expect((await call(turn.id, "web_search", { query: "satu lagi" })).json).toEqual({ content: SEARCH_TEXT.perTurn, error: true });
    expect(web.reserve).toHaveBeenCalledTimes(2);
    expect(turn.tools.calls).toBe(3);
  });

  it("tells the model plainly when nothing came back", async () => {
    const opened = await start();
    for (const [outcome, content] of [
      ["failed", SEARCH_OUTCOME_TEXT.failed],
      ["signin", SEARCH_OUTCOME_TEXT.signin],
      ["not_sent", SEARCH_OUTCOME_TEXT.not_sent],
    ] as const) {
      const { options, settled, found } = searching();
      const turn = opened.open({ request: REQUEST, options });
      const grant = await grantOf(turn.id);
      expect((await back(turn.id, grant.id, outcome)).json).toEqual({ content, error: true });
      expect(settled).toEqual([outcome]);
      expect(found).toEqual([]);
    }
    // An answer it can't read still reached OpenAI.
    const { options, settled } = searching();
    const turn = opened.open({ request: REQUEST, options });
    const grant = await grantOf(turn.id);
    expect((await back(turn.id, grant.id, "answer", { answer: "   " })).json).toEqual({ content: SEARCH_TEXT.failed, error: true });
    expect(settled).toEqual(["answer"]);
    expect(foundWeb("x".repeat(3_000), [])?.answer).toHaveLength(2_000);
  });

  it("refuses malformed input and the chat's refusals without granting anything", async () => {
    const opened = await start();
    const { options, web } = searching(() => ({ content: SEARCH_TEXT.server, error: true }));
    const turn = opened.open({ request: REQUEST, options });
    expect((await call(turn.id, "web_search", { query: "" })).json.content).toMatch(/^Input web_search tidak valid: query harus teks/);
    expect((await call(turn.id, "web_search", { query: "x".repeat(301) })).json.content).toMatch(/query paling panjang 300 karakter/);
    expect(web.reserve).not.toHaveBeenCalled();
    expect((await call(turn.id, "web_search", { query: "harga gpu" })).json).toEqual({ content: SEARCH_TEXT.server, error: true });
    expect(turn.tools.acted).toBe(0);
    expect(turn.making()).toBe(false);
  });

  it("settles a search that comes back after its turn expired, and tells the model nothing", async () => {
    const opened = await start();
    const { options, settled, found } = searching();
    const turn = opened.open({ request: REQUEST, options });
    const grant = await grantOf(turn.id);
    clock += CAPABILITY_TTL_MS;
    expect((await back(turn.id, grant.id, "answer", { answer: "Telat." })).json.error).toBe("expired_turn");
    expect(settled).toEqual(["answer"]);
    expect(found).toEqual([]);
    clock -= CAPABILITY_TTL_MS;
    expect((await post({ session_id: turn.id, grant: grant.id, outcome: "maybe" }, { path: SEARCH_PATH })).status).toBe(400);
    expect((await post({ session_id: turn.id, grant: grant.id, outcome: "answer" }, { path: SEARCH_PATH, secret: null })).status).toBe(401);
  });
});
