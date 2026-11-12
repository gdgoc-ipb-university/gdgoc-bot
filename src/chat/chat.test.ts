import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { SiteApiError } from "../site/api.ts";
import { EXAMPLE, SERVER_TIME, fakeSiteApi } from "../site/test-examples.ts";
import { openStore } from "../store/store.ts";
import { CHAT_TEXT, HISTORY_TURNS, MEMORY_MS, createChat, labelSpeakers } from "./chat.ts";
import { ModelError } from "./gemini.ts";
import { nextQuotaDay } from "./limits.ts";
import { WITHHELD } from "./reply.ts";
import { CHAT_CONFIG, IDS, KNOWLEDGE, fakeMessage, fakeModel, type FakeAnswer, type FakeMessageOptions } from "./test-chat.ts";

function setup(options: { config?: Partial<typeof CHAT_CONFIG>; answers?: FakeAnswer[]; siteApi?: ReturnType<typeof fakeSiteApi> | null } = {}) {
  let time = SERVER_TIME;
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
  const store = openStore(":memory:");
  const { model, answer, requests } = fakeModel(options.answers);
  const siteApi = options.siteApi === null ? undefined : (options.siteApi ?? fakeSiteApi({ events: [EXAMPLE.event] }));
  const chat = createChat({
    config: { ...CHAT_CONFIG, ...options.config },
    guildId: IDS.guild,
    siteUrl: "https://www.example.com",
    siteApi,
    store,
    model,
    knowledge: KNOWLEDGE,
    log,
    now: () => time,
  });
  const send = async (message: FakeMessageOptions = {}) => {
    const fake = fakeMessage(message);
    await chat.handle(fake.message);
    return fake;
  };
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { chat, store, answer, requests, send, lines, entries, advance: (ms: number) => (time += ms), now: () => time };
}

const said = (fake: { replies: { content?: string }[] }) => fake.replies.map((reply) => reply.content);

describe("when the chat answers", () => {
  it("answers a mention in an allowed channel, pinging no one and without link previews", async () => {
    const { send, answer } = setup({ answers: ["@everyone Final daring 17 Januari 2027: https://league.example.com/ (bukan https://evil.example)"] });
    const fake = await send();
    expect(answer).toHaveBeenCalledOnce();
    expect(fake.channel.sendTyping).toHaveBeenCalledOnce();
    expect(fake.replies).toEqual([
      {
        content: "everyone Final daring 17 Januari 2027: https://league.example.com/ (bukan)",
        allowedMentions: { parse: [], repliedUser: false },
        flags: MessageFlags.SuppressEmbeds,
        failIfNotExists: false,
      },
    ]);
  });

  it("answers a reply to one of its messages, with that message as context", async () => {
    const { send, requests } = setup();
    const fake = await send({ content: "terus finalnya di mana?", mention: false, replyTo: "Final daring 17 Januari 2027." });
    expect(said(fake)).toHaveLength(1);
    expect(requests[0]?.turns.at(-1)?.text).toBe("<dibalas>\nFinal daring 17 Januari 2027.\n</dibalas>\n<pesan dari=\"Orang 1\" sekarang=\"ya\">\nterus finalnya di mana?\n</pesan>");
  });

  it("masks the message replied to, such as an announcement with mentions", async () => {
    const { send, requests } = setup();
    await send({ mention: false, content: "maksudnya?", replyTo: "<@&999999999999999999> Hubungi <@888888888888888888> di 0812-3456-7890 atau rina@example.com" });
    expect(requests[0]?.turns.at(-1)?.text).toBe(
      "<dibalas>\n@role Hubungi @seseorang di [nomor disamarkan] atau [email disamarkan]\n</dibalas>\n<pesan dari=\"Orang 1\" sekarang=\"ya\">\nmaksudnya?\n</pesan>",
    );
  });

  it("answers in a thread of an allowed channel", async () => {
    const { send } = setup();
    expect(said(await send({ thread: true }))).toHaveLength(1);
  });

  it.each<[string, FakeMessageOptions]>([
    ["a message that doesn't mention it", { content: "kapan final?", mention: false }],
    ["a message without text, as Discord sends those not for the bot", { content: "" }],
    ["a mention in another channel", { channelId: IDS.otherChannel }],
    ["a mention in another server", { guildId: "999999999999999999" }],
    ["another bot", { author: { bot: true } }],
    ["a webhook", { webhookId: "999999999999999999" }],
    ["a DM while DMs are off", { dm: true, mention: false }],
  ])("ignores %s", async (_, message) => {
    const { send, answer } = setup();
    const fake = await send(message);
    expect(fake.replies).toEqual([]);
    expect(answer).not.toHaveBeenCalled();
  });

  it("answers every DM once DMs are allowed", async () => {
    const { send } = setup({ config: { dms: true } });
    expect(said(await send({ dm: true, mention: false, content: "halo, Catalyst kapan?" }))).toHaveLength(1);
  });

  it("answers DMs only, with no channel listed", async () => {
    const { send } = setup({ config: { dms: true, channelIds: [] } });
    expect(said(await send({ dm: true, mention: false }))).toHaveLength(1);
    expect(said(await send())).toEqual([]);
  });

  it("says hello to a bare mention without asking the model", async () => {
    const { send, answer } = setup();
    expect(said(await send({ content: `<@${IDS.bot}>` }))).toEqual([CHAT_TEXT.hello("Gogo")]);
    expect(answer).not.toHaveBeenCalled();
  });
});

