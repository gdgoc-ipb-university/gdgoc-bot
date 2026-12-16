import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "../log.ts";
import type { AnswerOptions } from "./gemini.ts";
import type { ModelRequest } from "./prompt.ts";
import { FINISH_TOOL, MEMORY_TOOL, NOTE_TOOL, REACT_TOOL, READ_TOOL, SEARCH_TOOL, SEND_TOOL, SITE_TOOL, THREAD_TOOL } from "./tools.ts";
import { CLOSED_TOOL, ENDED, NOT_FINISHED, named, newTurn, runRound, type TurnTools } from "./turn.ts";

/**
 * The loopback endpoint Hermes's `gogo-tools` plugin forwards Gogo's tool calls to (#234,
 * ADR 0032). Each turn gets a random id, which goes to Hermes as the run's `session_id`, and a
 * capability that stays here: who and where the turn answers, its memory mode, the tools it may
 * use and its expiry. A call names only the turn id, the tool and its arguments; the handlers,
 * checks and caps are the ones every other provider runs (`turn.ts`). Nothing of the capability
 * goes to Hermes, and arguments and results are never logged.
 */

/** Never another interface: only Hermes on the same host may call. */
export const BRIDGE_HOST = "127.0.0.1";
export const BRIDGE_PATH = "/hermes/tool";
/** A turn's capability lasts this long after it opens, whatever the turn does. */
export const CAPABILITY_TTL_MS = 2 * 60_000;
export const TURN_ID_PREFIX = "gogo-turn-";
/** Larger than any tool's arguments: a message is at most 2,000 characters. */
const BODY_LIMIT = 64 * 1024;

/** What one turn may do, kept only in the bot's memory. */
export interface Capability {
  /** The asker and the channel the turn answers; its actions and `remember` are bound to them. Unset for a digest. */
  asker: string | undefined;
  channel: string | undefined;
  /** Whether the turn may write the asker's note, and the community memory. */
  memory: { note: boolean; community: boolean };
  tools: ReadonlySet<string>;
  expiresAt: number;
}

export interface BridgeTurn {
  /** The run's `session_id` on Hermes. Not a secret: it shows in Hermes's logs and `state.db`. */
  id: string;
  capability: Readonly<Capability>;
  /** What the turn's calls did so far: sent, noted, finished. */
  tools: TurnTools;
  /** Whether a call ended the turn: `finish_turn`, a superseded turn, or its limits. */
  ended(): boolean;
  /** Ends the turn: every later call is refused as unknown. */
  close(): void;
}

export interface OpenTurn {
  request: ModelRequest;
  options: AnswerOptions | undefined;
  asker?: string | undefined;
  channel?: string | undefined;
  /** The provider's own limit on the turn, such as its time; the turn's waits end with it. */
  signal?: AbortSignal | undefined;
}

export interface Bridge {
  open(turn: OpenTurn): BridgeTurn;
  /** Listens on 127.0.0.1; resolves with the port, 0 picking a free one. Rejects when the port is taken. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

export interface BridgeOptions {
  /** The fixed secret the plugin sends; at least 32 characters, which config checks. */
  secret: string;
  log: Logger;
  now?: () => number;
}

/** Why a call was refused, as the endpoint answers it. */
export type Refusal = "unauthorized" | "bad_request" | "unknown_turn" | "expired_turn" | "finished_turn" | "tool_not_allowed";

interface Live {
  turn: BridgeTurn;
  request: ModelRequest;
  options: AnswerOptions | undefined;
  signal: AbortSignal;
  controller: AbortController;
  ended: boolean;
  /** A message refused for something the model can fix, not yet sent again (#157). */
  refused: boolean;
  /** The turn's calls, one at a time, in the order they came. */
  queue: Promise<unknown>;
  calls: number;
}

/** The tools a turn may use: what its request and actions allow, the rest refused before any handler runs. */
export function allowedTools(request: ModelRequest, options: AnswerOptions | undefined): Set<string> {
  if (request.brief) return new Set();
  const actions = options?.actions;
  const allowed = [
    FINISH_TOOL.name,
    ...(actions ? [SEND_TOOL.name, REACT_TOOL.name] : []),
    ...(request.noteTool ? [NOTE_TOOL.name] : []),
    ...(request.memoryTool && options?.remember ? [MEMORY_TOOL.name] : []),
    ...(actions?.read ? [READ_TOOL.name] : []),
    ...(actions?.thread ? [THREAD_TOOL.name] : []),
    ...(actions?.site ? [SITE_TOOL.name] : []),
    ...(actions?.search ? [SEARCH_TOOL.name] : []),
  ];
  return new Set(allowed);
}

