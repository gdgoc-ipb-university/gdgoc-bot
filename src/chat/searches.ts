import { createDailyCaps, type DailyCaps, type DailyMarks } from "./limits.ts";

/**
 * The caps on web searches Gogo makes through Hermes's `gogo-search` plugin (#269, ADR 0034), so
 * the Codex seat's limits last: per person and for the whole server, per WIB day, kept in the
 * store's marks so a restart forgets neither.
 */

/** Web searches one person may have per WIB day. */
export const SEARCHES_PER_PERSON = 50;

export function createSearchCaps(marks: DailyMarks, dailyLimit: number, perPerson = SEARCHES_PER_PERSON): DailyCaps {
  return createDailyCaps(marks, "searches", dailyLimit, perPerson);
}
