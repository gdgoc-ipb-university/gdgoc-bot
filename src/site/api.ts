import type { SiteApiConfig } from "../config.ts";
import { ShapeError, array, boolean, day, link, nullable, number, object, oneOf, optional, string, type Check, type Checked } from "./shape.ts";

/**
 * A client for the site's read-only bot API (gdgoc-web#259), as gdgoc-web's
 * `docs/BOT_API.md` describes it. Every response is checked against that document
 * before anything uses it, and lists are cached in memory only as long as the site's
 * `Cache-Control` allows, so nothing older is ever returned as current.
 */
export interface SiteApi {
  programs(): Promise<SitePrograms>;
  events(): Promise<SiteEvents>;
  cohorts(): Promise<SiteCohorts>;
  /** Open tasks members can see, soonest deadline first, then those without one. */
  tasks(): Promise<SiteTasks>;
  /** Tasks and events changed after `since` (epoch ms); pass `next` as the following `since`. */
  changes(since: number): Promise<SiteChanges>;
  /** Whether someone new can become a member on the site now (gdgoc-web#464). */
  memberOprec(): Promise<SiteMemberOprecResponse>;
  /**
   * Gogo's community memory searched by meaning and by words (#159, gdgoc-web#489): the query goes
   * in a POST body, never the URL, and the answer is never cached.
   */
  searchMemory(query: string, limit?: number): Promise<SiteMemorySearch>;
  /**
   * Whether this Discord id is linked, to an onboarded member, and its team's category this
   * season (#203, gdgoc-web#630). An unlinked, deactivated or deleted account answers
   * `linked: false`. Never cached: the site says `no-store`.
   */
  discordStatus(discordId: string): Promise<SiteDiscordStatusResponse>;
  /**
   * Tech League as its pages show it (#207, gdgoc-web#674): windows, fees, categories with their guidebooks and
   * templates, withdrawal, the FAQ. Built from the site's own files, so a release changes it; cached five minutes.
   */
  league(): Promise<SiteLeagueResponse>;
  /** One category's guidebook text by its slug, such as `ui-ux-design` (#207). */
  leagueCategory(slug: string): Promise<SiteLeagueCategoryResponse>;
}

/**
 * The page with a program's full schedule (gdgoc-web#538), or null. Sites from before it send none; the bot then
 * links the program's page.
 */
const scheduleUrl: Check<string | null> = (value, path) => nullable(link)(value ?? null, path);
const program = object({ id: string, name: string, description: string, schedule: string, url: nullable(link), scheduleUrl });

/**
 * A `milestone` is a dated step of a program's schedule; an `event` has a page or registration of its own
 * (gdgoc-web#538). Sites from before it send no kind, and every event they serve is a timeline step, so a missing
 * kind is a milestone.
 */
const eventKind: Check<"event" | "milestone"> = (value, path) => optional(oneOf("event", "milestone"))(value, path) ?? "milestone";
const event = object({
  id: string,
  kind: eventKind,
  program: string,
  title: string,
  phase: nullable(string),
  note: nullable(string),
  /** First and last WIB day, equal for a one-day event. */
  start: day,
  end: day,
  /** 00:00 WIB on `start`, and on the day after `end`. */
  startsAt: number,
  endsAt: number,
  url: link,
  updatedAt: nullable(number),
});
const cohort = object({
  id: string,
  slug: string,
  name: string,
  status: oneOf("setup", "active", "ended"),
  roles: array(object({ key: string, name: string })),
  /** Null until the site creates cohort channels (gdgoc-web#244). */
  discordChannelId: nullable(string),
});
const task = object({
  id: string,
  title: string,
  kind: oneOf("regular", "flag"),
  /** `roles` are the cohort role keys it is for, empty for all; null for a community task. */
  cohort: nullable(object({ id: string, name: string, roles: array(string) })),
  /** Both null for a task without a deadline (gdgoc-web#276). Older sites always send a date. */
  dueAt: nullable(number),
  dueAtIso: nullable(string),
  url: link,
  publishedAt: nullable(number),
  updatedAt: number,
});

