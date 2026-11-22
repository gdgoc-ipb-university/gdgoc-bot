import { describe, expect, it } from "vitest";
import { FOLLOW_ROOM, FOLLOW_WINDOW_MS, callsOther, createFollowBudget, createTriageBudget, decide, elsewhere, triaged, weigh, type Decision, type Weighing } from "./attention.ts";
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

  it("lets a call to someone else in the conversation pass, unless it calls the bot first", () => {
    const others = ["Juara Lomba - Rina"];
    expect(weigh({ ...spoke, others, text: "tadi gogo bilang daftar lewat web league, bener kan rin?" })).toEqual({ ok: false, why: "elsewhere" });
    expect(weigh({ ...spoke, others, text: "gogo, bener kan rin?" })).toEqual({ ok: true, why: "name" });
    expect(weigh({ ...spoke, text: "tadi gogo bilang daftar lewat web league, bener kan rin?" })).toEqual({ ok: true, why: "window" });
  });
});

describe("callsOther", () => {
  const names = ["Juara Lomba - Rina", "Budi Santoso"];

  it.each([
    ["at the end, after a particle", "tadi gogo bilang daftar lewat web league, bener kan rin?"],
    ["at the end, after a comma", "finalnya online, rin?"],
    ["at the end, before particles", "nanti malam jadi nugas, rin ya?"],
    ["at the end, after ya", "aku duluan ya bud"],
    ["at the start, before a comma", "rin, finalnya online kan?"],
    ["at the start, after a greeting", "eh budi, udah daftar belum?"],
  ])("finds a call %s", (_, text) => {
    expect(callsOther(text, names, "Gogo")).toBe(true);
  });

  it.each([
    ["an ordinary last word that starts a name", "aku mau ikut lomba", names],
    ["an ordinary first word without a comma", "rin nanti jadi nugas?", names],
    ["a name nobody in the conversation has", "tadi gogo bilang finalnya online, bener kan dik?", names],
    ["a call to the bot by a short form", "bener kan gog?", ["Gogon"]],
    ["two letters", "bener kan ri?", names],
    ["nobody around", "bener kan rin?", []],
  ])("finds no call in %s", (_, text, others) => {
    expect(callsOther(text, others, "Gogo")).toBe(false);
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
  ])("reads %j inside the window", (answer, decision) => {
    expect(decide(answer, "window")).toEqual(decision);
  });

  it.each<[string, Decision]>([
    ["Study Jam itu belajar teknologi bareng dari dasar.", { kind: "reply", text: "Study Jam itu belajar teknologi bareng dari dasar.", untagged: true }],
    ["Study Jam itu belajar bareng. [balas]", { kind: "reply", text: "Study Jam itu belajar bareng.", untagged: true }],
    ["  ", { kind: "silent", why: "empty" }],
    ["[balas]\nIya, daring kok.", { kind: "reply", text: "Iya, daring kok." }],
    ["[diam]", { kind: "silent", why: "chosen" }],
    ["[reaksi] 👋", { kind: "react", emoji: "👋" }],
  ])("reads %j for a call by name or a mention, keeping an untagged answer", (answer, decision) => {
    expect(decide(answer, "name")).toEqual(decision);
    expect(decide(answer, "addressed")).toEqual(decision);
  });
});

describe("createTriageBudget", () => {
  const at = Date.parse("2026-11-23T19:24:00Z");

  it("triages up to its daily limit, and starts again the next day", () => {
    const triages = createTriageBudget(3);
    for (let i = 0; i < 3; i++) expect(triages.take(`p${i}`, `c${i}`, at + i * 60_000)).toBe(true);
    expect(triages.take("p9", "c9", at + 10 * 60_000)).toBe(false);
    expect(triages.take("p9", "c9", nextQuotaDay(at))).toBe(true);
    expect(createTriageBudget(0).take("p", "c", at)).toBe(false);
  });

  it("lets a flood wait: six a minute per person, twelve per channel, thirty in all", () => {
    const triages = createTriageBudget(1_000);
    for (let i = 0; i < 6; i++) expect(triages.take("a", "c1", at + i)).toBe(true);
    expect(triages.take("a", "c2", at + 10)).toBe(false);
    for (let i = 0; i < 6; i++) expect(triages.take(`b${i}`, "c1", at + 20 + i)).toBe(true);
    expect(triages.take("c", "c1", at + 30)).toBe(false);
    for (let i = 0; i < 18; i++) expect(triages.take(`d${i}`, `c${i + 10}`, at + 40 + i)).toBe(true);
    expect(triages.take("e", "c99", at + 100)).toBe(false);
    expect(triages.take("e", "c99", at + 61_000)).toBe(true);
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
