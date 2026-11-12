import { describe, expect, it } from "vitest";
import { formatDateTime, formatDays } from "./wib.ts";

describe("formatDays", () => {
  it.each([
    ["2027-01-17", "2027-01-17", "Minggu, 17 Januari 2027"],
    ["2026-12-07", "2026-12-14", "7–14 Desember 2026"],
    ["2026-11-30", "2026-12-03", "30 November – 3 Desember 2026"],
    ["2026-12-28", "2027-01-03", "28 Desember 2026 – 3 Januari 2027"],
    ["2028-02-29", "2028-02-29", "Selasa, 29 Februari 2028"],
  ])("writes %s to %s as %j", (start, end, text) => {
    expect(formatDays(start, end)).toBe(text);
  });
});

describe("formatDateTime", () => {
  it.each([
    // The example task in gdgoc-web's docs/BOT_API.md: 16:59 UTC is 23:59 WIB.
    [Date.parse("2026-12-01T16:59:00.000Z"), "Selasa, 1 Desember 2026, 23.59 WIB"],
    // Past 17:00 UTC it's the next day in WIB.
    [Date.parse("2026-12-31T17:05:00.000Z"), "Jumat, 1 Januari 2027, 00.05 WIB"],
    [Date.parse("2026-11-12T02:00:00.000Z"), "Kamis, 12 November 2026, 09.00 WIB"],
  ])("writes %i as %j", (ms, text) => {
    expect(formatDateTime(ms)).toBe(text);
  });
});