/** The member open recruitment: owners open and close it in batches; `message` is theirs, `""` when they left none. */
const memberOprec = object({ open: boolean, message: string, updatedAt: nullable(number), url: link });

/** A fact or a teacher's rule the memory search found; `score` is by meaning, null when found by words alone. */
const memoryMatch = object({
  id: string,
  kind: oneOf("fact", "rule"),
  topic: string,
  text: string,
  triggers: array(string),
  source: oneOf("staff", "trusted", "member"),
  pinned: boolean,
  score: nullable(number),
  match: oneOf("meaning", "words", "both"),
});

/** What "Cek status" shows (#203): nothing beyond linked, member yes or no, and the team's category. */
const discordStatus = object({
  linked: boolean,
  /** An active chapter member who finished onboarding: the accounts that get Verified. */
  member: boolean,
  /** The account's team this season; null without one, or when the team withdrew. */
  league: nullable(object({ category: oneOf("software", "uiux", "business"), categoryName: string })),
});

/** WIB days, and the times they open (an opening hour included) and close, as events give theirs. */
const window = object({ start: day, end: day, startsAt: number, endsAt: number });
/** A guidebook's page and its download, or null while Program & Development haven't shared it. */
const guidebook = nullable(object({ url: link, download: nullable(link) }));
const template = object({ label: string, url: link });
/** Tech League's guide (gdgoc-web#674): nobody's contact, no team. The timeline is the events'. */
const league = object({
  url: link,
  theme: string,
  entrants: string,
  teamSize: object({ min: number, max: number }),
  /** When teams form, join and register. */
  registration: window,
  /** When Karya takes uploads. */
  submission: window,
  fees: object({
    per: string,
    /** `price` in rupiah per team, null until it's set. */
    waves: array(object({ key: string, label: string, start: day, end: day, startsAt: number, endsAt: number, price: nullable(number) })),
    payWithinDays: number,
  }),
  categories: array(object({ slug: string, track: string, name: string, summary: string, url: link, guidebook, templates: array(template) })),
  prizes: array(object({ place: string, prize: string })),
  withdrawal: object({ rule: string, kinds: array(object({ kind: string, label: string, template: string, url: link })), statement: string, refund: string }),
  /** The Tanya jawab page's questions, each answer as text with its links in parentheses. */
  faq: array(object({ topic: string, question: string, text: string })),
  links: object({ register: link, schedule: link, faq: link, twibbon: link, help: link, files: link, rubric: nullable(link), helpdesk: nullable(link) }),
});
/** A stage's judging: its aspects by weight, in percent, in parts where the guidebook splits it. */
const judging = object({ parts: array(object({ name: nullable(string), items: array(object({ aspect: string, weight: number, detail: nullable(string) })) })), note: nullable(string) });
/** One category's guidebook, word for word (gdgoc-web#674). */
const leagueCategory = object({
  slug: string,
  track: string,
  name: string,
  url: link,
  summary: string,
  description: string,
  background: string,
  goals: array(string),
  theme: string,
  agentHeading: nullable(string),
  agentRules: array(object({ title: string, text: string })),
  /** What a team hands in for the preliminary: a file's `rule` is its format and size, a link's `hosts` where it may be. */
  works: array(object({ label: string, required: boolean, kind: oneOf("file", "link"), rule: nullable(string), hosts: nullable(array(string)), hint: string })),
  final: string,
  criteria: object({ preliminary: judging, final: judging, note: nullable(string) }),
  guidebook,
  templates: array(template),
});

const responses = {
  programs: object({ programs: array(program), serverTime: number }),
  events: object({ events: array(event), serverTime: number }),
  cohorts: object({ cohorts: array(cohort), serverTime: number }),
  tasks: object({ tasks: array(task), serverTime: number }),
  changes: object({ since: number, next: number, tasks: array(task), events: array(event), serverTime: number }),
  memberOprec: object({ memberOprec, serverTime: number }),
  /** `meaning` is false when the site searched by words only, as when Voyage is down. */
  memorySearch: object({ matches: array(memoryMatch), meaning: boolean, serverTime: number }),
  discordStatus: object({ status: discordStatus, serverTime: number }),
  league: object({ league, serverTime: number }),
  leagueCategory: object({ category: leagueCategory, serverTime: number }),
};

