import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { BRIDGE_PATH, CAPABILITY_TTL_MS, TURN_ID_PREFIX, createBridge, type Bridge } from "./bridge.ts";
import type { AnswerOptions } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";
import type { TurnActions } from "./tools.ts";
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