describe("what the model is sent", () => {
  it("is the message's text and public knowledge, never who wrote it or where", async () => {
    const { send, requests } = setup();
    await send({ content: `<@${IDS.bot}> aku budi_test, emailku budi@student.example.ac.id, kapan final?` });
    const sent = JSON.stringify(requests[0]);
    expect(requests[0]?.turns.at(-1)?.text).toBe('<pesan dari="Orang 1" sekarang="ya">\naku budi_test, emailku [email disamarkan], kapan final?\n</pesan>');
    for (const secret of [IDS.author, IDS.channel, IDS.guild, IDS.bot, "Budi Santoso", "budi@student"]) expect(sent).not.toContain(secret);
    expect(requests[0]?.system).toContain("Final daring (Tech League)");
  });

  it("goes on without the site's data when the site fails, and says so", async () => {
    const siteApi = fakeSiteApi({ error: new SiteApiError("unavailable", "/bot/v1/programs", "answered 503", { status: 503 }) });
    const { send, requests, entries } = setup({ siteApi });
    expect(said(await send())).toHaveLength(1);
    expect(requests[0]?.system).toContain("Data situs sedang tidak bisa dibaca");
    expect(entries().find((entry) => entry.msg === "chat could not read the site")).toMatchObject({ kind: "unavailable" });
  });

  it("works without the site API", async () => {
    const { send, requests } = setup({ siteApi: null });
    await send();
    expect(requests[0]?.system).toContain("Data situs sedang tidak bisa dibaca");
  });
});