export type SiteProgram = Checked<typeof program>;
export type SiteEvent = Checked<typeof event>;
export type SiteCohort = Checked<typeof cohort>;
export type SiteTask = Checked<typeof task>;
export type SitePrograms = Checked<typeof responses.programs>;
export type SiteEvents = Checked<typeof responses.events>;
export type SiteCohorts = Checked<typeof responses.cohorts>;
export type SiteTasks = Checked<typeof responses.tasks>;
export type SiteChanges = Checked<typeof responses.changes>;
export type SiteMemberOprec = Checked<typeof memberOprec>;
export type SiteMemberOprecResponse = Checked<typeof responses.memberOprec>;
export type SiteMemoryMatch = Checked<typeof memoryMatch>;
export type SiteMemorySearch = Checked<typeof responses.memorySearch>;
export type SiteDiscordStatus = Checked<typeof discordStatus>;
export type SiteDiscordStatusResponse = Checked<typeof responses.discordStatus>;
export type SiteLeague = Checked<typeof league>;
export type SiteLeagueResponse = Checked<typeof responses.league>;
export type SiteLeagueCategory = Checked<typeof leagueCategory>;
export type SiteLeagueCategoryResponse = Checked<typeof responses.leagueCategory>;

/**
 * - `unauthorized`: 401, the key is wrong.
 * - `rate_limited`: 429; `retryAfterMs` says how long the site asked to wait.
 * - `unavailable`: 503, such as a deployment without `BOT_READ_KEY`.
 * - `server`: another 5xx.
 * - `request`: another status, such as 404.
 * - `timeout`, `network`: no answer in time, or none at all.
 * - `invalid`: the answer isn't the JSON the document describes.
 * - `stopped`: the bot is stopping and gave the request up, which is nobody's failure.
 */
export type SiteApiErrorKind = "unauthorized" | "rate_limited" | "unavailable" | "server" | "request" | "timeout" | "network" | "invalid" | "stopped";

/** Names the endpoint and what went wrong, never the key or a value from the response. */
export class SiteApiError extends Error {
  readonly kind: SiteApiErrorKind;
  /** Such as `/bot/v1/tasks`, without the query. */
  readonly endpoint: string;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: SiteApiErrorKind,
    endpoint: string,
    detail: string,
    extra: { status?: number; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(`${endpoint} ${detail}`, { cause: extra.cause });
    this.name = "SiteApiError";
    this.kind = kind;
    this.endpoint = endpoint;
    this.status = extra.status;
    this.retryAfterMs = extra.retryAfterMs;
  }
}

/** Whether the failure may pass by itself, rather than needing someone to fix the key or the site. */
export function isTransient(error: SiteApiError): boolean {
  return error.kind !== "unauthorized" && error.kind !== "request" && error.kind !== "invalid";
}

export const SITE_API_TIMEOUT_MS = 5_000;

/** Matches one memory search asks for (#159); the site takes 1 to 10. */
export const MEMORY_SEARCH_RESULTS = 5;

