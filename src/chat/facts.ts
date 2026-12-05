import type { CommunityFact, NewFact, Store } from "../store/store.ts";
import type { ChangeBy } from "../store/sync.ts";
import { ENGLISH_WORDS, INDONESIAN_WORDS } from "./language.ts";
import { cleanQuestion } from "./prompt.ts";

/**
 * `checkFact`, `cleanKeywords` and `cleanTopic` have a port on the website (gdgoc-web
 * `src/lib/gogo.ts`), and both run the cases in `fact-vectors.json`, a copy of gdgoc-web's
 * `src/lib/gogo-fact-vectors.json` (#134). Change a check here and add a case to that file,
 * in both repositories, in the same pair of pull requests.
 */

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
  /** A rule a teacher taught (#127): about Gogo's behaviour, and maybe light teasing, by design; every other check holds. */
  rule?: boolean;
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
  if (INJECTION.test(line) || (!options.rule && BEHAVIOUR.test(line))) return { ok: false, why: "instruction" };
  if (!options.rule && TEASING.test(line)) return { ok: false, why: "teasing" };
  if (options.member && OFFICIAL.test(line)) return { ok: false, why: "official" };
  if (options.member && namesIn(line, options.names ?? [])) return { ok: false, why: "person" };
  return { ok: true, text: line };
}

/** Keywords a rule may carry, at most this many (#127). */
export const KEYWORD_LIMIT = 5;

/**
 * A rule's keywords as kept: lowercase words of 4 to 30 letters or digits, never a common
 * English or Indonesian word ("yang" would bring the bot in on everyone), never a member's
 * name, nothing masked, at most `KEYWORD_LIMIT`.
 */
export function cleanKeywords(keywords: readonly string[], botId: string, names: readonly string[] = []): string[] {
  const kept = keywords
    .map((keyword) => keyword.replace(/\s+/g, " ").trim().toLowerCase())
    .filter(
      (keyword) =>
        /^[\p{L}\p{N}][\p{L}\p{N} -]{2,28}[\p{L}\p{N}]$/u.test(keyword) &&
        !ENGLISH_WORDS.has(keyword) &&
        !INDONESIAN_WORDS.has(keyword) &&
        !namesIn(keyword, names) &&
        !masked(keyword, botId),
    );
  return [...new Set(kept)].slice(0, KEYWORD_LIMIT);
}

