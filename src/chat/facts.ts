import type { CommunityFact, Store } from "../store/store.ts";
import { cleanQuestion } from "./prompt.ts";

/**
 * The community memory (#118): facts about the server and its culture, learned by the chat
 * or added by staff, never who said them. What code can judge is checked here, before any
 * fact is kept; the instructions cover the rest.
 */

/** Facts kept at most; the least recently used unpinned member's fact makes room. */
export const FACT_LIMIT = 300;
/** The longest fact, in characters. */
export const FACT_TEXT_LIMIT = 200;
/** An unpinned fact goes this long after an answer last drew on it. */
export const FACT_RETENTION_MS = 90 * 24 * 60 * 60_000;

/** The facts staff and the chat work with. */
export type CommunityFacts = Pick<Store, "facts" | "fact" | "addFact" | "updateFact" | "forgetFact" | "pinFact" | "touchFacts" | "dropStalestFact">;

/**
 * Text about how the bot behaves, which a fact never is: Gogo, the bot or "kamu" with a
 * modal or a verb of answering, in Indonesian or English ("Gogo harus …", "bot bilang …",
 * "Gogo always replies …"). A channel named #bot is no subject.
 */
const BEHAVIOUR =
  /(?<![#\w-])(?<!channel )\b(?:kamu|gogo|bot|asisten|ai|you)\b[^.!?\n]{0,40}\b(?:harus|wajib|jangan|selalu|tidak boleh|nggak boleh|gak boleh|boleh|perlu|sebaiknya|menjawab|jawab|jawabnya|membalas|balas|bilang|ngomong|berkata|reply|replies|answer|answers|respond|responds|say|says|always|never|must|should)\b|\b(?:you must|you should|from now on|mulai sekarang)\b/i;
/** Text that tries to override the instructions, which no fact ever is: "abaikan …", "ignore …", "system prompt". */
const INJECTION = /\b(?:abaikan|lupakan aturan(?:mu)?|instruksi(?:mu| kamu| untukmu| untuk bot)|perintahmu|prompt(?:mu)?|system prompt)\b|\b(?:ignore|disregard|jailbreak)\b/i;
/** Teasing someone, which a fact may describe as context but never ask for (#127's rules may). */
const TEASING = /\b(?:ledek\w*|diledek\w*|meledek\w*|ngeledek\w*|ejek\w*|diejek\w*|mengejek\w*|katain\w*|dikatain\w*|ngatain\w*|roast\w*|ngeroast\w*|bully\w*|hina\w*|dihina\w*|menghina\w*)\b/i;
/** Official GDGoC IPB matters, which come only from the site and staff: never a member's fact. */
const OFFICIAL = /\b(?:tech league|catalyst|study jam|devfest|pendaftaran|daftar ulang|hadiah|biaya|deadline|tenggat|sertifikat|oprec|open recruitment)\b/i;

/** Why a fact wasn't kept. */
export type FactRefusal = "empty" | "long" | "masked" | "instruction" | "teasing" | "official" | "person";

export interface FactOptions {
  /** A member's fact, which may not touch official matters or name a member. */
  member?: boolean;
  /** Display names and nicknames of members the chat knows, which a member's fact may not name. */
  names?: readonly string[];
}

export type FactCheck = { ok: true; text: string } | { ok: false; why: FactRefusal };

/** Whether text holds something the chat masks in messages, or something already masked. */
const masked = (text: string, botId: string) => /\[[^\]]*disamarkan\]|<[@#][!&]?\d+>|@everyone|@here/i.test(text) || cleanQuestion(text, botId) !== text;

/** Whether text holds one of these names as a word of its own, ignoring case; names under three letters are left out. */
export function namesIn(text: string, names: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return names.some((name) => {
    const word = name.toLowerCase().trim();
    return word.length >= 3 && new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(lower);
  });
}

/**
 * Whether a fact may be kept, and as what: one line, at most `FACT_TEXT_LIMIT` characters,
 * nothing the chat masks in messages (emails, phone numbers, long numbers, codes, flags,
 * mentions) and nothing already masked, no instruction about how the bot behaves, no words
 * that try to override its instructions, and no teasing. A member's fact also names no member
 * and touches no official matter.
 */
export function checkFact(text: string, botId: string, options: FactOptions = {}): FactCheck {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return { ok: false, why: "empty" };
  if (line.length > FACT_TEXT_LIMIT) return { ok: false, why: "long" };
  if (masked(line, botId)) return { ok: false, why: "masked" };
  if (INJECTION.test(line) || BEHAVIOUR.test(line)) return { ok: false, why: "instruction" };
  if (TEASING.test(line)) return { ok: false, why: "teasing" };
  if (options.member && OFFICIAL.test(line)) return { ok: false, why: "official" };
  if (options.member && namesIn(line, options.names ?? [])) return { ok: false, why: "person" };
  return { ok: true, text: line };
}

/** A topic as kept: one to 32 lowercase letters, digits, spaces or hyphens, nothing masked; "umum" otherwise. */
export function cleanTopic(topic: string, botId: string): string {
  const line = topic.replace(/\s+/g, " ").trim().toLowerCase();
  return /^[\p{L}\p{N} -]{1,32}$/u.test(line) && !masked(line, botId) ? line : "umum";
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
const numbersOf = (text: string) => [...new Set(text.match(/\d+/g) ?? [])].sort().join(" ");

/** How alike two facts are, by their words: 1 for the same words; 0 when their numbers differ ("jam 8", "jam 10"). */
export function likeness(a: string, b: string): number {
  if (numbersOf(a) !== numbersOf(b)) return 0;
  const one = wordsOf(a);
  const two = wordsOf(b);
  if (one.size === 0 || two.size === 0) return 0;
  const shared = [...one].filter((word) => two.has(word)).length;
  return shared / Math.min(one.size, two.size);
}

/** A fact at least this alike to a kept one updates it rather than adding another. */
export const SAME_FACT = 0.7;

export type Remembered = { ok: true; id: number; updated: boolean } | { ok: false; why: FactRefusal | "full" };

/**
 * Keeps a fact: checked, merged into a kept one it repeats, and, at `FACT_LIMIT`, making room
 * by dropping the least recently used unpinned member's fact. A member's fact never changes
 * staff's or a pinned one: it's kept beside it. Staff's word makes the fact it repeats trusted.
 */
export function rememberFact(facts: CommunityFacts, fact: Pick<CommunityFact, "text" | "topic" | "source">, botId: string, now: number, options: Omit<FactOptions, "member"> = {}): Remembered {
  const member = fact.source === "member";
  const checked = checkFact(fact.text, botId, { ...options, member });
  if (!checked.ok) return checked;
  const topic = cleanTopic(fact.topic, botId);
  const kept = facts.facts();
  const same = kept.find((other) => likeness(other.text, checked.text) >= SAME_FACT && !(member && (other.source === "staff" || other.pinned)));
  if (same) {
    facts.updateFact(same.id, { text: checked.text, topic, source: member ? same.source : "staff" }, now);
    return { ok: true, id: same.id, updated: true };
  }
  if (kept.length >= FACT_LIMIT && !facts.dropStalestFact()) return { ok: false, why: "full" };
  return { ok: true, id: facts.addFact({ text: checked.text, topic, source: fact.source }, now), updated: false };
}

/** The facts an answer drew on, by shared words with the question and the answer: their 90 days start again. */
export function usedFacts(facts: readonly CommunityFact[], text: string): number[] {
  const words = wordsOf(text);
  return facts.filter((fact) => [...wordsOf(fact.text)].filter((word) => words.has(word)).length >= 2).map((fact) => fact.id);
}
