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

const PACIFIC_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });

/** The day Google's daily quotas count in, YYYY-MM-DD: they reset at midnight Pacific time. */
export function quotaDay(now: number): string {
  return PACIFIC_DAY.format(now);
}

const HOUR = 60 * 60_000;

/** When the next quota day starts. Pacific midnight is always on the hour, also across daylight saving time. */
export function nextQuotaDay(now: number): number {
  const today = quotaDay(now);
  let at = Math.ceil((now + 1) / HOUR) * HOUR;
  while (quotaDay(at) === today) at += HOUR;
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
export function createBudget(store: Store, dailyLimit: number) {
  let restingUntil = 0;
  /** Whether the rest lasts until the next quota day, so members hear "tomorrow" rather than "later". */
  let restingForTheDay = false;

  return {
    /** Counts a request when one may be sent now. */
    spend(now: number): Spend {
      if (now < restingUntil) return { ok: false, reason: restingForTheDay ? "daily" : "resting", until: restingUntil };
      const day = quotaDay(now);
      if (store.chatUsage(day).requests >= dailyLimit) return { ok: false, reason: "daily", until: nextQuotaDay(now) };
      store.countChatRequest(day);
      return { ok: true };
    },

    /** After a 429: rest until the next quota day when the day's quota is gone, or for as long as Google asked. */
    rest(error: ModelError, now: number): number {
      store.countChatQuotaError(quotaDay(now));
      const until = error.daily ? nextQuotaDay(now) : now + (error.retryAfterMs ?? DEFAULT_REST_MS);
      if (until >= restingUntil) {
        restingUntil = until;
        restingForTheDay = error.daily;
      }
      return restingUntil;
    },

    status(now: number): ChatStatus {
      return { ...store.chatUsage(quotaDay(now)), limit: dailyLimit, restingUntil: now < restingUntil ? restingUntil : undefined };
    },
  };
}

export type Budget = ReturnType<typeof createBudget>;
