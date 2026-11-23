import type { NoteMode } from "../store/store.ts";
import { DM_MARK, NOTE_LIMIT } from "./prompt.ts";

/**
 * What code, not the prompt, decides about a member's note (#100): whether a message asks
 * to remember or to forget, whether the mode lets the model write, and which lines a public
 * channel may see.
 */

const REMEMBER_WORD = String.raw`(?:ingat|inget|catat|catet|simpan|simpen)(?:in|kan|lah)?|remember`;
const FORGET_WORD = String.raw`lupa(?:kan|in)(?:lah)?|hapus(?:in|kan)?(?:lah)?|buang(?:in)?|forget`;
/** A request to remember, said first, perhaps after the bot's name or "tolong": it wins over a "hapus" later in the message. */
const STARTS_REMEMBERING = (name: string) =>
  new RegExp(String.raw`^[\s\W]*(?:(?:${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|eh|hai|halo)[\s,]+)?(?:(?:tolong|please)\s+)?(?:${REMEMBER_WORD})\b`, "iu");
const REMEMBER = new RegExp(String.raw`\b(?:${REMEMBER_WORD})\b`, "i");
const FORGET = new RegExp(String.raw`\b(?:${FORGET_WORD})\b`, "i");
/** Forgetting everything, with up to two words in between: "hapus aja semuanya", "lupain catatanku semua". */
const FORGET_ALL = new RegExp(
  String.raw`\b(?:${FORGET_WORD})(?:\s+(?:aja|saja|deh|dong|ya|yah|catatan(?:ku|nya)?|memori(?:ku)?)){0,2}\s+(?:semua(?:nya)?|everything|all)\b`,
  "i",
);
/**
 * A question about what Gogo remembers, or about saving or deleting something else, with
 * or without a question mark: "ingat nggak …", "inget ga sih …", "kamu inget apa aja …",
 * "masih ingat …", "apa kamu ingat …", "gimana cara simpan …".
 */
const NOT_AN_INSTRUCTION =
  /\b(?:ingat|inget)(?:in)?\s+(?:nggak|ngga|gak|ga|enggak|tidak|ndak|apa)\b|\b(?:ingat|inget)kah\b|\bmasih\s+(?:ingat|inget)\b|\bapa(?:kah)?\s+(?:kamu\s+)?(?:ingat|inget)\b|\bcara\s+(?:simpan|nyimpen|nyimpan|menyimpan|hapus|ngehapus|menghapus)\b|\bdo\s+you\s+remember\b/i;
/** A word that makes a request of it, not a question: "ingat ya", "catetin dong". */
const ASKING = /\b(?:ya|yah|yaa|dong|tolong|please|deh)\b/i;

export type NoteInstruction = "remember" | "forget" | "forget-all" | undefined;

/**
 * Whether the member tells Gogo to remember or to forget something. A question about what
 * it remembers ("kamu inget apa aja?", "ingat nggak …") or about saving something else
 * ("gimana cara simpan data?") is neither, by its words or by a question mark without "ya",
 * "dong" or "tolong".
 */
export function noteInstruction(text: string, name = "gogo"): NoteInstruction {
  if (NOT_AN_INSTRUCTION.test(text)) return undefined;
  const question = text.includes("?") && !ASKING.test(text);
  if (!question && STARTS_REMEMBERING(name.toLowerCase()).test(text)) return "remember";
  if (FORGET_ALL.test(text)) return "forget-all";
  if (FORGET.test(text)) return "forget";
  if (question) return undefined;
  return REMEMBER.test(text) ? "remember" : undefined;
}

/**
 * Whether the model may write the note on this message: in `otomatis` always; in `manual`
 * only when told to remember or forget; in `mati` only when told to remember, which turns
 * memory on as `manual`.
 */
export function mayWrite(mode: NoteMode, instruction: NoteInstruction): boolean {
  if (mode === "otomatis") return true;
  if (mode === "manual") return instruction !== undefined;
  return instruction === "remember";
}

const isDm = (line: string) => line.startsWith(DM_MARK);
const linesOf = (note: string | undefined) => (note ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
const joined = (lines: readonly string[]) => lines.join("\n");
/** The first lines that fit in `budget` characters. */
const fit = (lines: readonly string[], budget: number) => {
  const kept: string[] = [];
  for (const line of lines) {
    if (joined([...kept, line]).length > budget) break;
    kept.push(line);
  }
  return kept;
};

/** The note as a public channel may see it: without the lines told only in a DM. */
export function publicNote(note: string | undefined): string | undefined {
  const lines = linesOf(note).filter((line) => !isDm(line));
  return lines.length > 0 ? joined(lines) : undefined;
}

/**
 * The note to keep from what the model wrote. In a channel it never saw the DM lines, so
 * they're kept, also when it wrote nothing, unless the member asked to forget everything;
 * when both don't fit in `NOTE_LIMIT`, each gets at least half. In a DM, every line that
 * isn't already among the note's public lines is marked as told in a DM.
 */
export function mergeNote(written: string, previous: string | undefined, dm: boolean, forgetAll = false): string {
  const lines = linesOf(written);
  if (dm) {
    const shared = new Set(linesOf(previous).filter((line) => !isDm(line)));
    return joined(lines.map((line) => (isDm(line) || shared.has(line) ? line : `${DM_MARK} ${line}`)));
  }
  if (forgetAll) return joined(lines);
  const told = linesOf(previous).filter(isDm);
  if (joined([...lines, ...told]).length <= NOTE_LIMIT) return joined([...lines, ...told]);
  const half = Math.floor(NOTE_LIMIT / 2);
  const shown = fit(lines, Math.max(NOTE_LIMIT - joined(told).length - 1, half));
  const kept = fit(told, NOTE_LIMIT - joined(shown).length - (shown.length > 0 ? 1 : 0));
  return joined([...shown, ...kept]);
}