describe("memory", () => {
  const OTHER = "999999999999999993";
  const user = (text: string, from = "Orang 1") => ({ role: "user", text: `<pesan dari="${from}">\n${text}\n</pesan>` });
  const asked = (text: string, from = "Orang 1") => ({ role: "user", text: `<pesan dari="${from}" sekarang="ya">\n${text}\n</pesan>` });

  it("sends the channel's last exchanges, and forgets them after a day", async () => {
    const { send, requests, advance, chat, store } = setup({ answers: ["Satu.", "Dua.", "Tiga."] });
    await send({ content: `<@${IDS.bot}> pertama` });
    advance(60_000);
    await send({ content: `<@${IDS.bot}> kedua` });
    expect(requests[1]?.turns).toEqual([user("pertama"), { role: "model", text: "Satu." }, asked("kedua")]);

    advance(MEMORY_MS + 1);
    await send({ content: `<@${IDS.bot}> ketiga` });
    expect(requests[2]?.turns).toHaveLength(1);

    chat.purge();
    expect(store.chatTurns(IDS.channel, 0, 10).map((turn) => turn.question)).toEqual(["ketiga"]);
  });

  it("sends the last twelve exchanges and keeps no more", async () => {
    expect(HISTORY_TURNS).toBe(12);
    const { send, requests, advance, store } = setup({ answers: Array.from({ length: 14 }, (_, i) => `Jawaban ${i + 1}.`) });
    for (let i = 1; i <= 14; i++) {
      // Two people, under the limits per person.
      await send({ content: `<@${IDS.bot}> pertanyaan ${i}`, author: { id: i % 2 ? IDS.author : OTHER } });
      advance(60_000);
    }
    const turns = requests[13]?.turns ?? [];
    expect(turns).toHaveLength(2 * HISTORY_TURNS + 1);
    // The oldest kept is the second person's, so they're Orang 1 now.
    expect(turns[0]).toEqual(user("pertanyaan 2"));
    expect(turns.at(-1)).toEqual(asked("pertanyaan 14"));
    expect(turns.at(-3)).toEqual(user("pertanyaan 13", "Orang 2"));
    expect(store.chatTurns(IDS.channel, 0, 20)).toHaveLength(HISTORY_TURNS);
  });

  it("shares a channel's history, telling the people apart without a name or an id", async () => {
    const { send, requests, store } = setup({ answers: ["Pendaftaran 7 Desember.", "Catalyst menyusul.", "Kamu tadi tanya pendaftaran."] });
    await send({ content: `<@${IDS.bot}> kapan pendaftaran Tech League?` });
    await send({ content: `<@${IDS.bot}> oprec Catalyst kapan?`, author: { id: OTHER } });
    await send({ content: `<@${IDS.bot}> tadi aku nanya apa?` });
    expect(requests[1]?.turns.at(-1)).toEqual(asked("oprec Catalyst kapan?", "Orang 2"));
    expect(requests[2]?.turns).toEqual([
      user("kapan pendaftaran Tech League?"),
      { role: "model", text: "Pendaftaran 7 Desember." },
      user("oprec Catalyst kapan?", "Orang 2"),
      { role: "model", text: "Catalyst menyusul." },
      asked("tadi aku nanya apa?"),
    ]);
    const sent = JSON.stringify(requests);
    for (const secret of [IDS.author, OTHER, "budi_test", "Budi Santoso"]) expect(sent).not.toContain(secret);
    expect(store.chatTurns(IDS.channel, 0, 10).map((turn) => turn.speaker)).toEqual([IDS.author, OTHER, IDS.author]);
  });

  it("labels people in the order they first asked", () => {
    const label = labelSpeakers(["b", "a", "b", "c"], "d");
    expect(["a", "b", "c", "d"].map(label)).toEqual(["Orang 2", "Orang 1", "Orang 3", "Orang 4"]);
    expect(labelSpeakers(["b", "a"], "a")("a")).toBe("Orang 2");
  });

  it("keeps each channel and DM apart", async () => {
    const { send, requests } = setup({ config: { dms: true } });
    await send({ content: `<@${IDS.bot}> di channel` });
    await send({ dm: true, mention: false, content: "di DM" });
    expect(requests[1]?.turns).toHaveLength(1);
  });

  it("doesn't repeat a replied-to answer the model already sees, also one to someone else", async () => {
    const { send, requests } = setup({ answers: ["Final daring 17 Januari 2027."] });
    await send();
    await send({ content: "di mana?", mention: false, replyTo: "Final daring 17 Januari 2027.", author: { id: OTHER } });
    expect(requests[1]?.turns.at(-1)).toEqual(asked("di mana?", "Orang 2"));
  });
});

