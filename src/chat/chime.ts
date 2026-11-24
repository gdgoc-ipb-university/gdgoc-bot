import type { Store } from "../store/store.ts";
import { nextQuotaDay, quotaDay, type QuotaZone } from "./limits.ts";

/**
 * When Gogo may join a conversation nobody called it into (#119): code decides whether a
 * chime-in is allowed at all, before triage is even offered the choice, and again before one
 * is posted. The day's count, the last chime-in and the pauses are kept in the store, so a
 * restart forgets none of them; an attempt in flight is in memory.
 */

/** One chime-in per channel or thread in this long at most. */
export const CHIME_COOLDOWN_MS = 10 * 60_000;
/** After a chime-in, none again in that channel until someone talks to Gogo, or this long passes. */
export const CHIME_UNHEARD_MS = 6 * 60 * 60_000;
/** How long "Gogo diam dulu" keeps it from chiming in there. */
export const CHIME_PAUSE_MS = 60 * 60_000;
/** After triage chose to join in, no other attempt in that channel for this long, whether it posted or not. */
export const CHIME_ATTEMPT_MS = 2 * 60_000;
/** A staff member's message this long reads as an announcement, which Gogo never chimes in on. */
export const ANNOUNCEMENT_LENGTH = 200;

export type ChimeMarks = Pick<Store, "mark" | "setMark" | "addMark" | "deleteMark">;

export function createChime(dailyLimit: number, zone: QuotaZone, marks: ChimeMarks, cooldownOf: (channelId: string) => number = () => CHIME_COOLDOWN_MS) {
  /** Per channel, when the last attempt started, and whether one is still in flight. */
  const attempts = new Map<string, { at: number; open: boolean }>();
  const counted = (now: number) => `chime:count:${quotaDay(now, zone)}`;
  const keys = (channelId: string) => ({ last: `chime:last:${channelId}`, unheard: `chime:unheard:${channelId}`, paused: `chime:paused:${channelId}` });

  return {
    /**
     * Whether a chime-in may happen in the channel now: the day's cap, no pause, no attempt in
     * flight or just made, past the cooldown, and someone talked to Gogo since the last.
     */
    allowed(channelId: string, now: number): boolean {
      if (dailyLimit === 0 || (marks.mark(counted(now), now) ?? 0) >= dailyLimit) return false;
      const key = keys(channelId);
      if (marks.mark(key.paused, now) !== undefined) return false;
      const attempt = attempts.get(channelId);
      if (attempt && (attempt.open || now - attempt.at < CHIME_ATTEMPT_MS)) return false;
      const lastAt = marks.mark(key.last, now);
      if (lastAt === undefined) return true;
      if (now - lastAt < cooldownOf(channelId)) return false;
      return marks.mark(key.unheard, now) === undefined;
    },
    /** Triage chose to join in: no other attempt in the channel until this one ends and `CHIME_ATTEMPT_MS` passed. */
    attempt(channelId: string, now: number): void {
      attempts.set(channelId, { at: now, open: true });
    },
    /** The attempt ended, posted or not. */
    ended(channelId: string): void {
      const attempt = attempts.get(channelId);
      if (attempt) attempt.open = false;
    },
    /**
     * Takes a chime-in about to be posted: counts it and starts the cooldown. Returns how to
     * give it back if the draft is dropped after all, or undefined when it may not go out.
     */
    claim(channelId: string, now: number): (() => void) | undefined {
      if (dailyLimit === 0 || (marks.mark(counted(now), now) ?? 0) >= dailyLimit) return undefined;
      const key = keys(channelId);
      if (marks.mark(key.paused, now) !== undefined) return undefined;
      const before = { last: marks.mark(key.last, now), unheard: marks.mark(key.unheard, now) };
      if (before.last !== undefined && (now - before.last < cooldownOf(channelId) || before.unheard !== undefined)) return undefined;
      marks.addMark(counted(now), 1, nextQuotaDay(now, zone), now);
      marks.setMark(key.last, now, now + CHIME_UNHEARD_MS);
      marks.setMark(key.unheard, 1, now + CHIME_UNHEARD_MS);
      return () => {
        marks.addMark(counted(now), -1, nextQuotaDay(now, zone), now);
        if (before.last === undefined) marks.deleteMark(key.last);
        else marks.setMark(key.last, before.last, before.last + CHIME_UNHEARD_MS);
        if (before.unheard === undefined) marks.deleteMark(key.unheard);
      };
    },
    /** The day's chime-ins so far, for the website's limit use (#129). */
    count: (now: number) => marks.mark(counted(now), now) ?? 0,
    /** Someone talked to Gogo in the channel: it may chime in again after the cooldown. */
    heard(channelId: string): void {
      marks.deleteMark(keys(channelId).unheard);
    },
    /** "Gogo diam dulu": no chime-in there for `CHIME_PAUSE_MS`. */
    pause(channelId: string, now: number): void {
      marks.setMark(keys(channelId).paused, now + CHIME_PAUSE_MS, now + CHIME_PAUSE_MS);
    },
    /** Forgets old attempts; the store purges the rest. */
    sweep(now: number): void {
      for (const [channelId, attempt] of attempts) if (!attempt.open && now - attempt.at > CHIME_ATTEMPT_MS) attempts.delete(channelId);
    },
  };
}

export type Chime = ReturnType<typeof createChime>;

/** Asking Gogo to keep quiet, in Indonesian or English. */
const QUIET = String.raw`(?:diam|diem|stop|berhenti|jangan nimbrung|jangan ikut(?:an)?(?: nimbrung)?|jangan nyela)\s+dulu|be quiet|quiet|stop chiming in|stop|shut up(?: for a (?:bit|while))?|hush`;
/** Words that may close the request: "ya", "deh", "please". */
const SOFTENERS = String.raw`(?:\s+(?:ya+|yah|deh|dong|plis|pls|please|for (?:a )?(?:bit|while|now)|for now))*`;

/**
 * Whether a message only tells Gogo to stop chiming in for now (#119): the whole message is its
 * name (or "go") and a quiet phrase, either way round, with "ya", "deh" or "please" at most,
 * such as "gogo diam dulu ya", "diem dulu go" or "gogo be quiet". Anything more, or a question,
 * is a message like any other. A message that mentions or replies to Gogo is read with its name.
 */
export function asksForQuiet(text: string, name: string): boolean {
  const first = (name.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const names = `(?:${first ? `${first}|` : ""}go)`;
  const line = text.toLowerCase().replace(/[!.,~]+/g, " ").replace(/\s+/g, " ").trim();
  const pattern = new RegExp(`^(?:${names} (?:kamu )?(?:${QUIET})${SOFTENERS}|(?:${QUIET})${SOFTENERS} ${names}${SOFTENERS})$`, "u");
  return pattern.test(line);
}
