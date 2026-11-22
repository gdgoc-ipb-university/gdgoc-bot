import { PACIFIC, createLimits, quotaDay, type Limits, type QuotaZone, type Window } from "./limits.ts";
import { DECISIONS, REACTIONS, type Following } from "./prompt.ts";

/** After the bot speaks in a channel, how long it may answer there without a mention. */
export const FOLLOW_WINDOW_MS = 10 * 60_000;
/** How long a bare greeting waits for its writer's next message before the bot waves back. */
export const GREETING_WAIT_MS = 2_000;
/** The bot waves back at one person in one channel at most this often. */
export const WAVE_GAP_MS = 60_000;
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

/** Triage requests per person, per channel and in all, a minute; a flood waits rather than spends. */
export const TRIAGING: Record<"person" | "channel" | "all", readonly Window[]> = {
  person: [{ max: 6, windowMs: 60_000 }],
  channel: [{ max: 12, windowMs: 60_000 }],
  all: [{ max: 30, windowMs: 60_000 }],
};
/** The messages before it that a triage request sees, the bot's own among them. */
export const TRIAGE_CONTEXT = 10;

/**
 * Why a message in a chat channel that doesn't mention the bot is for someone else, before
 * any request: a mention of someone else, a role or everyone, or a reply to someone else's
 * message. A reply to one's own message points at it, so it may still be for the bot.
 */
export function elsewhere(input: { authorId: string; botId: string; mentioned: readonly string[]; repliedTo: string | undefined; everyone: boolean; roles: number }): boolean {
  const { authorId, botId, mentioned, repliedTo } = input;
  return input.everyone || input.roles > 0 || mentioned.some((id) => id !== botId && id !== authorId) || (repliedTo !== undefined && repliedTo !== botId && repliedTo !== authorId);
}

/** Words that close a turn or greet the room rather than open a conversation. */
const ACKNOWLEDGEMENT =
  /^(?:ok\w*|sip\w*|siap\w*|noted|y[ao]?|ya+h?|iy\w*|oh+|o+|hm+|nah|wk\w*|(?:ha)+\w*|(?:he)+\w*|mantap\w*|nice|gas+|makasih\w*|thanks?|thx|ty|hi+|hai+|hal+o+|pagi|siang|sore|malam|semua|guys|gai?e?s|all|te?m[ae]n\w*|kawan\w*|everyone)$/i;
/** Greetings, which alone ask the bot nothing. */
const GREETING = /^(?:hai+|halo+|hallo|helo|hi+|hello|hey+|hei+|yo|oi+|woi+|p|permisi|pagi|siang|sore|malam|selamat|met|assalamualaikum|assalamu|alaikum|salam)$/i;

/**
 * Whether a message to the bot is only a greeting: its words are greetings and the bot's
 * name, or there are none, as in a mention alone. "halo gogo, kapan final?" is a question.
 */
export function greetsOnly(text: string, name: string): boolean {
  const words: string[] = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.every((word) => GREETING.test(word) || word === name.toLowerCase());
}

/** Words before its name that still make a call: "eh gogo, …", "halo gogo". */
const BEFORE_A_CALL = new Set(["eh", "hai", "halo", "hallo", "hi", "hey", "hei", "oi", "woi", "yo", "pagi", "siang", "sore", "malam", "permisi", "p"]);
/** Words after its name that still end a call: "… kan, gogo ya?". */
const AFTER_A_CALL = new Set(["ya", "yaa", "dong", "deh", "sih", "nih", "kan"]);

/** A word calling someone at the start of a message, before a comma: "rin, …", "eh rin, …". */
const CALL_AT_START = /^\s*(?:(?:eh|hai|halo|hei|hey|oi|woi|p)\s+)?([\p{L}\p{N}]{3,})\s*,/u;
/** A word calling someone at the end, after a comma or a particle, with only particles after it: "…, bener kan rin?", "… ya rin". */
const CALL_AT_END =
  /(?:,|(?:^|\s)(?:kan|ya|yah|yaa|sih|dong|deh|nih|kah|tuh|loh|lho|gak|nggak|ngga|ga|enggak))\s*([\p{L}\p{N}]{3,})(?:\s+(?:ya|yaa|dong|deh|sih|nih|kan))*[\s?!.~…]*$/u;

export type Weighing = { ok: true; why: "window" | "name" } | { ok: false; why: "quiet" | "about" | "elsewhere" | "brief" };

/**
 * Whether the message calls someone other than the bot by name: a word that starts it before
 * a comma or ends it after a comma or a particle, and starts a word of one of `names`, the
 * display names of others in the conversation. An ordinary last word after anything else
 * ("aku mau ikut lomba") isn't a call, whatever names are around.
 */