describe("limits", () => {
  it("answers a person three times a minute, then says to slow down once", async () => {
    const { send, answer } = setup();
    for (let i = 0; i < 3; i++) await send();
    expect(said(await send())).toEqual([CHAT_TEXT.slowDown]);
    expect(said(await send())).toEqual([]);
    expect(answer).toHaveBeenCalledTimes(3);
  });

  it("rests for the day once the daily limit is spent", async () => {
    const { send, answer, chat, now, advance } = setup({ config: { dailyLimit: 1 } });
    await send();
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.restingToday("Gogo", "https://www.example.com")]);
    expect(answer).toHaveBeenCalledOnce();
    expect(chat.status()).toMatchObject({ requests: 1, limit: 1, quotaErrors: 0, restingUntil: undefined });
    // The next quota day starts afresh.
    advance(nextQuotaDay(now()) - now());
    expect(said(await send({ author: { id: "999999999999999992" } }))).toHaveLength(1);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("rests as long as Google asks after a 429, without asking again meanwhile", async () => {
    const quota = new ModelError("quota", "answered 429 RESOURCE_EXHAUSTED", { status: 429, retryAfterMs: 30_000 });
    const { send, answer, chat, advance, now } = setup({ answers: [quota, "Sudah bisa lagi."] });
    expect(said(await send())).toEqual([CHAT_TEXT.resting("Gogo", "https://www.example.com")]);
    expect(chat.status()).toMatchObject({ quotaErrors: 1, restingUntil: now() + 30_000 });
    advance(10_000);
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.resting("Gogo", "https://www.example.com")]);
    expect(answer).toHaveBeenCalledOnce();
    advance(20_000);
    expect(said(await send({ author: { id: "999999999999999992" } }))).toEqual(["Sudah bisa lagi."]);
  });

  it("rests until the next quota day when the day's quota is gone, saying so each time", async () => {
    const quota = new ModelError("quota", "answered 429", { status: 429, daily: true });
    const { send, chat, now, advance } = setup({ answers: [quota] });
    expect(said(await send())).toEqual([CHAT_TEXT.restingToday("Gogo", "https://www.example.com")]);
    expect(chat.status().restingUntil).toBe(nextQuotaDay(now()));
    advance(60 * 60_000);
    expect(said(await send())).toEqual([CHAT_TEXT.restingToday("Gogo", "https://www.example.com")]);
  });
});

describe("failures", () => {
  it.each([
    ["blocked", CHAT_TEXT.blocked],
    ["unavailable", CHAT_TEXT.failed],
    ["unauthorized", CHAT_TEXT.failed],
    ["timeout", CHAT_TEXT.failed],
  ] as const)("answers a %s model with a short apology", async (kind, text) => {
    const { send, entries } = setup({ answers: [new ModelError(kind, "failed")] });
    expect(said(await send())).toEqual([text]);
    expect(entries().find((entry) => entry.msg === "the model did not answer")).toMatchObject({ kind });
  });

  it("marks an answer cut by the token limit", async () => {
    const { send } = setup({ answers: [{ text: "Final daring hari Minggu, 17", finishReason: "MAX_TOKENS" }] });
    expect(said(await send())).toEqual(["Final daring hari Minggu, 17…"]);
  });

  it("logs a purge that fails, without throwing", () => {
    const { chat, store, entries } = setup();
    store.close();
    expect(() => chat.purge()).not.toThrow();
    expect(entries().find((entry) => entry.level === "error")).toMatchObject({ msg: "could not purge the chat's memory" });
  });

  it("withholds an answer that looks like a flag", async () => {
    const { send } = setup({ answers: ["Flagnya GDGoCIPB{rahasia}."] });
    expect(said(await send())).toEqual([WITHHELD]);
  });

  it("apologises when the answer is empty once cleaned", async () => {
    const { send } = setup({ answers: ["https://evil.example"] });
    expect(said(await send())).toEqual([CHAT_TEXT.blocked]);
  });

  it("logs an unexpected error and apologises", async () => {
    const { send, entries } = setup({ answers: [new TypeError("boom")] });
    expect(said(await send())).toEqual([CHAT_TEXT.failed]);
    expect(entries().find((entry) => entry.level === "error")).toMatchObject({ msg: "chat failed", where: "channel" });
  });

  it("never logs what anyone wrote", async () => {
    const { send, lines } = setup({ config: { dms: true }, answers: ["Jawaban rahasia."] });
    await send({ content: `<@${IDS.bot}> pertanyaan rahasia` });
    await send({ dm: true, mention: false, content: "DM rahasia" });
    expect(lines.join("\n")).not.toMatch(/rahasia/);
    const answered = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.msg === "chat answered");
    expect(answered).toMatchObject([{ where: "channel", channelId: IDS.channel, finishReason: "STOP", thoughtTokens: 300 }, { where: "dm" }]);
    expect(answered[1]).not.toHaveProperty("channelId");
  });
});