export interface SiteApiOptions extends SiteApiConfig {
  /** Replaced in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => number;
}

export function createSiteApi(options: SiteApiOptions): SiteApi {
  const { url, key, fetch = globalThis.fetch, timeoutMs = SITE_API_TIMEOUT_MS, now = Date.now } = options;
  const cache = new Map<string, { expiresAt: number; value: unknown }>();

  /** A GET, cached as the site allows; with `post`, a POST of it as JSON, and with `at`, a GET of that path, neither ever cached. */
  async function get<T>(name: string, query: string, check: Check<T>, post?: unknown, at?: string): Promise<T> {
    const endpoint = `/bot/v1/${name}`;
    // `at`, a path with an id in it, is asked for; errors name only the endpoint.
    const path = at ?? endpoint + query;
    for (const [cached, entry] of cache) if (entry.expiresAt <= now()) cache.delete(cached);
    // A look-up by id is about one person: never cached, whatever the site says.
    const cacheable = post === undefined && at === undefined;
    const hit = cacheable ? cache.get(path) : undefined;
    if (hit) return hit.value as T;

    const signal = AbortSignal.timeout(timeoutMs);
    const fail = (kind: SiteApiErrorKind, detail: string, extra?: ConstructorParameters<typeof SiteApiError>[3]) =>
      new SiteApiError(kind, endpoint, detail, extra);
    const lost = (cause: unknown) =>
      signal.aborted
        ? fail("timeout", `did not answer within ${timeoutMs} ms`, { cause })
        : fail("network", "could not be reached", { cause });

    let response: Response;
    try {
      const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
      response = await fetch(
        url + path,
        post === undefined ? { headers, signal } : { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(post), signal },
      );
    } catch (error) {
      throw lost(error);
    }

    const { status } = response;
    if (!response.ok) {
      response.body?.cancel().catch(() => undefined);
      const answered = `answered ${status}`;
      if (status === 401) throw fail("unauthorized", answered, { status });
      if (status === 429) {
        const retryAfterMs = parseRetryAfter(response.headers.get("Retry-After"), now());
        throw fail("rate_limited", answered, { status, retryAfterMs });
      }
      if (status === 503) throw fail("unavailable", answered, { status });
      throw fail(status >= 500 ? "server" : "request", answered, { status });
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (signal.aborted) throw lost(error);
      throw fail("invalid", "answered with something other than JSON", { status });
    }
    let value: T;
    try {
      value = check(body, "");
    } catch (error) {
      if (!(error instanceof ShapeError)) throw error;
      throw fail("invalid", `answered with a malformed response: ${error.message}`, { status });
    }

    const maxAge = parseMaxAge(response.headers.get("Cache-Control"));
    if (maxAge > 0 && cacheable) cache.set(path, { expiresAt: now() + maxAge * 1000, value });
    return value;
  }

  return {
    programs: () => get("programs", "", responses.programs),
    events: () => get("events", "", responses.events),
    cohorts: () => get("cohorts", "", responses.cohorts),
    tasks: () => get("tasks", "", responses.tasks),
    changes: (since) =>
      Number.isSafeInteger(since) && since >= 0
        ? get("changes", `?since=${since}`, responses.changes)
        : Promise.reject(new RangeError("since must be whole, non-negative epoch milliseconds")),
    memberOprec: () => get("member-oprec", "", responses.memberOprec),
    searchMemory: (query, limit = MEMORY_SEARCH_RESULTS) => get("memory/search", "", responses.memorySearch, { query, limit }),
    // Checked before it goes into the path; the endpoint in errors and logs never carries it.
    discordStatus: (discordId) =>
      /^\d{17,20}$/.test(discordId)
        ? get("discord/status", "", responses.discordStatus, undefined, `/bot/v1/discord/${discordId}/status`)
        : Promise.reject(new RangeError("discordId must be a Discord user id")),
    league: () => get("league", "", responses.league),
    leagueCategory: (slug) =>
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
        ? get(`league/categories/${slug}`, "", responses.leagueCategory)
        : Promise.reject(new RangeError("slug must be a category's slug, such as ui-ux-design")),
  };
}

/** Seconds a response may be reused for: `max-age`, or 0 with `no-store`, `no-cache` or neither. */
export function parseMaxAge(header: string | null): number {
  let maxAge = 0;
  for (const directive of (header ?? "").toLowerCase().split(",")) {
    const [name, value] = directive.trim().split("=", 2);
    if (name === "no-store" || name === "no-cache") return 0;
    if (name === "max-age" && value !== undefined && /^\d+$/.test(value)) maxAge = Number(value);
  }
  return maxAge;
}

/** `Retry-After` in milliseconds, from seconds or an HTTP date; undefined when it's missing or unreadable. */
export function parseRetryAfter(header: string | null, now: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