export function callsOther(text: string, names: readonly string[], botName: string): boolean {
  const parts = names.flatMap((name) => name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const lower = text.toLowerCase();
  const called = [CALL_AT_START.exec(lower)?.[1], CALL_AT_END.exec(lower)?.[1]];
  return called.some(
    (word) => word !== undefined && !AFTER_A_CALL.has(word) && !botName.toLowerCase().startsWith(word) && parts.some((part) => part.startsWith(word)),
  );
}

/**
 * Whether the message calls the bot by name: at its start, after a greeting, or at its end.
 * In the middle ("tadi gogo bilang …") the name is talk about the bot, not a call.
 */
export function callsBy(words: readonly string[], name: string): boolean {
  const first = words.find((word) => !BEFORE_A_CALL.has(word));
  const last = words.length > 1 && AFTER_A_CALL.has(words.at(-1) ?? "") ? words.at(-2) : words.at(-1);
  return first === name || last === name;
}

/**
 * Whether the chat weighs a message that doesn't mention it or reply to it, before any
 * request. Being weighed only makes a message worth a decision: when it calls the bot by
 * name, or within 10 minutes after the bot spoke there. Never when it's for someone else,
 * by a mention, a reply or their name, or only greets or closes; talk about the bot outside
 * that window doesn't summon it.
 */
export function weigh(input: {
  text: string;
  name: string;
  botSpokeAt: number | undefined;
  now: number;
  forOthers: boolean;
  /** The display names of the others in the conversation lately, to tell a call to one of them. */
  others?: readonly string[];
}): Weighing {
  if (input.forOthers) return { ok: false, why: "elsewhere" };
  const name = input.name.toLowerCase();
  const words: string[] = input.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || (words.length <= 3 && words.every((word) => ACKNOWLEDGEMENT.test(word)))) return { ok: false, why: "brief" };
  if (callsBy(words, name)) return { ok: true, why: "name" };
  if (callsOther(input.text, input.others ?? [], name)) return { ok: false, why: "elsewhere" };
  if (input.botSpokeAt !== undefined && input.now - input.botSpokeAt <= FOLLOW_WINDOW_MS) return { ok: true, why: "window" };
  return { ok: false, why: words.includes(name) ? "about" : "quiet" };
}

/**
 * Limits for messages without a mention, so explicit questions keep priority: `TALKING` for
 * the person the bot just answered there, `JOINING` per channel for anyone else, none while
 * the last minute's requests reach `FOLLOW_ROOM`, at most `FOLLOW_SHARE` of the daily limit,
 * and none once the day's requests leave only that share. Each one taken counts in `all`,
 * the explicit questions' limit for every request together.
 */
export function createFollowBudget(dailyLimit: number, all: Pick<Limits, "load" | "note">, zone: QuotaZone = PACIFIC) {
  const talking = createLimits({ person: TALKING, channel: [], all: [] });
  const joining = createLimits({ person: [], channel: JOINING, all: [] });
  const share = Math.floor(dailyLimit * FOLLOW_SHARE);
  let day = "";
  let used = 0;

  return {
    take(personId: string, channelId: string, now: number, requestsToday: number, answeredLast: boolean): boolean {
      if (quotaDay(now, zone) !== day) {
        day = quotaDay(now, zone);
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

/**
 * Triage requests: `dailyLimit` per quota day, `CHAT_TRIAGE_DAILY_LIMIT`, and the `TRIAGING`
 * windows. In memory only: a restart forgets the day's count, which costs a few cents at most.
 */
export function createTriageBudget(dailyLimit: number, zone: QuotaZone = PACIFIC) {
  const windows = createLimits(TRIAGING);
  let day = "";
  let used = 0;

  return {
    take(personId: string, channelId: string, now: number): boolean {
      if (quotaDay(now, zone) !== day) {
        day = quotaDay(now, zone);
        used = 0;
      }
      if (used >= dailyLimit || !windows.take(personId, channelId, now).ok) return false;
      used++;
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
  | { kind: "silent"; why: "chosen" | "untagged" | "empty" | "emoji" };

const TAGS = /\[(?:balas|reaksi|diam)\]/gi;

/**
 * The model's decision on a message without a mention, from the tag on its first line: a
 * reply, an emoji from `REACTIONS`, or silence. Untagged text answers a call by name, which
 * mustn't lose its answer to a forgotten tag; anything else counts as silence, since nobody asked.
 */
export function decide(answer: string, why: Following["why"]): Decision {
  const tag = /^\s*(\[(?:balas|reaksi|diam)\])/i.exec(answer)?.[1]?.toLowerCase();
  const rest = answer.replace(/^\s*\[[a-z]+\]/i, "");
  if (tag === DECISIONS.reply) {
    const text = rest.replaceAll(TAGS, "").trim();
    return text ? { kind: "reply", text } : { kind: "silent", why: "empty" };
  }
  if (tag === undefined && why === "name") {
    const text = answer.replaceAll(TAGS, "").trim();
    return text ? { kind: "reply", text, untagged: true } : { kind: "silent", why: "empty" };
  }
  if (tag === DECISIONS.react) return reaction(rest);
  return { kind: "silent", why: tag === DECISIONS.silent ? "chosen" : "untagged" };
}
/** Triage's decision: a reply to write, an emoji, or silence. Nobody asked, so anything untagged is silence. */
export function triaged(answer: string): Decision {
  const tag = /^\s*(\[(?:balas|reaksi|diam)\])/i.exec(answer)?.[1]?.toLowerCase();
  if (tag === DECISIONS.reply) return { kind: "reply", text: "" };
  if (tag === DECISIONS.react) return reaction(answer.replace(/^\s*\[[a-z]+\]/i, ""));
  return { kind: "silent", why: tag === DECISIONS.silent ? "chosen" : "untagged" };
}

function reaction(rest: string): Decision {
  const line = rest.split("\n")[0] ?? "";
  const emoji = REACTIONS.find((choice) => line.includes(choice.replaceAll("️", "")));
  return emoji ? { kind: "react", emoji } : { kind: "silent", why: "emoji" };
}

