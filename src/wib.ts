/** Dates as the chapter reads them: Indonesian names, in WIB, which is UTC+7 all year. */
const WIB_OFFSET_MS = 7 * 60 * 60_000;
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const WEEKDAYS = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

/** A WIB calendar day as the site writes it, `YYYY-MM-DD`. */
function parts(day: string) {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return wall(new Date(Date.UTC(year, month - 1, date)));
}

/** The fields of a Date whose UTC clock shows the WIB wall clock. */
function wall(at: Date) {
  return {
    year: at.getUTCFullYear(),
    month: MONTHS[at.getUTCMonth()] ?? "",
    date: at.getUTCDate(),
    weekday: WEEKDAYS[at.getUTCDay()] ?? "",
    time: `${String(at.getUTCHours()).padStart(2, "0")}.${String(at.getUTCMinutes()).padStart(2, "0")}`,
  };
}

/**
 * One day with its weekday, `Minggu, 17 Januari 2027`, or a range as the site writes
 * ranges: `7–14 Desember 2026`, `30 November – 3 Desember 2026`,
 * `28 Desember 2026 – 3 Januari 2027`.
 */
export function formatDays(start: string, end: string): string {
  const from = parts(start);
  const to = parts(end);
  if (start === end) return `${from.weekday}, ${from.date} ${from.month} ${from.year}`;
  const last = `${to.date} ${to.month} ${to.year}`;
  if (from.year !== to.year) return `${from.date} ${from.month} ${from.year} – ${last}`;
  if (from.month !== to.month) return `${from.date} ${from.month} – ${last}`;
  return `${from.date}–${last}`;
}

/** A moment in WIB: `Selasa, 1 Desember 2026, 23.59 WIB`. */
export function formatDateTime(ms: number): string {
  const at = wall(new Date(ms + WIB_OFFSET_MS));
  return `${at.weekday}, ${at.date} ${at.month} ${at.year}, ${at.time} WIB`;
}
