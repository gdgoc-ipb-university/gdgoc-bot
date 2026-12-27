import { SiteApiError, parseRetryAfter, type SiteApiErrorKind } from "./api.ts";
import { ShapeError, array, boolean, day, nullable, number, object, oneOf, optional, string, type Check, type Checked } from "./shape.ts";
import type { DmEvent, DmResult } from "../store/dms.ts";
import type { ActivityCounts, ChangeBy, SiteFactFields } from "../store/sync.ts";

/**
 * A client for the site's Gogo sync API (#129), as gdgoc-web `docs/GOGO.md` describes it: the
 * community memory, trusted teachers, channel settings and daily counts. Every answer is
 * checked before anything uses it, and errors name the endpoint, never the key or a value.
 */

export const GOGO_SYNC_TIMEOUT_MS = 10_000;

const fact = object({
  id: string,
  ref: nullable(string),
  kind: oneOf("fact", "rule"),
  text: string,
  topic: string,
  source: oneOf("staff", "trusted", "member"),
  teacherId: nullable(string),
  triggers: array(string),
  pinned: boolean,
  createdAt: number,
  lastUsedAt: number,
  version: number,
});
const teacher = object({ discordId: string, name: nullable(string), allowedAt: number, version: number });
const channel = object({
  id: string,
  reads: boolean,
  chimes: boolean,
  liveliness: oneOf("quiet", "normal", "lively"),
  paused: boolean,
  pausedUntil: nullable(number),
  version: number,
});
const stamped = { storeId: string, serverTime: number };

const changes = object({
  since: number,
  version: number,
  more: boolean,
  reset: boolean,
  facts: array(fact),
  deletedFacts: array(object({ id: string, ref: nullable(string), version: number })),
  teachers: array(teacher),
  removedTeachers: array(object({ discordId: string, version: number })),
  channels: array(channel),
  channelsConfigured: boolean,
  ...stamped,
});
const factResult = object({
  status: oneOf("created", "updated", "deleted", "touched", "conflict", "gone", "rejected"),
  id: optional(string),
  ref: optional(nullable(string)),
  version: optional(number),
  fact: optional(fact),
  reason: optional(string),
});
const teacherResult = object({
  discordId: string,
  status: oneOf("allowed", "removed", "unchanged", "conflict"),
  version: number,
  allowed: optional(boolean),
});
const responses = {
  changes,
  facts: object({ results: array(factResult), ...stamped }),
  teachers: object({ results: array(teacherResult), ...stamped }),
  channels: object({ known: number, ...stamped }),
  activity: object({ days: number, skipped: array(day), ...stamped }),
  import: object({
    facts: array(object({ ref: string, status: oneOf("created", "rejected"), id: optional(string), version: optional(number), reason: optional(string) })),
    teachers: number,
    ...stamped,
  }),
  dms: object({
    replies: array(object({ id: string, userId: string, text: string })),
    takeovers: array(object({ userId: string, until: number })),
    ...stamped,
  }),
  imported: object({ error: oneOf("already_imported"), facts: array(object({ ref: string, id: string })) }),
};

export type SiteFact = Checked<typeof fact>;
export type SiteTeacher = Checked<typeof teacher>;
export type SiteChannel = Checked<typeof channel>;
export type SiteChanges = Checked<typeof changes>;
export type FactResult = Checked<typeof factResult>;
export type TeacherResult = Checked<typeof teacherResult>;
export type ImportAnswer = { already: false; answer: Checked<typeof responses.import> } | { already: true; facts: Checked<typeof responses.imported>["facts"] };

/** A change as the site takes it on `POST facts`. */
export type FactPush =
  | { op: "create"; ref: string; fact: SiteFactFields; by: ChangeBy }
  | ({ op: "update"; baseVersion: number; fact: Omit<SiteFactFields, "createdAt" | "lastUsedAt">; by: ChangeBy } & FactName)
  | ({ op: "delete"; baseVersion: number; reason: "removed" | "expired" | "full"; by: ChangeBy } & FactName)
  | ({ op: "touch"; lastUsedAt: number } & FactName);
/** A fact is named by exactly one of its site id or its ref. */
export type FactName = { id: string; ref?: never } | { ref: string; id?: never };

export type TeacherPush = { op: "allow"; discordId: string; name: string | null; by: string; baseVersion: number } | { op: "remove"; discordId: string; by: string | null; reason?: "left"; baseVersion: number };

export interface ChannelReport {
  id: string;
  name: string;
  category: string | null;
  position: number;
  envChat: boolean;
}

export interface ActivityDay {
  day: string;
  channels: (ActivityCounts & { channelId: string })[];
  limits?: Record<string, { used: number; cap: number }>;
}

export interface ImportBody {
  facts: { ref: string; fact: SiteFactFields }[];
  teachers: { discordId: string; name: string | null; allowedAt: number; by: string | null }[];
}

