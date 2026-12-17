import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "../log.ts";
import type { AnswerOptions } from "./gemini.ts";
import { IMAGE_TEXT, OUTCOME_TEXT } from "./images.ts";
import { SEARCHES_PER_TURN } from "./limits.ts";
import type { ModelRequest } from "./prompt.ts";
import { SEARCH_OUTCOME_TEXT, SEARCH_TEXT } from "./searches.ts";
import {
  FINISH_TOOL,
  IMAGE_OUTCOMES,
  IMAGE_TOOL,
  MEMORY_TOOL,
  NOTE_TOOL,
  REACT_TOOL,
  READ_TOOL,
  SEARCH_TOOL,
  SEND_TOOL,
  SITE_TOOL,
  THREAD_TOOL,
  WEB_OUTCOMES,
  WEB_SEARCH_TOOL,
  generateImageInput,
  malformed,
  searchInput,
  type FoundWeb,
  type ImageGrant,
  type ImageOutcome,
  type MadeImage,
  type WebGrant,
  type WebOutcome,
} from "./tools.ts";
import { CLOSED_TOOL, ENDED, MAX_CALLS, NOT_FINISHED, SPENT, named, newTurn, runRound, type TurnTools } from "./turn.ts";

/**
 * The loopback endpoint Hermes's `gogo-tools` plugin forwards Gogo's tool calls to (#234,
 * ADR 0032). Each turn gets a random id, which goes to Hermes as the run's `session_id`, and a
 * capability that stays here: who and where the turn answers, its memory mode, the tools it may
 * use and its expiry. A call names only the turn id, the tool and its arguments; the handlers,
 * checks and caps are the ones every other provider runs (`turn.ts`). Nothing of the capability
 * goes to Hermes, and arguments and results are never logged.
 *
 * `generate_image` (#251, ADR 0033) takes two calls. The tool call reserves an image within the
 * chat's caps and answers with a single-use grant: the prompt, shape and reference it approved.
 * Hermes's `gogo-image` makes the image, and `gogo-tools` brings back the grant, the outcome and
 * the image to `IMAGE_PATH`, where the chat posts it from memory. Nothing else makes one.
 *
 * `web_search` (#269, ADR 0034) takes two calls the same way: the tool call reserves a search
 * within the caps and answers with a grant for the query it approved, `gogo-search` runs it, and
 * `gogo-tools` brings the outcome, the answer and the sources to `SEARCH_PATH`, whose answer is
 * what the model reads.
 */

/** Never another interface: only Hermes on the same host may call. */
export const BRIDGE_HOST = "127.0.0.1";
export const BRIDGE_PATH = "/hermes/tool";
/** Where `gogo-tools` brings back a granted image, beside the tool calls. */
export const IMAGE_PATH = "/hermes/image";
/** And a granted web search's result. */
export const SEARCH_PATH = "/hermes/search";
/** A turn's capability lasts this long after it opens, whatever the turn does. */
export const CAPABILITY_TTL_MS = 2 * 60_000;
export const TURN_ID_PREFIX = "gogo-turn-";
/** Larger than any tool's arguments: a message is at most 2,000 characters. */
const BODY_LIMIT = 64 * 1024;
/** The largest image the chat posts, under the upload limit of a server without boosts. */
export const IMAGE_BYTES = 10 * 1024 * 1024;
/** Its base64 and the JSON around it. */
const IMAGE_BODY_LIMIT = Math.ceil(IMAGE_BYTES / 3) * 4 + 64 * 1024;
/** What the model would read while its image is being made; `gogo-tools` answers it with the outcome instead. */
const IMAGE_GRANTED = "Gambar sedang dibuat.";
/** And while its search runs. */
const SEARCH_GRANTED = "Sedang mencari.";
/** The longest answer and the most sources taken from `gogo-search`, its own limits. */
export const WEB_ANSWER_LIMIT = 2_000;
export const WEB_SOURCE_LIMIT = 8;
const URL_LIMIT = 2_048;
const IMAGE_TYPES: Record<MadeImage["mediaType"], (bytes: Buffer) => boolean> = {
  "image/png": (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  "image/webp": (bytes) => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP",
};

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
  /** Whether an image or a search it was granted is still running (#251, #269). */
  making(): boolean;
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
export type Refusal = "unauthorized" | "bad_request" | "unknown_turn" | "expired_turn" | "finished_turn" | "tool_not_allowed" | "unknown_grant";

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
  /** The image it was granted, at most one (#251), until its outcome comes back. */
  image?: { id: string; grant: ImageGrant; settled: boolean };
  /** The searches it was granted, by grant id, at most `SEARCHES_PER_TURN` (#269). */
  searches: Map<string, { grant: WebGrant; settled: boolean }>;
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
    ...(actions?.image ? [IMAGE_TOOL.name] : []),
    ...(actions?.web ? [WEB_SEARCH_TOOL.name] : []),
  ];
  return new Set(allowed);
}