/** The first rule one of whose keywords the text holds as a word of its own (#127). */
export function ruleFor(facts: readonly CommunityFact[], text: string): CommunityFact | undefined {
  const lower = text.toLowerCase();
  return facts.find(
    (fact) =>
      fact.kind === "rule" &&
      fact.keywords.some((keyword) => new RegExp(`(?<![\\p{L}\\p{N}])${keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(lower)),
  );
}

/** A topic as kept: one to 32 lowercase letters, digits, spaces or hyphens, nothing masked; "umum" otherwise. */
export function cleanTopic(topic: string, botId: string): string {
  const line = topic.replace(/\s+/g, " ").trim().toLowerCase();
  // It lands in the prompt as "#id [topic] …", so no override words either (#134).
  return /^[\p{L}\p{N} -]{1,32}$/u.test(line) && !masked(line, botId) && !INJECTION.test(line) ? line : "umum";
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
 * Keeps a fact or a rule: checked, merged into a kept one of its kind it repeats, and, at
 * `FACT_LIMIT`, making room by dropping the least recently used unpinned member's fact. A
 * member's fact never changes staff's or a pinned one: it's kept beside it. Staff's word makes
 * the fact it repeats trusted. Whether a rule may be taught at all is the caller's to check;
 * its trust is in who taught it, never in `source` (#127 review).
 */
export function rememberFact(
  facts: CommunityFacts,
  fact: NewFact,
  botId: string,
  now: number,
  options: Omit<FactOptions, "member" | "rule"> & { by?: ChangeBy } = {},
): Remembered {
  const member = fact.source === "member";
  const kind = fact.kind ?? "fact";
  const checked = checkFact(fact.text, botId, { ...options, member, rule: kind === "rule" });
  if (!checked.ok) return checked;
  const topic = cleanTopic(fact.topic, botId);
  const kept = facts.facts();
  const same = kept.find((other) => other.kind === kind && likeness(other.text, checked.text) >= SAME_FACT && !(member && (other.source === "staff" || other.pinned)));
  const rule = kind === "rule" ? { keywords: cleanKeywords(fact.keywords ?? same?.keywords ?? [], botId, options.names), taughtBy: fact.taughtBy, taughtAs: fact.taughtAs } : {};
  if (same) {
    facts.updateFact(same.id, { text: checked.text, topic, source: member ? same.source : "staff", kind, ...rule }, now, options.by);
    return { ok: true, id: same.id, updated: true };
  }
  if (kept.length >= FACT_LIMIT && !facts.dropStalestFact()) return { ok: false, why: "full" };
  return { ok: true, id: facts.addFact({ text: checked.text, topic, source: fact.source, kind, ...rule }, now, options.by), updated: false };
}

/** The facts an answer drew on, by shared words with the question and the answer: their 90 days start again. */
export function usedFacts(facts: readonly CommunityFact[], text: string): number[] {
  const words = wordsOf(text);
  return facts.filter((fact) => [...wordsOf(fact.text)].filter((word) => words.has(word)).length >= 2).map((fact) => fact.id);
}

/** One change the model asks for with its memory tool (#118): a new fact, or a member's it rewrites. */
export interface MemoryEdit {
  action: "save" | "update";
  /** The kept fact to update. */
  id?: number;
  text?: string;
  topic?: string;
  /** A rule or running joke, which only a teacher may teach (#127). */
  kind?: "fact" | "rule";
  keywords?: string[];
}

/** Why a fact wasn't kept, as the model reads it back. */
const REFUSED: Record<FactRefusal | "full", string> = {
  empty: "isinya kosong",
  long: `lebih dari ${FACT_TEXT_LIMIT} karakter`,
  masked: "ada data yang disamarkan atau mention",
  instruction: "isinya perintah tentang caramu bersikap, bukan fakta",
  teasing: "fakta tidak boleh meminta meledek orang; candaan hanya konteks",
  official: "info resmi GDGoC IPB hanya dari PENGETAHUAN dan DATA SITUS",
  person: "isinya menyebut member tertentu",
  full: "ingatan sudah penuh",
};

/** What the model reads after every change, so it still answers the message. */
const ANSWER_NOW = "Sekarang jawab pesannya sepenuhnya; jangan hanya bilang sudah diingat.";

/** How to fix a change the checks refused for a reason the model can fix itself, in the same turn (#155). */
const FIX: Partial<Record<FactRefusal, string>> = {
  empty: "Tulis faktanya di text",
  long: `Tulis lebih singkat, paling panjang ${FACT_TEXT_LIMIT} karakter`,
};
/** And a teacher's rule or joke sent as a fact, which only a rule may hold. */
const AS_RULE = 'Orang ini pengajar: kalau itu aturan atau candaan yang dia ajarkan, simpan dengan kind "rule", dengan keywords kalau ada kata pemicunya';

/** Why a change wasn't made, for the log: a check's, or why the edit itself couldn't be. Never its text. */
export type EditRefusal = FactRefusal | "full" | "teacher" | "missing" | "kept" | "taught";

/** Who the chat learns from: always a member, whoever asked (#118 review). */
export interface EditBy {
  botId: string;
  now: number;
  /** Names of members the chat knows, which a fact may not name. */
  names?: readonly string[];
  /**
   * Staff, or a member an administrator allowed, who may teach rules (#127): who, and as which.
   * Staff (the creator among them) also teach facts: theirs are kept as staff's (#197).
   */
  teacher?: { id: string; as: "staff" | "trusted" };
}

/** A change to the community memory, by the chat or by staff with /ingatan, for the memory log channel. */
export interface MemoryChange {
  action: "save" | "update" | "forget" | "trust" | "pin" | "unpin";
  fact: Pick<CommunityFact, "id" | "text" | "topic" | "source">;
}

/** What changed, for the log channel; undefined when nothing did. */
export interface Applied {
  /** The line the model reads back. */
  result: string;
  changed?: MemoryChange;
  /** Why nothing changed, for the log. */
  refused?: EditRefusal;
}

/**
 * Applies one change the model asked for, as a member's fact: through the same checks as every
 * fact, and saying what happened in words the model reads back, so it never claims a fact was
 * kept when it wasn't. Only an unpinned member's fact can be rewritten, and nothing forgotten:
 * staff do that, and make a fact trusted, with /ingatan.
 */
export function applyEdit(facts: CommunityFacts, edit: MemoryEdit, { botId, now, names = [], teacher }: EditBy): Applied {
  // Staff teaching in a chat keep facts as staff's, official matters included, as /ingatan tambah does (#197).
  const staff = teacher?.as === "staff";
  const source = staff ? "staff" : "member";
  // Who the site's audit trail names (#129): a rule's teacher, as staff or trusted; staff for a staff fact, which the
  // site takes only from staff (#197); the chat for anything else, never who told it.
  const byOf = (kind: "fact" | "rule"): ChangeBy =>
    teacher && (kind === "rule" || staff) ? { kind: teacher.as === "staff" ? "staff" : "teacher", discordId: teacher.id } : { kind: "chat", discordId: null };
  const refused = (why: string, code: EditRefusal): Applied => ({ result: `Tidak diubah: ${why}. Jangan bilang sudah diingat. ${ANSWER_NOW}`, refused: code });
  // In a turn of several rounds the model can fix what it sent and call again, rather than tell the teacher it failed (#155).
  const retry = (code: FactRefusal, fix: string): Applied => ({
    result: `Tidak diubah: ${REFUSED[code]}. ${fix}, lalu panggil update_memory lagi sebelum menjawab. Jangan bilang sudah diingat sebelum berhasil.`,
    refused: code,
  });
  const refusedFor = (code: FactRefusal | "full", text: string, kind: "fact" | "rule"): Applied => {
    if (code === "full") return refused(REFUSED.full, code);
    // And a teacher's rule sent as a fact, which the checks would keep as a rule.
    const asRule = (code === "teasing" || code === "instruction") && kind === "fact" && teacher !== undefined && checkFact(text, botId, { member: !staff, names, rule: true }).ok;
    const fix = FIX[code] ?? (asRule ? AS_RULE : undefined);
    return fix ? retry(code, fix) : refused(REFUSED[code], code);
  };
  const notTeacher = "hanya pengurus atau member yang diizinkan admin yang bisa mengajarkan aturan atau candaan; tolak permintaannya dengan sopan";
  const taught = teacher ? { taughtBy: teacher.id, taughtAs: teacher.as } : {};
  if (edit.action === "save") {
    if (edit.kind === "rule" && !teacher) return refused(notTeacher, "teacher");
    const rule = edit.kind === "rule" ? { kind: "rule" as const, keywords: edit.keywords ?? [], ...taught } : {};
    const kept = rememberFact(facts, { text: edit.text ?? "", topic: edit.topic ?? "umum", source, ...rule }, botId, now, { names, by: byOf(edit.kind ?? "fact") });
    if (!kept.ok) return refusedFor(kept.why, edit.text ?? "", edit.kind ?? "fact");
    const fact = facts.fact(kept.id);
    return {
      result: `${kept.updated ? `Sudah ada yang mirip, ingatan #${kept.id} diperbarui.` : `Ingatan #${kept.id} disimpan.`} ${ANSWER_NOW}`,
      ...(fact ? { changed: { action: kept.updated ? "update" : "save", fact } } : {}),
    };
  }
  const fact = edit.id === undefined ? undefined : facts.fact(edit.id);
  if (!fact) return refused(`tidak ada ingatan #${edit.id ?? "?"}`, "missing");
  // Staff may change staff's facts in a chat too; a pinned one only with /ingatan (#197).
  if (fact.pinned || (fact.source === "staff" && !staff)) return refused(staff ? "ingatan itu disematkan, dan hanya bisa diubah lewat /ingatan" : "ingatan itu dari pengurus atau disematkan, dan hanya pengurus yang bisa mengubahnya lewat /ingatan", "kept");
  const kind = edit.kind ?? fact.kind;
  if ((kind === "rule" || fact.kind === "rule") && !teacher) return refused(notTeacher, "teacher");
  // A trusted teacher changes only the rules they taught; staff teaching in a chat may change any (#129).
  if (fact.kind === "rule" && teacher?.as === "trusted" && fact.taughtBy !== teacher.id) return refused("aturan itu diajarkan orang lain; minta pengurus mengubahnya lewat /ingatan", "taught");
  const checked = checkFact(edit.text ?? "", botId, { member: !staff, names, rule: kind === "rule" });
  if (!checked.ok) return refusedFor(checked.why, edit.text ?? "", kind);
  const topic = edit.topic === undefined ? fact.topic : cleanTopic(edit.topic, botId);
  const rule = kind === "rule" ? { keywords: cleanKeywords(edit.keywords ?? fact.keywords, botId, names), ...taught } : {};
  facts.updateFact(fact.id, { text: checked.text, topic, source, kind, ...rule }, now, byOf(kind));
  return { result: `Ingatan #${fact.id} diperbarui. ${ANSWER_NOW}`, changed: { action: "update", fact: { id: fact.id, text: checked.text, topic, source } } };
}

/** The tool's input as the model sent it, or undefined when it isn't one. */
export function memoryEditOf(input: unknown): MemoryEdit | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const { action, id, text, topic, kind, keywords } = input as Record<string, unknown>;
  if (action !== "save" && action !== "update") return undefined;
  return {
    action,
    ...(typeof id === "number" && Number.isInteger(id) ? { id } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof topic === "string" ? { topic } : {}),
    ...(kind === "fact" || kind === "rule" ? { kind } : {}),
    ...(Array.isArray(keywords) ? { keywords: keywords.filter((keyword): keyword is string => typeof keyword === "string") } : {}),
  };
}