export interface GogoSync {
  changes(since: number): Promise<SiteChanges>;
  pushFacts(changes: readonly FactPush[]): Promise<Checked<typeof responses.facts>>;
  pushTeachers(changes: readonly TeacherPush[]): Promise<Checked<typeof responses.teachers>>;
  channels(channels: readonly ChannelReport[]): Promise<Checked<typeof responses.channels>>;
  activity(days: readonly ActivityDay[]): Promise<Checked<typeof responses.activity>>;
  /** DM events and what became of staff replies (gdgoc-web#929); the replies waiting and the conversations staff hold come back. */
  dms(push: { events: readonly DmEvent[]; results: readonly DmResult[] }): Promise<Checked<typeof responses.dms>>;
  /** The one-time import; a second call's 409 comes back as the site's ref-to-id map. */
  import(body: ImportBody): Promise<ImportAnswer>;
}

export interface GogoSyncOptions {
  /** The site's origin, `SITE_API_URL`. */
  url: string;
  /** `SITE_SYNC_KEY`, the site's `BOT_SYNC_KEY`. */
  key: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => number;
  /** Aborted when the bot stops: the request in flight and every later one fail as `stopped` rather than hold it up. */
  stopping?: AbortSignal;
}

/** A push answers one result per change, in order; fewer or more can't be matched up, so the changes wait. */
function oneEach<T extends { results: readonly unknown[] }>(check: Check<T>, sent: number): Check<T> {
  return (value, path) => {
    const answer = check(value, path);
    if (answer.results.length !== sent) throw new ShapeError(`${path}.results`, `one result for each of the ${sent} changes`);
    return answer;
  };
}

export function createGogoSync({ url, key, fetch = globalThis.fetch, timeoutMs = GOGO_SYNC_TIMEOUT_MS, now = Date.now, stopping }: GogoSyncOptions): GogoSync {
  async function call<T>(name: string, init: { method: "GET" | "POST"; query?: string; body?: unknown }, check: Check<T>, conflict?: (body: unknown) => T): Promise<T> {
    const endpoint = `/bot/v1/gogo/${name}`;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = stopping ? AbortSignal.any([timeout, stopping]) : timeout;
    const fail = (kind: SiteApiErrorKind, detail: string, extra?: ConstructorParameters<typeof SiteApiError>[3]) => new SiteApiError(kind, endpoint, detail, extra);
    const lost = (cause: unknown) => {
      if (stopping?.aborted) return fail("stopped", "was given up on, as the bot is stopping", { cause });
      return timeout.aborted ? fail("timeout", `did not answer within ${timeoutMs} ms`, { cause }) : fail("network", "could not be reached", { cause });
    };
    let response: Response;
    try {
      response = await fetch(url + endpoint + (init.query ?? ""), {
        method: init.method,
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal,
      });
    } catch (error) {
      throw lost(error);
    }
    const { status } = response;
    const read = async (): Promise<unknown> => {
      try {
        return await response.json();
      } catch (error) {
        if (signal.aborted) throw lost(error);
        throw fail("invalid", "answered with something other than JSON", { status });
      }
    };
    const checked = <U>(body: unknown, shape: Check<U>): U => {
      try {
        return shape(body, "");
      } catch (error) {
        if (!(error instanceof ShapeError)) throw error;
        throw fail("invalid", `answered with a malformed response: ${error.message}`, { status });
      }
    };
    if (status === 409 && conflict) return conflict(await read());
    if (!response.ok) {
      response.body?.cancel().catch(() => undefined);
      const answered = `answered ${status}`;
      if (status === 401) throw fail("unauthorized", answered, { status });
      if (status === 429) throw fail("rate_limited", answered, { status, retryAfterMs: parseRetryAfter(response.headers.get("Retry-After"), now()) });
      if (status === 503) throw fail("unavailable", answered, { status });
      throw fail(status >= 500 ? "server" : "request", answered, { status });
    }
    return checked(await read(), check);
  }

  return {
    changes: (since) =>
      Number.isSafeInteger(since) && since >= 0 ? call("changes", { method: "GET", query: `?since=${since}` }, changes) : Promise.reject(new RangeError("since must be a whole, non-negative version")),
    pushFacts: (list) => call("facts", { method: "POST", body: { changes: list } }, oneEach(responses.facts, list.length)),
    pushTeachers: (list) => call("teachers", { method: "POST", body: { changes: list } }, oneEach(responses.teachers, list.length)),
    channels: (list) => call("channels", { method: "POST", body: { channels: list } }, responses.channels),
    activity: (days) => call("activity", { method: "POST", body: { days } }, responses.activity),
    // The site lets staff start a chat only while the bot says it sends the notice before their message (gdgoc-web#947).
    dms: (push) => call("dms", { method: "POST", body: { ...push, startsDms: true } }, responses.dms),
    import: (body) =>
      call<ImportAnswer>(
        "import",
        { method: "POST", body },
        (value, path) => ({ already: false, answer: responses.import(value, path) }),
        (value) => {
          try {
            return { already: true, facts: responses.imported(value, "").facts };
          } catch (error) {
            if (!(error instanceof ShapeError)) throw error;
            throw new SiteApiError("invalid", "/bot/v1/gogo/import", `answered 409 with a malformed body: ${error.message}`, { status: 409 });
          }
        },
      ),
  };
}
