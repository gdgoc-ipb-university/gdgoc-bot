import { describe, expect, it } from "vitest";
import { FOLLOW_WINDOW_MS, createFollowBudget, weigh, type Weighing } from "./attention.ts";
import { nextQuotaDay } from "./limits.ts";

describe("weigh", () => {
  const spoke = { text: "terus kalau mau daftar gimana?", name: "Gogo", botSpokeAt: 1_000, now: 61_000, forOthers: false };
  const quiet: Weighing = { ok: false, why: "quiet" };
  const named: Weighing = { ok: true, why: "name" };
  const brief: Weighing = { ok: false, why: "brief" };

  it.each<[string, Partial<typeof spoke>, Weighing]>([
    ["a question while it's in the conversation", {}, { ok: true, why: "window" }],
    ["a message when it hasn't spoken", { botSpokeAt: undefined }, quiet],
    ["a message ten minutes after it spoke", { now: 1_000 + FOLLOW_WINDOW_MS + 1 }, quiet],
    ["its name", { botSpokeAt: undefined, text: "Gogo, oprec Catalyst kapan?" }, named],
    ["thanks with its name", { botSpokeAt: undefined, text: "makasih gogo!" }, named],
    ["its name inside another word", { botSpokeAt: undefined, text: "gogoan aja yuk" }, quiet],
    ["an acknowledgement", { text: "oke makasih" }, brief],
    ["laughter", { text: "wkwkwk" }, brief],
    ["an emoji alone", { text: "👍" }, brief],
    ["a message for someone else", { text: "gogo tadi bilang apa?", forOthers: true }, { ok: false, why: "elsewhere" }],
  ])("weighs %s", (_, input, weighing) => {
    expect(weigh({ ...spoke, ...input })).toEqual(weighing);
  });
});

describe("createFollowBudget", () => {
  const at = Date.parse("2026-11-13T05:00:00Z");

  it("allows one a channel per 30 seconds, and two a minute in all", () => {
    const follows = createFollowBudget(400);
    expect(follows.take("a", "c1", at, 0)).toBe(true);
    expect(follows.take("b", "c1", at + 1_000, 0)).toBe(false);
    expect(follows.take("b", "c2", at + 1_000, 0)).toBe(true);
    expect(follows.take("c", "c3", at + 2_000, 0)).toBe(false);
    expect(follows.take("c", "c1", at + 61_000, 0)).toBe(true);
  });

  it("uses at most its share of the day, none once the day leaves only that share, and starts again the next day", () => {
    const follows = createFollowBudget(8);
    expect(follows.take("a", "c1", at, 6)).toBe(false);
    expect(follows.take("a", "c1", at, 5)).toBe(true);
    expect(follows.take("a", "c2", at + 31_000, 5)).toBe(true);
    expect(follows.take("a", "c3", at + 120_000, 0)).toBe(false);
    expect(follows.take("a", "c3", nextQuotaDay(at), 0)).toBe(true);
  });
});
