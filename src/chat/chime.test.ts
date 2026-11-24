import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.ts";
import { CHIME_ATTEMPT_MS, CHIME_COOLDOWN_MS, CHIME_PAUSE_MS, CHIME_UNHEARD_MS, asksForQuiet, createChime } from "./chime.ts";
import { WIB } from "./limits.ts";

const AT = Date.parse("2026-11-23T03:00:00Z");
const CHANNEL = "333333333333333333";

describe("createChime (#119)", () => {
  const chimeOf = (limit = 30, store = openStore(":memory:")) => ({ chime: createChime(limit, WIB, store), store });

  it("allows one chime-in per channel per cooldown, and none again until someone talks to Gogo", () => {
    const { chime } = chimeOf();
    expect(chime.claim(CHANNEL, AT)).toBeTypeOf("function");
    expect(chime.allowed("444444444444444444", AT)).toBe(true);
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS - 1)).toBe(false);
    // Past the cooldown but unheard: still no.
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS)).toBe(false);
    chime.heard(CHANNEL);
    expect(chime.allowed(CHANNEL, AT + CHIME_COOLDOWN_MS)).toBe(true);
  });

  it("lets an unheard channel be after a while", () => {
    const { chime } = chimeOf();
    chime.claim(CHANNEL, AT);
    expect(chime.allowed(CHANNEL, AT + CHIME_UNHEARD_MS)).toBe(true);
  });

  it("pauses a channel for an hour", () => {
    const { chime } = chimeOf();
    chime.pause(CHANNEL, AT);
    expect(chime.allowed(CHANNEL, AT + CHIME_PAUSE_MS - 1)).toBe(false);
    expect(chime.claim(CHANNEL, AT + 1)).toBeUndefined();
    expect(chime.allowed(CHANNEL, AT + CHIME_PAUSE_MS)).toBe(true);
  });

  it("stops at the day's cap, starts again the next WIB day, and is off at 0", () => {
    const { chime } = chimeOf(2);
    expect(chime.claim("1", AT)).toBeTypeOf("function");
    expect(chime.claim("2", AT)).toBeTypeOf("function");
    expect(chime.allowed("3", AT)).toBe(false);
    expect(chime.claim("3", AT)).toBeUndefined();
    expect(chime.allowed("3", AT + 24 * 60 * 60_000)).toBe(true);
    expect(chimeOf(0).chime.allowed(CHANNEL, AT)).toBe(false);
  });

  it("allows one attempt in flight per channel, and none just after, posted or not", () => {
    const { chime } = chimeOf();
    chime.attempt(CHANNEL, AT);
    expect(chime.allowed(CHANNEL, AT + CHIME_ATTEMPT_MS * 5)).toBe(false);
    chime.ended(CHANNEL);
    expect(chime.allowed(CHANNEL, AT + CHIME_ATTEMPT_MS - 1)).toBe(false);
    expect(chime.allowed(CHANNEL, AT + CHIME_ATTEMPT_MS)).toBe(true);
  });

  it("gives a slot back when a draft is dropped after claiming it", () => {
    const { chime } = chimeOf(1);
    const giveBack = chime.claim(CHANNEL, AT);
    expect(chime.allowed("2", AT)).toBe(false);
    giveBack?.();
    expect(chime.allowed(CHANNEL, AT + 1)).toBe(true);
    expect(chime.allowed("2", AT + 1)).toBe(true);
  });

  it("keeps the count, the cooldown and pauses across a restart", () => {
    const store = openStore(":memory:");
    const before = createChime(30, WIB, store);
    before.claim(CHANNEL, AT);
    before.pause("444444444444444444", AT);
    const after = createChime(30, WIB, store);
    expect(after.allowed(CHANNEL, AT + 1)).toBe(false);
    expect(after.allowed("444444444444444444", AT + 1)).toBe(false);
    expect(after.allowed("555555555555555555", AT + 1)).toBe(true);
  });
});

describe("asksForQuiet (#119)", () => {
  it.each([
    "gogo diam dulu",
    "Gogo, diem dulu ya",
    "go stop dulu",
    "gogo jangan nimbrung dulu deh",
    "diam dulu gogo",
    "diem dulu ya go",
    "GOGO berhenti dulu!",
    "gogo kamu diam dulu",
    "gogo stop",
    "gogo be quiet",
    "shut up for a bit gogo",
    "gogo stop chiming in please",
  ])("hears %j", (text) => {
    expect(asksForQuiet(text, "Gogo")).toBe(true);
  });

  it.each([
    "aku diam dulu ya",
    "gogo, kenapa diam aja?",
    "diam dulu deh kalian",
    "gogos diam dulu",
    "gogo, jangan diam",
    "gogo kenapa diam dulu?",
    // From the review: these are questions or talk between members, not a pause.
    "gogo diam dulu itu bahasa Inggrisnya apa",
    "stop dulu, jelasin yang tadi pelan-pelan",
    "stop dulu, go makan",
    "udah berhenti dulu go tidur",
    "stop",
  ])("doesn't hear %j", (text) => {
    expect(asksForQuiet(text, "Gogo")).toBe(false);
  });
});
