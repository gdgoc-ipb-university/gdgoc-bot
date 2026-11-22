import { describe, expect, it } from "vitest";
import { FOLLOW_ROOM, createFollowBudget, createTriageBudget, decide, elsewhere, triaged, type Decision } from "./attention.ts";
import { createLimits, nextQuotaDay } from "./limits.ts";

const BOT = "bot";
const ME = "me";

describe("elsewhere", () => {
  const message = { authorId: ME, botId: BOT, mentioned: [] as string[], repliedTo: undefined as string | undefined, everyone: false, roles: 0 };

  it.each<[string, Partial<typeof message>]>([
    ["a mention of someone else", { mentioned: ["rina"] }],
    ["a reply to someone else's message", { repliedTo: "rina" }],
    ["a mention of a role", { roles: 1 }],
    ["everyone", { everyone: true }],
  ])("is true for %s", (_, change) => {
    expect(elsewhere({ ...message, ...change })).toBe(true);
  });

  it.each<[string, Partial<typeof message>]>([
    ["a plain message", {}],
    ["a reply to one's own message, which points at it", { repliedTo: ME, mentioned: [ME] }],
    ["a reply to the bot", { repliedTo: BOT }],
  ])("is false for %s", (_, change) => {
    expect(elsewhere({ ...message, ...change })).toBe(false);
  });
});

describe("createFollowBudget", () => {
  // 03:36:14 UTC on 13 November 2026, when the live test answered one and let the next pass.
  const at = Date.parse("2026-11-13T03:36:14Z");

  it("answers a person five times a minute and fifteen an hour", () => {
    const follows = createFollowBudget(400, createLimits());
    for (let i = 0; i < 5; i++) expect(follows.take("a", `c${i}`, at + i * 14_000, 0)).toBe(true);
    expect(follows.take("a", "c9", at + 59_000, 0)).toBe(false);
    expect(follows.take("a", "c9", at + 61_000, 0)).toBe(true);
    for (let minute = 2; minute < 5; minute++) for (let i = 0; i < 3; i++) follows.take("a", `c${i}`, at + minute * 60_000 + i * 15_000, 0);
    expect(follows.take("a", "c9", at + 10 * 60_000, 0)).toBe(false);
  });

  it("answers three a minute in a channel, so a busy one can't make it chatty", () => {
    const follows = createFollowBudget(400, createLimits());
    for (const person of ["a", "b", "c"]) expect(follows.take(person, "c1", at, 0)).toBe(true);
    expect(follows.take("d", "c1", at + 10_000, 0)).toBe(false);
    expect(follows.take("d", "c2", at + 10_000, 0)).toBe(true);
    expect(follows.take("d", "c1", at + 61_000, 0)).toBe(true);
  });

  it("counts in the minute's requests with explicit ones, and leaves explicit questions their room", () => {
    const all = createLimits();
    const follows = createFollowBudget(400, all);
    expect(all.take("x", "c9", at).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect(follows.take(`p${i}`, `c${i}`, at + i * 1_000, 0)).toBe(true);
    expect(all.load(at + 5_000)).toBe(FOLLOW_ROOM);
    expect(follows.take("b", "c8", at + 5_000, 0)).toBe(false);
    // Explicit questions keep two of the eight a minute.
    expect(all.take("y", "c9", at + 6_000).ok).toBe(true);
    expect(all.take("z", "c9", at + 7_000).ok).toBe(true);
    expect(all.take("w", "c9", at + 8_000)).toMatchObject({ ok: false, scope: "all" });
    expect(follows.take("b", "c8", at + 61_000, 0)).toBe(true);
  });

  it("says whether the day and the minute have room, taking nothing", () => {
    const follows = createFollowBudget(8, createLimits());
    expect(follows.room(at, 5)).toBe(true);
    expect(follows.room(at, 6)).toBe(false);
    expect(follows.take("a", "c1", at, 5)).toBe(true);
  });

  it("uses at most its share of the day, none once the day leaves only that share, and starts again the next day", () => {
    const follows = createFollowBudget(8, createLimits());
    expect(follows.take("a", "c1", at, 6)).toBe(false);
    expect(follows.take("a", "c1", at, 5)).toBe(true);
    expect(follows.take("a", "c1", at + 14_000, 5)).toBe(true);
    expect(follows.take("a", "c1", at + 120_000, 0)).toBe(false);
    expect(follows.take("a", "c1", nextQuotaDay(at), 0)).toBe(true);
  });
});

describe("createTriageBudget", () => {
  const at = Date.parse("2026-11-23T19:24:00Z");

  it("triages up to its daily limit, a tenth of it per person, and starts again the next day", () => {
    const mine = createTriageBudget(20);
    expect([mine.take("p", "c1", at), mine.take("p", "c2", at + 60_000), mine.take("p", "c3", at + 120_000)]).toEqual([true, true, false]);
    const triages = createTriageBudget(3);
    for (let i = 0; i < 3; i++) expect(triages.take(`p${i}`, `c${i}`, at + i * 60_000)).toBe(true);
    expect(triages.take("p9", "c9", at + 10 * 60_000)).toBe(false);
    expect(triages.take("p9", "c9", nextQuotaDay(at))).toBe(true);
    expect(createTriageBudget(0).take("p", "c", at)).toBe(false);
  });

  it("lets a flood wait: six a minute per person, twelve per channel, thirty in all", () => {
    const triages = createTriageBudget(10_000);
    for (let i = 0; i < 6; i++) expect(triages.take("a", "c1", at + i)).toBe(true);
    expect(triages.take("a", "c2", at + 10)).toBe(false);
    for (let i = 0; i < 6; i++) expect(triages.take(`b${i}`, "c1", at + 20 + i)).toBe(true);
    expect(triages.take("c", "c1", at + 30)).toBe(false);
    for (let i = 0; i < 18; i++) expect(triages.take(`d${i}`, `c${i + 10}`, at + 40 + i)).toBe(true);
    expect(triages.take("e", "c99", at + 100)).toBe(false);
    expect(triages.take("e", "c99", at + 61_000)).toBe(true);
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
    ["  ", { kind: "silent", why: "empty" }],
    ["Study Jam itu belajar teknologi bareng dari dasar.", { kind: "reply", text: "Study Jam itu belajar teknologi bareng dari dasar.", untagged: true }],
    ["Study Jam itu belajar bareng. [balas]", { kind: "reply", text: "Study Jam itu belajar bareng.", untagged: true }],
  ])("reads %j, keeping an untagged answer", (answer, decision) => {
    expect(decide(answer)).toEqual(decision);
  });
});

describe("triaged", () => {
  it.each<[string, Decision]>([
    ["[balas]", { kind: "reply", text: "" }],
    [" [BALAS]\nIya", { kind: "reply", text: "" }],
    ["[reaksi] 👋", { kind: "react", emoji: "👋" }],
    ["[reaksi] 🖕", { kind: "silent", why: "emoji" }],
    ["[diam]", { kind: "silent", why: "chosen" }],
    ["Iya, itu untukku.", { kind: "silent", why: "untagged" }],
  ])("reads %j, taking anything untagged as silence", (answer, decision) => {
    expect(triaged(answer)).toEqual(decision);
  });
});
