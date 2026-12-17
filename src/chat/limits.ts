import type { ChatUsage, Store } from "../store/store.ts";
import type { ModelError } from "./gemini.ts";

export interface Window {
  max: number;
  windowMs: number;
}

/**
 * How often the chat answers, under the free tier's quota of about 10 requests a minute
 * (ADR 0005). A message over a limit isn't sent to the model; the first one is told why.
 * `all` counts every request, those for messages without a mention too (`attention.ts`).
 */
export const LIMITS = {
  person: [
    { max: 3, windowMs: 60_000 },
    { max: 15, windowMs: 60 * 60_000 },
  ],
  channel: [{ max: 6, windowMs: 60_000 }],
  all: [{ max: 8, windowMs: 60_000 }],
} as const satisfies Record<string, readonly Window[]>;

export type LimitScope = keyof typeof LIMITS;

export type Allowance = { ok: true } | { ok: false; scope: LimitScope; notify: boolean };

/**
 * Sliding windows per person, per channel and for all of them together, in memory only:
 * a restart forgets them, and the ids never leave the process.
 */
export function createLimits(limits: Record<LimitScope, readonly Window[]> = LIMITS) {
  const seen = new Map<string, number[]>();
  const told = new Map<string, number>();
  const longest = Math.max(...Object.values(limits).flat().map((window) => window.windowMs));

  const recent = (key: string, now: number) => (seen.get(key) ?? []).filter((at) => at > now - longest);
  const over = (key: string, windows: readonly Window[], now: number) => {
    const times = recent(key, now);
    return windows.find((window) => times.filter((at) => at > now - window.windowMs).length >= window.max);
  };

  return {
    /** Counts the message when it may be answered; otherwise says which limit, and whether to say so. */
    take(personId: string, channelId: string, now: number): Allowance {
      const keys: [LimitScope, string, string][] = [
        ["person", `person:${personId}`, `person:${personId}`],
        ["channel", `channel:${channelId}`, `channel:${channelId}`],
        // Each channel hears once that the bot is busy everywhere.
        ["all", "all", `all:${channelId}`],
      ];
      for (const [scope, key, notice] of keys) {
        const window = over(key, limits[scope], now);
        if (!window) continue;
        const notify = (told.get(notice) ?? -Infinity) <= now - window.windowMs;
        if (notify) told.set(notice, now);
        return { ok: false, scope, notify };
      }
      for (const [, key] of keys) seen.set(key, [...recent(key, now), now]);
      return { ok: true };
    },

    /** How many requests the window of all of them held in the last minute, those noted included. */
    load(now: number): number {
      return recent("all", now).filter((at) => at > now - 60_000).length;
    },

    /** Counts a request that went through limits of its own, so the window of all of them covers it. */
    note(now: number): void {
      seen.set("all", [...recent("all", now), now]);
    },

    /** Forgets everything older than the longest window. */
    sweep(now: number): void {
      for (const key of seen.keys()) {
        const times = recent(key, now);
        if (times.length > 0) seen.set(key, times);
        else seen.delete(key);
      }
      for (const [key, at] of told) if (at <= now - longest) told.delete(key);
    },
  };
}

export type Limits = ReturnType<typeof createLimits>;

/**
 * Requests per person per quota day, `CHAT_USER_DAILY_LIMIT`, with a mention or without. In
 * memory only, like the windows: a restart forgets it, and `CHAT_DAILY_LIMIT` still holds.
 */
export function createPersonDaily(max: number, zone: QuotaZone = PACIFIC) {
  let day = "";
  const counts = new Map<string, number>();
  const told = new Set<string>();
  const roll = (now: number) => {
    const today = quotaDay(now, zone);
    if (today === day) return;
    day = today;
    counts.clear();
    told.clear();
  };

  return {
    /** Whether this person may still cause a request today. */
    allows(personId: string, now: number): boolean {
      roll(now);
      return (counts.get(personId) ?? 0) < max;
    },
    /** True once a day per person: whether to tell them they've had today's. */
    tell(personId: string, now: number): boolean {
      roll(now);
      if (told.has(personId)) return false;
      told.add(personId);
      return true;
    },
    /** Counts a request that was sent for them. */
    count(personId: string, now: number): void {
      roll(now);
      counts.set(personId, (counts.get(personId) ?? 0) + 1);
    },
  };
}

/**
 * The bot counts days in Pacific time for Gemini, UTC for OpenRouter and ExosAI, and WIB for
 * Anthropic and ChatGPT.
 */
export type QuotaZone = "America/Los_Angeles" | "UTC" | "Asia/Jakarta";
export const PACIFIC: QuotaZone = "America/Los_Angeles";
export const WIB: QuotaZone = "Asia/Jakarta";

const DAYS = new Map<QuotaZone, Intl.DateTimeFormat>();

