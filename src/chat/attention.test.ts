import { describe, expect, it } from "vitest";
import { FOLLOW_ROOM, FOLLOW_WINDOW_MS, createFollowBudget, decide, weigh, type Decision, type Weighing } from "./attention.ts";
import { createLimits, nextQuotaDay } from "./limits.ts";

describe("weigh", () => {
  const spoke = { text: "terus kalau mau daftar gimana?", name: "Gogo", botSpokeAt: 1_000, now: 61_000, forOthers: false };
  const quiet: Weighing = { ok: false, why: "quiet" };
  const named: Weighing = { ok: true, why: "name" };
  const brief: Weighing = { ok: false, why: "brief" };

  it.each<[string, Partial<typeof spoke>, Weighing]>([
    ["a question while it's in the conversation", {}, { ok: true, why: "window" }],
    ["a message when it hasn't spoken", { botSpokeAt: undefined }, quiet],
    ["a message ten minutes after it spoke", { now: 1_000 + FOLLOW_WINDOW_MS + 1 }, quiet],
    ["a call by name", { botSpokeAt: undefined, text: "Gogo, oprec Catalyst kapan?" }, named],
    ["a call after a greeting", { botSpokeAt: undefined, text: "eh gogo, finalnya kapan?" }, named],
    ["a call at the end", { botSpokeAt: undefined, text: "finalnya online kan, gogo ya?" }, named],
    ["thanks with its name", { botSpokeAt: undefined, text: "makasih gogo!" }, named],
    ["its name inside another word", { botSpokeAt: undefined, text: "gogoan aja yuk" }, quiet],
    ["talk about it to someone else", { botSpokeAt: undefined, text: "tadi gogo bilang finalnya online, bener kan rin?" }, { ok: false, why: "about" }],
    ["talk about it while it's in the conversation", { text: "tadi gogo bilang finalnya online, bener kan rin?" }, { ok: true, why: "window" }],
    ["an acknowledgement", { text: "oke makasih" }, brief],
    ["laughter", { text: "wkwkwk" }, brief],
    ["a greeting to the room", { text: "Hi!" }, brief],
    ["a greeting to everyone", { text: "halo semua" }, brief],
    ["an emoji alone", { text: "👍" }, brief],
    ["a message for someone else", { text: "gogo tadi bilang apa?", forOthers: true }, { ok: false, why: "elsewhere" }],
  ])("weighs %s", (_, input, weighing) => {
    expect(weigh({ ...spoke, ...input })).toEqual(weighing);
  });
});

describe("createFollowBudget", () => {
  // 03:36:14 UTC on 13 November 2026, when the live test answered one and let the next pass.
  const at = Date.parse("2026-11-13T03:36:14Z");

  it("lets the person it just answered talk on at typing speed, five a minute and fifteen an hour", () => {
    const follows = createFollowBudget(400, createLimits());
    // A message every 14 seconds, 03:36:28 the second.
    for (let i = 0; i < 5; i++) expect(follows.take("a", "c1", at + i * 14_000, 0, true)).toBe(true);
    expect(follows.take("a", "c1", at + 59_000, 0, true)).toBe(false);
    expect(follows.take("a", "c1", at + 61_000, 0, true)).toBe(true);
    for (let minute = 2; minute < 5; minute++) for (let i = 0; i < 3; i++) follows.take("a", "c1", at + minute * 60_000 + i * 15_000, 0, true);
    expect(follows.take("a", "c1", at + 10 * 60_000, 0, true)).toBe(false);
  });

  it("keeps anyone else joining in to one per channel per 30 seconds", () => {
    const follows = createFollowBudget(400, createLimits());
    expect(follows.take("b", "c1", at, 0, false)).toBe(true);
    expect(follows.take("c", "c1", at + 10_000, 0, false)).toBe(false);
    expect(follows.take("c", "c2", at + 10_000, 0, false)).toBe(true);
    // Talking on isn't joining in: the person it answered still gets theirs.
    expect(follows.take("a", "c1", at + 12_000, 0, true)).toBe(true);
    expect(follows.take("c", "c1", at + 31_000, 0, false)).toBe(true);
  });

  it("counts in the minute's requests with explicit ones, and leaves explicit questions their room", () => {
    const all = createLimits();
    const follows = createFollowBudget(400, all);
    expect(all.take("x", "c9", at).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect(follows.take("a", "c1", at + i * 1_000, 0, true)).toBe(true);
    expect(all.load(at + 5_000)).toBe(FOLLOW_ROOM);
    expect(follows.take("b", "c2", at + 5_000, 0, false)).toBe(false);
    // Explicit questions keep two of the eight a minute.
    expect(all.take("y", "c9", at + 6_000).ok).toBe(true);
    expect(all.take("z", "c9", at + 7_000).ok).toBe(true);
    expect(all.take("w", "c9", at + 8_000)).toMatchObject({ ok: false, scope: "all" });
    expect(follows.take("b", "c2", at + 61_000, 0, false)).toBe(true);
  });

  it("uses at most its share of the day, none once the day leaves only that share, and starts again the next day", () => {
    const follows = createFollowBudget(8, createLimits());
    expect(follows.take("a", "c1", at, 6, true)).toBe(false);
    expect(follows.take("a", "c1", at, 5, true)).toBe(true);
    expect(follows.take("a", "c1", at + 14_000, 5, true)).toBe(true);
    expect(follows.take("a", "c1", at + 120_000, 0, true)).toBe(false);
    expect(follows.take("a", "c1", nextQuotaDay(at), 0, true)).toBe(true);
  });
});

describe("decide", () => {
  it.each<[string, Decision]>([
    ["[balas]\nIya, daring kok.", { kind: "reply", text: "Iya, daring kok." }],
    ["  [BALAS] Iya, daring.", { kind: "reply", text: "Iya, daring." }],
    ["[balas]\nOke, nanti aku bantu. [diam]", { kind: "reply", text: "Oke, nanti aku bantu." }],
    ["[reaksi] 🙏", { kind: "react", emoji: "🙏" }],
    ["[reaksi] ❤", { kind: "react", emoji: "❤️" }],
    ["[reaksi]", { kind: "silent", why: "emoji" }],
    ["[reaksi] 🖕", { kind: "silent", why: "emoji" }],
    ["[diam]", { kind: "silent", why: "chosen" }],
    ["[balas]\n", { kind: "silent", why: "empty" }],
    ["Halo! Ada yang bisa aku bantu?", { kind: "silent", why: "untagged" }],
  ])("reads %j", (answer, decision) => {
    expect(decide(answer)).toEqual(decision);
  });
});