/** The image `gogo-tools` brought back, when it's one of the types the chat posts and within its size. */
export function madeImage(data: unknown, mediaType: unknown): MadeImage | undefined {
  if (typeof data !== "string" || typeof mediaType !== "string" || !Object.hasOwn(IMAGE_TYPES, mediaType)) return undefined;
  if (data.length > Math.ceil(IMAGE_BYTES / 3) * 4) return undefined;
  const bytes = Buffer.from(data, "base64");
  const type = mediaType as MadeImage["mediaType"];
  return bytes.length > 0 && IMAGE_TYPES[type](bytes) ? { data: bytes, mediaType: type } : undefined;
}

/** What `gogo-tools` brought back of a search: the answer within its limit, and the http(s) sources among what it sent. */
export function foundWeb(answer: unknown, sources: unknown): FoundWeb | undefined {
  const text = typeof answer === "string" ? answer.trim().slice(0, WEB_ANSWER_LIMIT) : "";
  if (!text) return undefined;
  const links = (Array.isArray(sources) ? sources : []).filter((source): source is string => {
    if (typeof source !== "string" || source.length > URL_LIMIT || !URL.canParse(source)) return false;
    const { protocol } = new URL(source);
    return protocol === "https:" || protocol === "http:";
  });
  return { answer: text, sources: [...new Set(links)].slice(0, WEB_SOURCE_LIMIT) };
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

  const authorized = (authorization: string | undefined) => {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    return token !== undefined && timingSafeEqual(digest(token), expected);
  };

  /**
   * `generate_image`'s call (#251): one image a turn, counted within the turn's calls, reserved
   * within the chat's caps. The grant counts as the turn acting, so Hermes's silent fallback
   * doesn't answer while the image is being made.
   */
  async function reserve(live: Live, input: unknown): Promise<[number, Record<string, unknown>]> {
    const tools = live.turn.tools;
    if (tools.calls >= MAX_CALLS || live.signal.aborted) {
      live.ended = true;
      return [200, { content: SPENT, error: true }];
    }
    tools.calls++;
    const wanted = generateImageInput(input);
    if (typeof wanted === "string") return [200, { ...malformed(IMAGE_TOOL.name, wanted) }];
    const image = live.options?.actions?.image;
    if (!image) return [200, { content: CLOSED_TOOL, error: true }];
    if (live.image) return [200, { content: IMAGE_TEXT.oneOnly, error: true }];
    const reserved = await image.reserve(wanted);
    if ("content" in reserved) return [200, { content: reserved.content, error: reserved.error === true }];
    tools.acted++;
    const id = randomBytes(16).toString("hex");
    live.image = { id, grant: reserved, settled: false };
    const { prompt, aspect, reference } = reserved;
    return [200, { content: IMAGE_GRANTED, error: false, grant: { id, prompt, aspect, ...(reference ? { reference } : {}) } }];
  }

  /**
   * `web_search`'s call (#269): at most `SEARCHES_PER_TURN` a turn, counted within the turn's calls,
   * reserved within the chat's caps. A grant counts as the turn acting, as an image's does.
   */
  function reserveSearch(live: Live, input: unknown): [number, Record<string, unknown>] {
    const tools = live.turn.tools;
    if (tools.calls >= MAX_CALLS || live.signal.aborted) {
      live.ended = true;
      return [200, { content: SPENT, error: true }];
    }
    tools.calls++;
    const wanted = searchInput(input);
    if (typeof wanted === "string") return [200, { ...malformed(WEB_SEARCH_TOOL.name, wanted) }];
    const web = live.options?.actions?.web;
    if (!web) return [200, { content: CLOSED_TOOL, error: true }];
    if (live.searches.size >= SEARCHES_PER_TURN) return [200, { content: SEARCH_TEXT.perTurn, error: true }];
    const reserved = web.reserve(wanted);
    if ("content" in reserved) return [200, { content: reserved.content, error: reserved.error === true }];
    tools.acted++;
    const id = randomBytes(16).toString("hex");
    live.searches.set(id, { grant: reserved, settled: false });
    return [200, { content: SEARCH_GRANTED, error: false, grant: { id, query: reserved.query } }];
  }

  /** A granted search coming back (#269): counted by its outcome, and its answer given to the model. Once per grant. */
  function deliverSearch(authorization: string | undefined, body: unknown): [number, Record<string, unknown>] {
    if (!authorized(authorization)) return refuse("unauthorized");
    const outcomes: readonly unknown[] = WEB_OUTCOMES;
    if (!isRecord(body) || typeof body.session_id !== "string" || typeof body.grant !== "string" || !outcomes.includes(body.outcome)) return refuse("bad_request");
    const outcome = body.outcome as WebOutcome;
    const live = turns.get(body.session_id);
    const held = live?.searches.get(body.grant);
    if (!live || !held || held.settled) return refuse("unknown_grant", WEB_SEARCH_TOOL.name);
    held.settled = true;
    held.grant.settle(outcome);
    if (now() >= live.turn.capability.expiresAt) {
      drop(live.turn.id);
      return refuse("expired_turn", WEB_SEARCH_TOOL.name);
    }
    if (outcome !== "answer") return [200, { content: SEARCH_OUTCOME_TEXT[outcome], error: true }];
    const found = foundWeb(body.answer, body.sources);
    if (!found) {
      log.warn("hermes bridge refused a search result it can't read");
      return [200, { content: SEARCH_TEXT.failed, error: true }];
    }
    const web = live.options?.actions?.web;
    if (!web) return [200, { content: CLOSED_TOOL, error: true }];
    const result = web.found(found);
    return [200, { content: result.content, error: result.error === true }];
  }

  /** A granted image coming back (#251): counted by its outcome, and posted when it's one. Once per grant. */
  async function deliver(authorization: string | undefined, body: unknown): Promise<[number, Record<string, unknown>]> {
    if (!authorized(authorization)) return refuse("unauthorized");
    const outcomes: readonly unknown[] = IMAGE_OUTCOMES;
    if (!isRecord(body) || typeof body.session_id !== "string" || typeof body.grant !== "string" || !outcomes.includes(body.outcome)) return refuse("bad_request");
    const outcome = body.outcome as ImageOutcome;
    const live = turns.get(body.session_id);
    const held = live?.image;
    if (!live || !held || held.settled || held.id !== body.grant) return refuse("unknown_grant", IMAGE_TOOL.name);
    held.settled = true;
    held.grant.settle(outcome);
    if (outcome !== "image") return [200, { content: OUTCOME_TEXT[outcome], error: true }];
    const made = madeImage(body.image, body.mime);
    if (!made) {
      log.warn("hermes bridge refused an image it can't post", { mime: typeof body.mime === "string" ? body.mime : undefined });
      return [200, { content: IMAGE_TEXT.failed, error: true }];
    }
    const image = live.options?.actions?.image;
    if (!image) return [200, { content: CLOSED_TOOL, error: true }];
    // In the turn's order, after the calls before it, and only while the turn lasts.
    const run = live.queue.then(async (): Promise<[number, Record<string, unknown>]> => {
      if (!turns.has(live.turn.id)) return refuse("unknown_turn", IMAGE_TOOL.name);
      if (now() >= live.turn.capability.expiresAt) {
        drop(live.turn.id);
        return refuse("expired_turn", IMAGE_TOOL.name);
      }
      const result = await image.post(made, live.signal);
      if (!result.error) live.turn.tools.delivered++;
      return [200, { content: result.content, error: result.error === true }];
    });
    live.queue = run.catch(() => undefined);
    return run;
  }

  async function call(authorization: string | undefined, body: unknown): Promise<[number, Record<string, unknown>]> {
    if (!authorized(authorization)) return refuse("unauthorized");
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
      if (tool === IMAGE_TOOL.name) return reserve(live, input);
      if (tool === WEB_SEARCH_TOOL.name) return reserveSearch(live, input);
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
    if (path !== BRIDGE_PATH && path !== IMAGE_PATH && path !== SEARCH_PATH) return send(response, 404, { error: "not_found" });
    const limit = path === IMAGE_PATH ? IMAGE_BODY_LIMIT : BODY_LIMIT;
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      return send(response, 405, { error: "method_not_allowed" });
    }
    if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) return send(response, 415, { error: "unsupported_media_type" });
    // An image's body is large: nobody without the secret gets to make the bot hold one.
    if (path === IMAGE_PATH && !authorized(request.headers.authorization)) {
      send(response, ...refuse("unauthorized"));
      request.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        send(response, 413, { error: "too_large" });
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > limit) return;
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(response, ...refuse("bad_request"));
      }
      const { authorization } = request.headers;
      const answered = path === IMAGE_PATH ? deliver(authorization, body) : path === SEARCH_PATH ? Promise.resolve().then(() => deliverSearch(authorization, body)) : call(authorization, body);
      answered.then(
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
        searches: new Map(),
        turn: {
          id,
          capability,
          tools: newTurn(request),
          ended: () => live.ended,
          making: () => (live.image !== undefined && !live.image.settled) || [...live.searches.values()].some((search) => !search.settled),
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
