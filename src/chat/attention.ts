import { createLimits, quotaDay, type Limits, type Window } from "./limits.ts";

/** After the bot speaks in a channel, how long it may answer there without a mention. */
export const FOLLOW_WINDOW_MS = 10 * 60_000;
/** How long a message without a mention waits for more from the same person before the chat weighs it. */
export const SETTLE_MS = 2_000;
/** The share of `CHAT_DAILY_LIMIT` that messages without a mention may use; explicit questions keep the rest. */
export const FOLLOW_SHARE = 0.25;
/**
 * From the person the bot just answered in that channel or thread, talking on: a message every
 * 12 seconds or so, the 2-second pause having made each burst one.
 */
export const TALKING: readonly Window[] = [
  { max: 5, windowMs: 60_000 },
  { max: 15, windowMs: 60 * 60_000 },
];
/** From anyone else joining in: one per channel per 30 seconds, so a busy channel can't make the bot chatty. */
export const JOINING: readonly Window[] = [{ max: 1, windowMs: 30_000 }];
/**
 * Requests in the last minute, explicit ones included, from which messages without a mention
 * wait: explicit questions keep the rest of the 8 a minute that `LIMITS.all` allows in all.
 */
export const FOLLOW_ROOM = 6;

/** Words that close a turn rather than open one. */
const ACKNOWLEDGEMENT = /^(?:ok\w*|sip\w*|siap\w*|noted|y[ao]?|ya+h?|iy\w*|oh+|o+|hm+|nah|wk\w*|(?:ha)+\w*|(?:he)+\w*|mantap\w*|nice|gas+|makasih\w*|thanks?|thx|ty)$/i;

export type Weighing = { ok: true; why: "window" | "name" } | { ok: false; why: "quiet" | "elsewhere" | "brief" };

/**
 * Whether the chat weighs a message that doesn't mention it or reply to it, before any
 * request: only while the bot is part of the conversation, because it spoke there in the
 * last 10 minutes or is named, and never when the message is for someone else or only
 * closes a turn.
 */
export function weigh(input: { text: string; name: string; botSpokeAt: number | undefined; now: number; forOthers: boolean }): Weighing {
  if (input.forOthers) return { ok: false, why: "elsewhere" };
  const words: string[] = input.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || (words.length <= 3 && words.every((word) => ACKNOWLEDGEMENT.test(word)))) return { ok: false, why: "brief" };
  if (words.includes(input.name.toLowerCase())) return { ok: true, why: "name" };
  if (input.botSpokeAt !== undefined && input.now - input.botSpokeAt <= FOLLOW_WINDOW_MS) return { ok: true, why: "window" };
  return { ok: false, why: "quiet" };
}

/**
 * Limits for messages without a mention, so explicit questions keep priority: `TALKING` for
 * the person the bot just answered there, `JOINING` per channel for anyone else, none while
 * the last minute's requests reach `FOLLOW_ROOM`, at most `FOLLOW_SHARE` of the daily limit,
 * and none once the day's requests leave only that share. Each one taken counts in `all`,
 * the explicit questions' limit for every request together.
 */
export function createFollowBudget(dailyLimit: number, all: Pick<Limits, "load" | "note">) {
  const talking = createLimits({ person: TALKING, channel: [], all: [] });
  const joining = createLimits({ person: [], channel: JOINING, all: [] });
  const share = Math.floor(dailyLimit * FOLLOW_SHARE);
  let day = "";
  let used = 0;

  return {
    take(personId: string, channelId: string, now: number, requestsToday: number, answeredLast: boolean): boolean {
      if (quotaDay(now) !== day) {
        day = quotaDay(now);
        used = 0;
      }
      if (used >= share || requestsToday >= dailyLimit - share || all.load(now) >= FOLLOW_ROOM) return false;
      if (!(answeredLast ? talking : joining).take(personId, channelId, now).ok) return false;
      all.note(now);
      used++;
      return true;
    },
    sweep(now: number): void {
      talking.sweep(now);
      joining.sweep(now);
    },
  };
}
