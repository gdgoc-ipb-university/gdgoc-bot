import { PACIFIC, createLimits, quotaDay, type Limits, type QuotaZone, type Window } from "./limits.ts";
import { DECISIONS, REACTIONS } from "./prompt.ts";

/**
 * How the chat decides on messages in its channels that don't mention it or reply to it
 * (#92): code drops only what is plainly for someone else, and a short triage request lets
 * the model choose a reply, an emoji or silence. Only a reply pays for a full answer.
 */

/** The share of `CHAT_DAILY_LIMIT` that answers to messages without a mention may use; explicit questions keep the rest. */
export const FOLLOW_SHARE = 0.25;
/** Answers without a mention, per person and per channel, so a busy channel can't make the bot chatty. */
export const FOLLOWING: Record<"person" | "channel", readonly Window[]> = {
  person: [
    { max: 5, windowMs: 60_000 },
    { max: 15, windowMs: 60 * 60_000 },
  ],
  channel: [{ max: 3, windowMs: 60_000 }],
};
/**
 * Requests in the last minute, explicit ones included, from which messages without a mention
 * wait: explicit questions keep the rest of the 8 a minute that `LIMITS.all` allows in all.
 */
export const FOLLOW_ROOM = 6;

/** Triage requests per person, per channel and in all, a minute; a flood waits rather than spends. */
export const TRIAGING: Record<"person" | "channel" | "all", readonly Window[]> = {
  person: [{ max: 6, windowMs: 60_000 }],
  channel: [{ max: 12, windowMs: 60_000 }],
  all: [{ max: 30, windowMs: 60_000 }],
};
/** The messages before it that a triage request sees, the bot's own among them. */
export const TRIAGE_CONTEXT = 10;
/** The share of `CHAT_TRIAGE_DAILY_LIMIT` one person's messages may use a day, so no one chatting deafens the bot for everyone. */
export const TRIAGE_PERSON_SHARE = 0.1;

/**
 * Why a message in a chat channel that doesn't mention the bot is for someone else, before
 * any request: a mention of someone else, a role or everyone, or a reply to someone else's
 * message. A reply to one's own message points at it, so it may still be for the bot.
 */
export function elsewhere(input: {
  authorId: string;
  botId: string;
  mentioned: readonly string[];
  repliedTo: string | undefined;
  everyone: boolean;
  /** Roles it mentions, the bot's own managed role left out: that one calls the bot. */
  roles: number;
}): boolean {
  const { authorId, botId, mentioned, repliedTo } = input;
  return input.everyone || input.roles > 0 || mentioned.some((id) => id !== botId && id !== authorId) || (repliedTo !== undefined && repliedTo !== botId && repliedTo !== authorId);
}

/**
 * Limits for full answers to messages without a mention, so explicit questions keep
 * priority: the `FOLLOWING` windows, none while the last minute's requests reach
 * `FOLLOW_ROOM`, at most `FOLLOW_SHARE` of the daily limit, and none once the day's requests
 * leave only that share. Each one taken counts in `all`, the explicit questions' limit for
 * every request together. Triage counts in neither: chatter can't spend the day's answers.
 */
export function createFollowBudget(dailyLimit: number, all: Pick<Limits, "load" | "note">, zone: QuotaZone = PACIFIC) {
  const windows = createLimits({ ...FOLLOWING, all: [] });
  const share = Math.floor(dailyLimit * FOLLOW_SHARE);
  let day = "";
  let used = 0;

  const roll = (now: number) => {
    if (quotaDay(now, zone) === day) return;
    day = quotaDay(now, zone);
    used = 0;
  };

  return {
    /** Whether the day and the minute still have room, taking nothing: checked before a triage request is spent. */
    room(now: number, requestsToday: number): boolean {
      roll(now);
      return used < share && requestsToday < dailyLimit - share && all.load(now) < FOLLOW_ROOM;
    },
    take(personId: string, channelId: string, now: number, requestsToday: number): boolean {
      if (!this.room(now, requestsToday)) return false;
      if (!windows.take(personId, channelId, now).ok) return false;
      all.note(now);
      used++;
      return true;
    },
    sweep(now: number): void {
      windows.sweep(now);
    },
  };
}