export function createBridge({ secret, log, now = Date.now }: BridgeOptions): Bridge {
  const turns = new Map<string, Live>();
  const expected = digest(secret);
  let server: Server | undefined;

  const drop = (id: string) => {
    const live = turns.get(id);
    if (!live) return;
    turns.delete(id);
    live.controller.abort();
  };

  /** A turn the provider never closed still goes once it expires. */
  const sweep = (at: number) => {
    for (const [id, live] of turns) if (at >= live.turn.capability.expiresAt) drop(id);
  };

  const refuse = (reason: Refusal, tool?: string): [number, Record<string, unknown>] => {
    log.warn("hermes bridge refused a tool call", { reason, tool });
    const status = reason === "unauthorized" ? 401 : reason === "bad_request" ? 400 : 403;
    const content = reason === "tool_not_allowed" ? CLOSED_TOOL : reason === "unauthorized" || reason === "bad_request" ? undefined : ENDED;
    return [status, { error: reason, ...(content ? { content } : {}) }];
  };

  async function call(authorization: string | undefined, body: unknown): Promise<[number, Record<string, unknown>]> {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    if (token === undefined || !timingSafeEqual(digest(token), expected)) return refuse("unauthorized");
    if (!isRecord(body) || typeof body.session_id !== "string" || typeof body.tool !== "string" || (body.args !== undefined && !isRecord(body.args))) {
      return refuse("bad_request");
    }
    const tool = named(body.tool);
    // As with OpenAI-format arguments (turn.ts): a null is an omitted field.
    const input = Object.fromEntries(Object.entries(body.args ?? {}).filter(([, value]) => value !== null));
    const live = turns.get(body.session_id);
    if (!live) return refuse("unknown_turn", tool);
    // Checked again once the call's turn in the queue comes, which may be later.
    const check = (): Refusal | undefined => {
      if (!turns.has(live.turn.id)) return "unknown_turn";
      if (now() >= live.turn.capability.expiresAt) {
        drop(live.turn.id);
        return "expired_turn";
      }
      if (live.ended) return "finished_turn";
      if (!live.turn.capability.tools.has(tool)) return "tool_not_allowed";
      return undefined;
    };
    const early = check();
    if (early) return refuse(early, tool);
    const run = live.queue.then(async (): Promise<[number, Record<string, unknown>]> => {
      const late = check();
      if (late) return refuse(late, tool);
      // A finish while a refused message waits to be sent again keeps the turn going, as in one round (turn.ts).
      if (tool === FINISH_TOOL.name && live.refused) return [200, { content: NOT_FINISHED, error: true }];
      const { results, ended } = await runRound([{ id: String(++live.calls), name: tool, input }], live.turn.tools, live.options, live.signal);
      const [result] = results;
      if (!result) return [200, { content: ENDED, error: true }];
      if (tool === SEND_TOOL.name) live.refused = result.error && !ended;
      if (ended) live.ended = true;
      log.debug("hermes bridge ran a tool call", { tool, error: result.error || undefined, ended: ended || undefined });
      return [200, { content: result.content, error: result.error }];
    });
    live.queue = run.catch(() => undefined);
    return run;
  }

  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path !== BRIDGE_PATH) return send(response, 404, { error: "not_found" });
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      return send(response, 405, { error: "method_not_allowed" });
    }
    if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) return send(response, 415, { error: "unsupported_media_type" });
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        send(response, 413, { error: "too_large" });
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > BODY_LIMIT) return;
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(response, ...refuse("bad_request"));
      }
      call(request.headers.authorization, body).then(
        ([status, payload]) => send(response, status, payload),
        (error: unknown) => {
          log.error("hermes bridge failed", { error });
          send(response, 500, { error: "failed" });
        },
      );
    });
  };

  return {
    open({ request, options, asker, channel, signal }) {
      const at = now();
      sweep(at);
      const id = `${TURN_ID_PREFIX}${randomBytes(16).toString("hex")}`;
      const controller = new AbortController();
      const capability: Capability = {
        asker,
        channel,
        memory: { note: request.noteTool === true, community: request.memoryTool === true },
        tools: allowedTools(request, options),
        expiresAt: at + CAPABILITY_TTL_MS,
      };
      const live: Live = {
        request,
        options,
        controller,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CAPABILITY_TTL_MS), ...(signal ? [signal] : []), ...(options?.signal ? [options.signal] : [])]),
        ended: false,
        refused: false,
        queue: Promise.resolve(),
        calls: 0,
        turn: {
          id,
          capability,
          tools: newTurn(request),
          ended: () => live.ended,
          close: () => drop(id),
        },
      };
      turns.set(id, live);
      return live.turn;
    },

    listen(port) {
      const created = createServer(handle);
      return new Promise((resolve, reject) => {
        created.once("error", reject);
        created.listen(port, BRIDGE_HOST, () => {
          created.off("error", reject);
          server = created;
          resolve((created.address() as AddressInfo).port);
        });
      });
    },

    async close() {
      for (const id of [...turns.keys()]) drop(id);
      const running = server;
      server = undefined;
      if (running) await new Promise<void>((done, fail) => running.close((error) => (error ? fail(error) : done())));
    },
  };
}

/** Same length whatever the input, for a constant-time comparison. */
function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

function send(response: ServerResponse, status: number, body: object): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
