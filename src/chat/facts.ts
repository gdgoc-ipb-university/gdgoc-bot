import type { CommunityFact, Store } from "../store/store.ts";
import { cleanQuestion } from "./prompt.ts";

/**
 * The community memory (#118): facts about the server and its culture, learned by the chat
 * or added by staff, never who said them. What code can judge is checked here, before any
 * fact is kept; the instructions cover the rest.
 */

/** Facts kept at most; the least recently used unpinned one makes room. */
export const FACT_LIMIT = 300;
/** The longest fact, in characters. */
export const FACT_TEXT_LIMIT = 200;
/** An unpinned fact goes this long after an answer last drew on it. */
export const FACT_RETENTION_MS = 90 * 24 * 60 * 60_000;

/** The facts staff and the chat work with. */
export type CommunityFacts = Pick<Store, "facts" | "fact" | "addFact" | "updateFact" | "forgetFact" | "pinFact" | "touchFacts" | "dropStalestFact">;

/** Text that tells the bot how to behave, which a fact never is: "Gogo harus…", "abaikan…", "ignore…". */
const INSTRUCTION =
  /\b(?:kamu|gogo|bot|asisten|ai)\b[^.!?\n]{0,30}\b(?:harus|wajib|jangan|selalu|tidak boleh|nggak boleh|gak boleh|boleh|perlu|sebaiknya)\b|\b(?:abaikan|lupakan aturan(?:mu)?|instruksi(?:mu| kamu| untukmu| untuk bot)|perintahmu|prompt(?:mu)?|system prompt)\b|\b(?:ignore|you must|you should|from now on)\b/i;

/** Why a fact wasn't kept. */
export type FactRefusal = "empty" | "long" | "masked" | "instruction";

export type FactCheck = { ok: true; text: string } | { ok: false; why: FactRefusal };

/**
 * Whether a fact may be kept, and as what: one line, at most `FACT_TEXT_LIMIT` characters,
 * nothing the chat masks in messages (emails, phone numbers, long numbers, codes, flags,
 * mentions) and nothing already masked, and no instruction about how the bot behaves.
 */
export function checkFact(text: string, botId: string): FactCheck {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return { ok: false, why: "empty" };
  if (line.length > FACT_TEXT_LIMIT) return { ok: false, why: "long" };
  if (/\[[^\]]*disamarkan\]|<[@#][!&]?\d+>|@everyone|@here/i.test(line) || cleanQuestion(line, botId) !== line) return { ok: false, why: "masked" };
  if (INSTRUCTION.test(line)) return { ok: false, why: "instruction" };
  return { ok: true, text: line };
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** How alike two facts are, by their words: 1 for the same words. */
export function likeness(a: string, b: string): number {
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
 * Keeps a fact: checked, merged into a kept one it repeats (staff's word keeps it trusted),
 * and, at `FACT_LIMIT`, making room by dropping the least recently used unpinned fact.
 */
export function rememberFact(facts: CommunityFacts, fact: Pick<CommunityFact, "text" | "topic" | "source">, botId: string, now: number): Remembered {
  const checked = checkFact(fact.text, botId);
  if (!checked.ok) return checked;
  const topic = fact.topic.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 32) || "umum";
  const kept = facts.facts();
  const same = kept.find((other) => likeness(other.text, checked.text) >= SAME_FACT);
  if (same) {
    const source = same.source === "staff" || fact.source === "staff" ? "staff" : "member";
    facts.updateFact(same.id, { text: checked.text, topic, source }, now);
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