/**
 * Triage requests: `dailyLimit` per quota day, `CHAT_TRIAGE_DAILY_LIMIT`, at most
 * `TRIAGE_PERSON_SHARE` of it for one person, and the `TRIAGING` windows. In memory only: a
 * restart forgets the day's count, which costs a few cents at most.
 */
export function createTriageBudget(dailyLimit: number, zone: QuotaZone = PACIFIC) {
  const windows = createLimits(TRIAGING);
  const perPerson = Math.max(1, Math.ceil(dailyLimit * TRIAGE_PERSON_SHARE));
  let day = "";
  let used = 0;
  const byPerson = new Map<string, number>();

  return {
    /** The day's triage requests so far (#129). */
    used: (now: number) => (quotaDay(now, zone) === day ? used : 0),
    take(personId: string, channelId: string, now: number): boolean {
      if (quotaDay(now, zone) !== day) {
        day = quotaDay(now, zone);
        used = 0;
        byPerson.clear();
      }
      const theirs = byPerson.get(personId) ?? 0;
      if (used >= dailyLimit || theirs >= perPerson || !windows.take(personId, channelId, now).ok) return false;
      used++;
      byPerson.set(personId, theirs + 1);
      return true;
    },
    sweep(now: number): void {
      windows.sweep(now);
    },
  };
}

export type Decision =
  | { kind: "reply"; text: string; untagged?: true }
  | { kind: "react"; emoji: string }
  | { kind: "silent"; why: "chosen" | "untagged" | "empty" | "emoji" | "quiet" };

const TAGS = /\[(?:balas|reaksi|diam|ikut)\]/gi;

/**
 * The model's decision on a message in a channel, from the tag on its first line: a reply,
 * an emoji from `REACTIONS`, or silence. Untagged text is a reply: the message was for the
 * bot, or triage judged it so, and it mustn't lose its answer to a forgotten tag.
 */
export function decide(answer: string): Decision {
  const tag = /^\s*(\[(?:balas|reaksi|diam)\])/i.exec(answer)?.[1]?.toLowerCase();
  const rest = answer.replace(/^\s*\[[a-z]+\]/i, "");
  if (tag === DECISIONS.react) return reaction(rest);
  if (tag === DECISIONS.silent) return { kind: "silent", why: "chosen" };
  const text = (tag === DECISIONS.reply ? rest : answer).replaceAll(TAGS, "").trim();
  if (!text) return { kind: "silent", why: "empty" };
  return tag === undefined ? { kind: "reply", text, untagged: true } : { kind: "reply", text };
}

/** Triage's decision; `chime` when it may join a conversation not for the bot (#119). */
export type Triaged = Decision | { kind: "chime" };

/**
 * Triage's decision: a reply to write, an emoji, silence, or, when it was offered the choice,
 * joining in (#119). Nobody asked, so anything untagged is silence, and so is `[ikut]` unoffered.
 */
export function triaged(answer: string, chime = false): Triaged {
  const tag = /^\s*(\[(?:balas|reaksi|diam|ikut)\])/i.exec(answer)?.[1]?.toLowerCase();
  if (tag === DECISIONS.reply) return { kind: "reply", text: "" };
  if (tag === DECISIONS.chime) return chime ? { kind: "chime" } : { kind: "silent", why: "untagged" };
  if (tag === DECISIONS.react) return reaction(answer.replace(/^\s*\[[a-z]+\]/i, ""));
  return { kind: "silent", why: tag === DECISIONS.silent ? "chosen" : "untagged" };
}

function reaction(rest: string): Decision {
  const line = rest.split("\n")[0] ?? "";
  const emoji = REACTIONS.find((choice) => line.includes(choice.replaceAll("️", "")));
  return emoji ? { kind: "react", emoji } : { kind: "silent", why: "emoji" };
}
