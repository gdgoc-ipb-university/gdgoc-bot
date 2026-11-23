import { describe, expect, it } from "vitest";
import { CHIME_COOLDOWN_MS, CHIME_PAUSE_MS, CHIME_UNHEARD_MS, asksForQuiet, createChime } from "./chime.ts";
import { WIB } from "./limits.ts";

const AT = Date.parse("2026-11-23T03:00:00Z");
const CHANNEL = "333333333333333333";

describe("createChime (#119)", () => {
  it("allows one chime-in per channel per cooldown, and none again until someone talks to Gogo", () => {
    const chime = createChime(30, WIB);
    expect(chime.claim(CHANNEL, AT)).toBe(true);
    expect(chime.allowed("444444444444444444", AT)).toBe(true);
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS - 1)).toBe(false);
    // Past the cooldown but unheard: still no.
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS)).toBe(false);
    chime.heard(CHANNEL);
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS)).toBe(true);
  });

  it("lets an unheard channel be after a while", () => {
    const chime = createChime(30, WIB);
    chime.claim(CHANNEL, AT);
    expect(chime.allowed(CHANNEL, AT + CHIME_UNHEARD_MS)).toBe(true);
  });

  it("pauses a channel for an hour", () => {
    const chime = createChime(30, WIB);
    chime.pause(CHANNEL, AT);
    expect(chime.allowed(CHANNEL, AT + CHIME_PAUSE_MS - 1)).toBe(false);
    expect(chime.allowed(CHANNEL, AT + CHIME_PAUSE_MS)).toBe(true);
  });

  it("stops at the day's cap, starts again the next WIB day, and is off at 0", () => {
    const chime = createChime(2, WIB);
    expect(chime.claim("1", AT)).toBe(true);
    expect(chime.claim("2", AT)).toBe(true);
    expect(chime.allowed("3", AT)).toBe(false);
    expect(chime.allowed("3", AT + 24 * 60 * 60_000)).toBe(true);
    expect(createChime(0, WIB).allowed(CHANNEL, AT)).toBe(false);
  });
});

describe("asksForQuiet (#119)", () => {
  it.each(["gogo diam dulu", "Gogo, diem dulu ya", "go stop dulu", "gogo jangan nimbrung dulu", "diam dulu gogo", "diem dulu ya go", "GOGO berhenti dulu deh", "gogo kamu diam dulu"])("hears %j", (text) => {
    expect(asksForQuiet(text, "Gogo")).toBe(true);
  });

  it.each(["aku diam dulu ya", "gogo, kenapa diam aja?", "diam dulu deh kalian", "gogo stop", "gogos diam dulu", "gogo, jangan diam", "gogo kenapa diam dulu?"])("doesn't hear %j", (text) => {
    expect(asksForQuiet(text, "Gogo")).toBe(false);
  });
});
