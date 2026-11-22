import type { NoteMode } from "../store/store.ts";
import { DM_MARK, NOTE_LIMIT } from "./prompt.ts";

/**
 * What code, not the prompt, decides about a member's note (#100): whether a message asks
 * to remember or to forget, whether the mode lets the model write, and which lines a public
 * channel may see.
 */

/** "ingat nggak …", "ingatkah …", "masih ingat …": a question about memory, not an instruction. */
const ASKS = /\b(?:ingat|inget)(?:in)?\s+(?:nggak|ngga|nggak|gak|ga|enggak|tidak|ndak|kah)\b|\b(?:ingat|inget)kah\b|\bmasih\s+(?:ingat|inget)\b|\bapa(?:kah)?\s+(?:kamu\s+)?(?:ingat|inget)\b/i;
const REMEMBER = /\b(?:tolong\s+)?(?:ingat|inget|catat|simpan)(?:in|kan|lah)?\b/i;
const FORGET = /\b(?:lupakan|lupain|hapus|buang)\b/i;

export type NoteInstruction = "remember" | "forget" | undefined;

/** Whether the member tells Gogo to remember or to forget something; a question about what it remembers is neither. */
export function noteInstruction(text: string): NoteInstruction {
  if (FORGET.test(text)) return "forget";
  if (ASKS.test(text)) return undefined;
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

/** The note as a public channel may see it: without the lines told only in a DM. */
export function publicNote(note: string | undefined): string | undefined {
  const lines = linesOf(note).filter((line) => !isDm(line));
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/**
 * The note to keep from what the model wrote. In a channel it never saw the DM lines, so
 * they're kept after its lines, as many as fit in `NOTE_LIMIT`. In a DM, every line that
 * isn't already among the note's public lines is marked as told in a DM.
 */
export function mergeNote(written: string, previous: string | undefined, dm: boolean): string {
  const lines = linesOf(written);
  if (dm) {
    const shared = new Set(linesOf(previous).filter((line) => !isDm(line)));
    return lines.map((line) => (isDm(line) || shared.has(line) ? line : `${DM_MARK} ${line}`)).join("\n");
  }
  if (lines.length === 0) return "";
  const kept = [...lines];
  for (const line of linesOf(previous).filter(isDm)) {
    if ([...kept, line].join("\n").length > NOTE_LIMIT) break;
    kept.push(line);
  }
  return kept.join("\n");
}