/** The day a daily quota counts in, YYYY-MM-DD, by default Google's. */
export function quotaDay(now: number, zone: QuotaZone = PACIFIC): string {
  let format = DAYS.get(zone);
  if (!format) DAYS.set(zone, (format = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return format.format(now);
}

const HOUR = 60 * 60_000;

/** When the next quota day starts. Midnight in every zone is always on the hour, also across daylight saving time. */
export function nextQuotaDay(now: number, zone: QuotaZone = PACIFIC): number {
  const today = quotaDay(now, zone);
  let at = Math.ceil((now + 1) / HOUR) * HOUR;
  while (quotaDay(at, zone) === today) at += HOUR;
  return at;
}

/** Without a delay from Google, a rate limit is tried again after this. */
export const DEFAULT_REST_MS = 60_000;

export type Spend = { ok: true } | { ok: false; reason: "daily" | "resting"; until: number };

/** What /status shows of the chat. */
export interface ChatStatus extends ChatUsage {
  limit: number;
  /** Set while the bot waits out a quota error. */
  restingUntil: number | undefined;
}

/**
 * The requests the chat may still send today: `CHAT_DAILY_LIMIT` per quota day, counted in
 * the store so a restart doesn't reset it, and none at all while Google asked to wait.
 */
export function createBudget(store: Store, dailyLimit: number, zone: QuotaZone = PACIFIC) {
  let restingUntil = 0;
  /** Whether the rest lasts until the next quota day, so members hear "tomorrow" rather than "later". */
  let restingForTheDay = false;

  return {
    /** Counts a request when one may be sent now. */
    spend(now: number): Spend {
      if (now < restingUntil) return { ok: false, reason: restingForTheDay ? "daily" : "resting", until: restingUntil };
      const day = quotaDay(now, zone);
      if (store.chatUsage(day).requests >= dailyLimit) return { ok: false, reason: "daily", until: nextQuotaDay(now, zone) };
      store.countChatRequest(day);
      return { ok: true };
    },

    /** Counts a request that went out within an answer already paid for, such as the note tool's second round. */
    note(now: number): void {
      store.countChatRequest(quotaDay(now, zone));
    },

    /** Rest for the requested delay, or until the next quota day for a daily limit. */
    rest(error: ModelError, now: number): number {
      store.countChatQuotaError(quotaDay(now, zone));
      let until = error.daily ? nextQuotaDay(now, zone) : now + (error.retryAfterMs ?? DEFAULT_REST_MS);
      // ExosAI's model allowance can reset later than our UTC day.
      if (error.daily && error.provider === "exosai" && error.retryAfterMs !== undefined) until = Math.max(until, now + error.retryAfterMs);
      if (until >= restingUntil) {
        restingUntil = until;
        restingForTheDay = error.daily;
      }
      return restingUntil;
    },

    status(now: number): ChatStatus {
      return { ...store.chatUsage(quotaDay(now, zone)), limit: dailyLimit, restingUntil: now < restingUntil ? restingUntil : undefined };
    },
  };
}

export type Budget = ReturnType<typeof createBudget>;

/** Web searches through Hermes (#269, ADR 0034) one person may have per WIB day, and one turn may make. */
export const SEARCHES_PER_PERSON = 50;
export const SEARCHES_PER_TURN = 2;

export type DailyMarks = Pick<Store, "mark" | "addMark">;

/** Allowed and counted, with a way to give it back; or which cap refused it. */
export type DailyTake = { ok: true; giveBack(): void } | { ok: false; cap: "member" | "server" };

/** Caps per person and for the whole server per WIB day, as for images (#251) and web searches (#269). */
export interface DailyCaps {
  /** Counts one for the person when both caps allow it. */
  take(person: string, at: number): DailyTake;
  /** Today's count for the whole server, and the cap, for /status. */
  status(at: number): { made: number; limit: number };
}

/**
 * Counts `kind` per person and for the server per WIB day in the store's marks, so a restart
 * forgets neither: `<kind>:<person>:<day>` and `<kind>:count:<day>`.
 */
export function createDailyCaps(marks: DailyMarks, kind: string, dailyLimit: number, perPerson: number): DailyCaps {
  const serverKey = (day: string) => `${kind}:count:${day}`;
  const personKey = (person: string, day: string) => `${kind}:${person}:${day}`;

  return {
    take(person, at) {
      const day = quotaDay(at, WIB);
      const mine = personKey(person, day);
      const all = serverKey(day);
      if ((marks.mark(mine, at) ?? 0) >= perPerson) return { ok: false, cap: "member" };
      if ((marks.mark(all, at) ?? 0) >= dailyLimit) return { ok: false, cap: "server" };
      const until = nextQuotaDay(at, WIB);
      marks.addMark(mine, 1, until, at);
      marks.addMark(all, 1, until, at);
      let given = false;
      return {
        ok: true,
        // Back to the day it was taken on, whenever that is.
        giveBack() {
          if (given) return;
          given = true;
          marks.addMark(mine, -1, until, at);
          marks.addMark(all, -1, until, at);
        },
      };
    },

    status(at) {
      return { made: marks.mark(serverKey(quotaDay(at, WIB)), at) ?? 0, limit: dailyLimit };
    },
  };
}
