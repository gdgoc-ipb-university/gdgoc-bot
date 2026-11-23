import { quotaDay, type QuotaZone } from "./limits.ts";

/**
 * When Gogo may join a conversation nobody called it into (#119): code decides whether a
 * chime-in is allowed at all, before triage is even offered the choice, and again before one
 * is posted. In memory only: a restart forgets the day's count and every pause.
 */

/** One chime-in per channel or thread in this long at most. */
export const CHIME_COOLDOWN_MS = 10 * 60_000;
/** After a chime-in, none again in that channel until someone talks to Gogo, or this long passes. */
export const CHIME_UNHEARD_MS = 6 * 60 * 60_000;
/** How long "Gogo diam dulu" keeps it from chiming in there. */
export const CHIME_PAUSE_MS = 60 * 60_000;
/** A staff member's message this long reads as an announcement, which Gogo never chimes in on. */
export const ANNOUNCEMENT_LENGTH = 200;

export function createChime(dailyLimit: number, zone: QuotaZone) {
  /** Per channel: the last chime-in, whether anyone talked to Gogo since, and a pause. */
  const channels = new Map<string, { lastAt?: number; unheard?: boolean; pausedUntil?: number }>();
  let day = "";
  let used = 0;
  const of = (channelId: string) => channels.get(channelId) ?? {};
  const roll = (now: number) => {
    if (quotaDay(now, zone) === day) return;
    day = quotaDay(now, zone);
    used = 0;
  };

  return {
    /** Whether a chime-in may happen in the channel now: the day's cap, no pause, past the cooldown, and heard since the last. */
    allowed(channelId: string, now: number): boolean {
      roll(now);
      if (dailyLimit === 0 || used >= dailyLimit) return false;
      const { lastAt, unheard, pausedUntil } = of(channelId);
      if (pausedUntil !== undefined && now < pausedUntil) return false;
      if (lastAt === undefined) return true;
      if (now - lastAt < CHIME_COOLDOWN_MS) return false;
      return !unheard || now - lastAt >= CHIME_UNHEARD_MS;
    },
    /** Takes a chime-in about to be posted, when it's still allowed; false when another came first. */
    claim(channelId: string, now: number): boolean {
      if (!this.allowed(channelId, now)) return false;
      used++;
      channels.set(channelId, { ...of(channelId), lastAt: now, unheard: true });
      return true;
    },
    /** Someone talked to Gogo in the channel: it may chime in again after the cooldown. */
    heard(channelId: string): void {
      const state = channels.get(channelId);
      if (state) state.unheard = false;
    },
    /** "Gogo diam dulu": no chime-in there for `CHIME_PAUSE_MS`. */
    pause(channelId: string, now: number): void {
      channels.set(channelId, { ...of(channelId), pausedUntil: now + CHIME_PAUSE_MS });
    },
    /** Forgets channels with nothing left to remember. */
    sweep(now: number): void {
      for (const [channelId, { lastAt = 0, pausedUntil = 0 }] of channels) if (now - lastAt > CHIME_UNHEARD_MS && now > pausedUntil) channels.delete(channelId);
    },
  };
}

export type Chime = ReturnType<typeof createChime>;

/**
 * Whether a message tells Gogo to stop chiming in for now: its name (or "go") with "diam",
 * "diem", "stop", "berhenti", "jangan nimbrung" or "jangan ikut" and "dulu", either way
 * round, such as "gogo diam dulu ya" or "diem dulu go". A question ("kenapa diam dulu?") isn't.
 */
export function asksForQuiet(text: string, name: string): boolean {
  if (text.includes("?")) return false;
  const first = (name.split(/\s+/)[0] ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const names = `(?:${first ? `${first}|` : ""}go)`;
  const quiet = "(?:diam|diem|stop|berhenti|jangan nimbrung|jangan ikut(?:an)?(?: nimbrung)?|jangan nyela)";
  const pattern = new RegExp(`\\b${names}\\b[\\s,]+(?:\\w+\\s+){0,2}${quiet}\\s+dulu\\b|\\b${quiet}\\s+dulu\\b(?:\\s+\\w+){0,2}[\\s,]+${names}\\b`, "iu");
  return pattern.test(text);
}
