import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { SiteApiError } from "../site/api.ts";
import { EXAMPLE, SERVER_TIME, fakeSiteApi } from "../site/test-examples.ts";
import { openStore } from "../store/store.ts";
import { FOLLOW_WINDOW_MS } from "./attention.ts";
import { CHAT_TEXT, HISTORY_TURNS, MEMORY_MS, createChat } from "./chat.ts";
import { ModelError } from "./gemini.ts";
import { WIB, nextQuotaDay } from "./limits.ts";
import { WITHHELD } from "./reply.ts";
import { CHAT_CONFIG, IDS, KNOWLEDGE, fakeMessage, fakeModel, type FakeAnswer, type FakeMessageOptions } from "./test-chat.ts";

function setup(
  options: { config?: Partial<typeof CHAT_CONFIG>; answers?: FakeAnswer[]; siteApi?: ReturnType<typeof fakeSiteApi> | null; reads?: boolean; greetingMs?: number } = {},
) {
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
    reads: options.reads,
    log,
    now: () => time,
    greetingMs: options.greetingMs ?? 20,
  });
  const send = async (message: FakeMessageOptions = {}) => {
    const fake = fakeMessage({ at: time, ...message });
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
    expect(requests[0]?.turns.at(-1)?.text).toBe("<dibalas>\nFinal daring 17 Januari 2027.\n</dibalas>\n<pesan dari=\"Budi Santoso\" sekarang=\"ya\">\nterus finalnya di mana?\n</pesan>");
  });

  it("masks the message replied to, such as an announcement with mentions", async () => {
    const { send, requests } = setup();
    await send({ mention: false, content: "maksudnya?", replyTo: "<@&999999999999999999> Hubungi <@888888888888888888> di 0812-3456-7890 atau rina@example.com" });
    expect(requests[0]?.turns.at(-1)?.text).toBe(
      "<dibalas>\n@role Hubungi @seseorang di [nomor disamarkan] atau [email disamarkan]\n</dibalas>\n<pesan dari=\"Budi Santoso\" sekarang=\"ya\">\nmaksudnya?\n</pesan>",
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

  it.each<[string, FakeMessageOptions]>([
    ["a bare mention", { content: `<@${IDS.bot}>` }],
    ["a mention and a greeting", { content: `<@${IDS.bot}> hai!` }],
    ["a greeting by name", { content: "pagi gogo", mention: false }],
    ["a greeting in a DM", { dm: true, mention: false, content: "halo" }],
  ])("waves at %s when nothing follows: no words, no request", async (_, message) => {
    const { send, chat, answer, entries } = setup({ config: { dms: true } });
    const fake = await send(message);
    await chat.settled();
    expect(fake.replies).toEqual([]);
    expect(fake.reactions).toEqual(["👋"]);
    expect(answer).not.toHaveBeenCalled();
    expect(entries().find((entry) => entry.msg === "chat waved")).toBeDefined();
  });

  it("answers what follows a bare greeting, mention or not, with the greeting in front, and doesn't wave", async () => {
    const { send, chat, requests } = setup({ greetingMs: 200 });
    const greeting = await send({ content: `<@${IDS.bot}> halo` });
    const question = await send({ content: "kapan final Tech League?", mention: false });
    await chat.settled();
    expect(said(question)).toHaveLength(1);
    expect(greeting.reactions).toEqual([]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.turns.at(-1)?.text).toBe('<pesan dari="Budi Santoso" sekarang="ya">\nhalo\nkapan final Tech League?\n</pesan>');
  });

  it("answers a greeting with a question at once", async () => {
    const { send, answer } = setup();
    const fake = await send({ content: `<@${IDS.bot}> halo gogo, kapan final?` });
    expect(said(fake)).toHaveLength(1);
    expect(fake.reactions).toEqual([]);
    expect(answer).toHaveBeenCalledOnce();
  });

  it("waves only once a minute at the same person there", async () => {
    const { send, chat, advance } = setup();
    const first = await send({ content: `<@${IDS.bot}>` });
    await chat.settled();
    advance(30_000);
    const second = await send({ content: `<@${IDS.bot}> halo` });
    await chat.settled();
    expect([first.reactions, second.reactions]).toEqual([["👋"], []]);
  });
});

describe("what the model is sent", () => {
  it("is the message's text, its writer's display name and public knowledge, never a username, id or where", async () => {
    const { send, requests } = setup();
    await send({ content: `<@${IDS.bot}> emailku budi@student.example.ac.id, kapan final?` });
    const sent = JSON.stringify(requests[0]);
    expect(requests[0]?.turns.at(-1)?.text).toBe('<pesan dari="Budi Santoso" sekarang="ya">\nemailku [email disamarkan], kapan final?\n</pesan>');
    for (const secret of [IDS.author, IDS.channel, IDS.guild, IDS.bot, "budi_test", "budi@student"]) expect(sent).not.toContain(secret);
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
  const OTHER = IDS.other;
  const user = (text: string, from = "Budi Santoso") => ({ role: "user", text: `<pesan dari="${from}">\n${text}\n</pesan>` });
  const asked = (text: string, from = "Budi Santoso") => ({ role: "user", text: `<pesan dari="${from}" sekarang="ya">\n${text}\n</pesan>` });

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
    expect(turns[0]).toEqual(user("pertanyaan 2", "Rina"));
    expect(turns.at(-1)).toEqual(asked("pertanyaan 14", "Rina"));
    expect(turns.at(-3)).toEqual(user("pertanyaan 13"));
    expect(store.chatTurns(IDS.channel, 0, 20)).toHaveLength(HISTORY_TURNS);
  });

  it("shares a channel's history, telling the people apart by display name, never by username or id", async () => {
    const { send, requests, store } = setup({ answers: ["Pendaftaran 7 Desember.", "Catalyst menyusul.", "Kamu tadi tanya pendaftaran."] });
    await send({ content: `<@${IDS.bot}> kapan pendaftaran Tech League?` });
    await send({ content: `<@${IDS.bot}> oprec Catalyst kapan?`, author: { id: OTHER } });
    await send({ content: `<@${IDS.bot}> tadi aku nanya apa?` });
    expect(requests[1]?.turns.at(-1)).toEqual(asked("oprec Catalyst kapan?", "Rina"));
    expect(requests[2]?.turns).toEqual([
      user("kapan pendaftaran Tech League?"),
      { role: "model", text: "Pendaftaran 7 Desember." },
      user("oprec Catalyst kapan?", "Rina"),
      { role: "model", text: "Catalyst menyusul." },
      asked("tadi aku nanya apa?"),
    ]);
    const sent = JSON.stringify(requests);
    for (const secret of [IDS.author, OTHER, "budi_test", "Rina Wulandari"]) expect(sent).not.toContain(secret);
    expect(store.chatTurns(IDS.channel, 0, 10).map((turn) => turn.speaker)).toEqual([IDS.author, OTHER, IDS.author]);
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
    expect(requests[1]?.turns.at(-1)).toEqual(asked("di mana?", "Rina"));
  });
});

describe("reading its channels", () => {
  const jam = (at: number) => new Date(at + 7 * 60 * 60_000).toISOString().slice(11, 16).replace(":", ".");
  const gogo = (content: string, at: number) => ({ content, mention: false, author: { id: IDS.bot, bot: true }, at });

  it("shows what the channel said around the question, by name and time, with its own answers as its turns", async () => {
    const { send, requests, advance, now, answer } = setup({ reads: true, answers: ["Finalnya 17 Januari.", "Iya, daring."] });
    const asked = await send({ content: `<@${IDS.bot}> kapan final?` });
    await send(gogo("Finalnya 17 Januari.", now()));
    advance(60_000);
    await send({ content: "eh finalnya online kan?", mention: false, author: { id: IDS.other }, replyToId: asked.raw.id });
    await send({ content: `<@${IDS.bot}> iya kah?` });
    expect(answer).toHaveBeenCalledTimes(2);
    expect(requests[1]?.turns).toEqual([
      { role: "user", text: `<pesan dari="Budi Santoso" jam="${jam(now() - 60_000)}">\nkapan final?\n</pesan>` },
      { role: "model", text: "Finalnya 17 Januari." },
      {
        role: "user",
        text: `<pesan dari="Rina" jam="${jam(now())}" membalas="Budi Santoso">\neh finalnya online kan?\n</pesan>\n<pesan dari="Budi Santoso" sekarang="ya">\niya kah?\n</pesan>`,
      },
    ]);
    expect(requests[1]?.system).toContain("Pesan lain di channel ini, yang tidak ditujukan kepadamu, juga ikut sebagai konteks");
    expect(requests[1]?.system).toContain("Di channel chat kamu juga membaca pesan lain, 30 terakhir dari 24 jam terakhir, hanya di memori");
  });

  it("forgets a deleted message at once and keeps an edit", async () => {
    const { send, requests, chat } = setup({ reads: true });
    const deleted = await send({ content: "nomorku 0812-3456-7890", mention: false });
    const edited = await send({ content: "finalnya kapan ya", mention: false, author: { id: IDS.other } });
    chat.forget(IDS.channel, [deleted.raw.id]);
    chat.edit({ ...edited.raw, content: "finalnya kapan ya? online?" } as never);
    await send({ content: `<@${IDS.bot}> ada yang tahu?` });
    const sent = requests[0]?.turns.map((turn) => turn.text).join("\n") ?? "";
    expect(sent).not.toContain("nomorku");
    expect(sent).toContain("finalnya kapan ya? online?");
  });

  it("puts the stored exchanges from before what it read first, as after a restart", async () => {
    const { send, requests, store, now } = setup({ reads: true });
    store.addChatTurn({ conversation: IDS.channel, speaker: IDS.other, askedAt: now() - 60 * 60_000, question: "Catalyst kapan?", answer: "Menyusul." }, 12);
    await send({ content: "oh oke", mention: false, author: { id: IDS.other } });
    await send({ content: `<@${IDS.bot}> kalau Tech League?` });
    expect(requests[0]?.turns.map((turn) => turn.role)).toEqual(["user", "model", "user"]);
    expect(requests[0]?.turns[0]?.text).toBe('<pesan dari="Rina">\nCatalyst kapan?\n</pesan>');
    expect(requests[0]?.turns[2]?.text).toMatch(/^<pesan dari="Rina" jam="[\d.]+">\noh oke\n<\/pesan>\n<pesan dari="Budi Santoso" sekarang="ya">/);
  });

  it("leaves out other bots, its own post with nothing before it, DMs, and everything without the intent", async () => {
    const reading = setup({ reads: true, config: { dms: true } });
    await reading.send(gogo("Pengumuman: Study Jam besok.", reading.now()));
    await reading.send({ content: "beep", mention: false, author: { id: "999999999999999994", bot: true } });
    await reading.send({ content: `<@${IDS.bot}> ada info baru?` });
    await reading.send({ dm: true, mention: false, content: "di DM" });
    expect(reading.requests.map((request) => request.turns.length)).toEqual([1, 1]);
    expect(reading.requests[0]?.system).toContain("juga membaca pesan lain");

    const deaf = setup();
    await deaf.send({ content: "finalnya kapan ya", mention: false });
    await deaf.send({ content: `<@${IDS.bot}> ada yang tahu?` });
    expect(deaf.requests[0]?.turns).toHaveLength(1);
    expect(deaf.requests[0]?.system).not.toContain("juga membaca pesan lain");
  });
});

describe("answering without a mention", () => {
  const gogo = (content: string, at: number) => ({ content, mention: false, author: { id: IDS.bot, bot: true }, at });
  const said = (fake: { replies: { content?: string }[] }) => fake.replies.map((reply) => reply.content);

  /** A chat that answered a mention and saw its own answer, a minute ago; later answers are replies unless tagged. */
  async function talking(answers: FakeAnswer[], config: Partial<typeof CHAT_CONFIG> = {}) {
    const decided = answers.map((answer) => (typeof answer === "string" && !answer.startsWith("[") ? `[balas]\n${answer}` : answer));
    const chat = setup({ reads: true, answers: ["Finalnya 17 Januari.", ...decided], config });
    await chat.send({ content: `<@${IDS.bot}> kapan final?` });
    await chat.send(gogo("Finalnya 17 Januari.", chat.now()));
    chat.advance(60_000);
    return chat;
  }

  it("answers within ten minutes after it spoke, once its writer pauses, and keeps the exchange", async () => {
    const { send, chat, requests, entries, store } = await talking(["Iya, daring kok."]);
    const fake = await send({ content: "online kan?", mention: false });
    await chat.settled();
    expect(said(fake)).toEqual(["Iya, daring kok."]);
    expect(fake.channel.sendTyping).not.toHaveBeenCalled();
    expect(requests[1]?.system).toContain("Pesan sekarang=\"ya\" tidak menyebut atau membalas kamu");
    expect(requests[1]?.turns.at(-1)?.text).toContain('<pesan dari="Budi Santoso" sekarang="ya">\nonline kan?\n</pesan>');
    expect(entries().filter((entry) => entry.msg === "chat answered").map((entry) => entry.followed)).toEqual([undefined, "window"]);
    expect(store.chatTurns(IDS.channel, 0, 10)).toHaveLength(2);
  });

  it("answers a quick back-and-forth with the person it just answered, as in the live test at 03:36:14 and 03:36:28", async () => {
    const replies = ["Iya, daring.", "Daftarnya 7 Desember.", "Minta kode ke kaptennya."];
    const { send, chat, advance } = await talking(replies);
    for (const [index, text] of ["online kan?", "terus daftarnya kapan?", "kalau gabung tim temen?"].entries()) {
      const fake = await send({ content: text, mention: false });
      await chat.settled();
      expect(said(fake)).toEqual([replies[index]]);
      advance(14_000);
    }
  });

  it("still lets one person joining in through per channel per 30 seconds", async () => {
    const { send, chat, advance, entries } = await talking(["Boleh kok.", "Tidak dipakai."]);
    const joined = await send({ content: "gogo, aku boleh ikut nanya?", mention: false, author: { id: IDS.other } });
    await chat.settled();
    advance(10_000);
    const third = await send({ content: "eh gogo, finalnya online?", mention: false, author: { id: "999999999999999995" } });
    await chat.settled();
    expect(said(joined)).toEqual(["Boleh kok."]);
    expect(third.replies).toEqual([]);
    expect(entries().filter((entry) => entry.msg === "chat let a message pass").map((entry) => entry.why)).toEqual(["budget"]);
  });

  it("tells the model who wrote it to the bot, and asks it to decide first", async () => {
    const { send, chat, requests, advance } = await talking(["[diam]", "[diam]"]);
    await send({ content: "online kan?", mention: false });
    await chat.settled();
    advance(40_000);
    await send({ content: "rin, nanti jadi?", mention: false, author: { id: IDS.other } });
    await chat.settled();
    expect(requests[1]?.system).toContain("Penulisnya orang yang terakhir kamu jawab di sini. Kamu terakhir bicara di sini sekitar 1 menit lalu. Kamu membacanya karena kamu baru bicara di sini");
    expect(requests[2]?.system).toContain("Penulisnya bukan orang yang terakhir kamu jawab di sini.");
    expect(requests[0]?.system).not.toContain("Putuskan dulu");
  });

  it("reacts with the emoji the model chose, posting and keeping nothing else", async () => {
    const { send, chat, entries, store } = await talking(["[reaksi] 👍"]);
    const fake = await send({ content: "wkwk oke, aku makan siang dulu", mention: false });
    await chat.settled();
    expect(fake.reactions).toEqual(["👍"]);
    expect(fake.replies).toEqual([]);
    expect(entries().find((entry) => entry.msg === "chat reacted")).toMatchObject({ followed: "window", emoji: "👍" });
    expect(store.chatTurns(IDS.channel, 0, 10)).toHaveLength(1);
  });

  it.each<[string, FakeAnswer, string]>([
    // As the model gives it, untouched by the helper's tagging.
    ["an answer without a decision", { text: "Silakan makan siang ya!", finishReason: "STOP" }, "untagged"],
    ["an emoji off the list", "[reaksi] 🖕", "emoji"],
    ["a reply that cleaning empties", "[balas]\nhttps://evil.example", "empty"],
  ])("stays silent on %s, rather than post something nobody asked for", async (_, answer, why) => {
    const { send, chat, entries } = await talking([answer]);
    const fake = await send({ content: "oke deh, aku makan siang dulu ya", mention: false });
    await chat.settled();
    expect(fake.replies).toEqual([]);
    expect(fake.reactions).toEqual([]);
    expect(entries().find((entry) => entry.msg === "chat stayed silent")).toMatchObject({ why });
  });

  it("stays silent when the model says so, posting and keeping nothing", async () => {
    const { send, chat, entries, store } = await talking(["[diam]"]);
    const fake = await send({ content: "rin nanti malam jadi nugas?", mention: false, author: { id: IDS.other } });
    await chat.settled();
    expect(fake.replies).toEqual([]);
    expect(entries().find((entry) => entry.msg === "chat stayed silent")).toMatchObject({ followed: "window" });
    expect(store.chatTurns(IDS.channel, 0, 10)).toHaveLength(1);
  });

  it("posts an answer to a call by name even without the tag, but not one inside the window", async () => {
    const called = setup({ reads: true, answers: [{ text: "Study Jam itu belajar teknologi bareng dari dasar.", finishReason: "STOP" }] });
    const fake = await called.send({ content: "gogo, Study Jam itu apa sih?", mention: false });
    await called.chat.settled();
    expect(said(fake)).toEqual(["Study Jam itu belajar teknologi bareng dari dasar."]);
    expect(called.entries().find((entry) => entry.msg === "chat answered")).toMatchObject({ followed: "name", untagged: true });

    const { send, chat, entries } = await talking([{ text: "Iya, daring.", finishReason: "STOP" }]);
    expect((await send({ content: "online kan?", mention: false })).replies).toEqual([]);
    await chat.settled();
    expect(entries().find((entry) => entry.msg === "chat stayed silent")).toMatchObject({ why: "untagged" });
  });

  it("lets a question to another member in the conversation pass without a request", async () => {
    const { send, chat, answer, entries } = await talking(["Tidak dipakai."]);
    await send({ content: "halo semua", mention: false, author: { id: IDS.other } });
    const fake = await send({ content: "tadi gogo bilang finalnya online, bener kan rin?", mention: false });
    await chat.settled();
    expect(fake.replies).toEqual([]);
    expect(answer).toHaveBeenCalledOnce();
    expect(entries().filter((entry) => entry.msg === "chat let a message pass").map((entry) => entry.why)).toEqual(["brief", "elsewhere"]);
  });

  it("answers a follow-up and a call by name at once, without waiting", async () => {
    const { send } = await talking(["Iya, daring kok."]);
    expect(said(await send({ content: "online kan?", mention: false }))).toEqual(["Iya, daring kok."]);
    const called = setup({ reads: true, answers: ["[balas]\nFinal daring 17 Januari 2027."] });
    expect(said(await called.send({ content: "gogo, final Tech League kapan?", mention: false }))).toEqual(["Final daring 17 Januari 2027."]);
  });

  it("answers a question a few seconds after a bare greeting, the greeting opening the window", async () => {
    const { send, chat, advance, requests } = setup({ reads: true, answers: ["[balas]\nFinal daring 17 Januari 2027."] });
    const greeting = await send({ content: `<@${IDS.bot}> halo` });
    await chat.settled();
    expect(greeting.reactions).toEqual(["👋"]);
    advance(6_000);
    const question = await send({ content: "kapan final?", mention: false });
    expect(said(question)).toEqual(["Final daring 17 Januari 2027."]);
    expect(requests[0]?.system).toContain("Penulisnya baru saja menyapamu di sini, jadi pesannya kemungkinan untukmu.");
  });

  it("answers its name without having spoken", async () => {
    const { send, entries } = setup({ reads: true, answers: ["[balas]\nFinal daring 17 Januari 2027."] });
    expect(said(await send({ content: "gogo, final Tech League kapan?", mention: false }))).toHaveLength(1);
    expect(entries().find((entry) => entry.msg === "chat answered")).toMatchObject({ followed: "name" });
  });

  it("lets a message pass without asking the model when it isn't part of the conversation", async () => {
    const { send, chat, answer, advance, entries } = await talking(["Tidak dipakai."]);
    await send({ content: "oke makasih", mention: false });
    await send({ content: "tolong cek ini dong", mention: false, mentions: [IDS.other] });
    advance(FOLLOW_WINDOW_MS);
    await send({ content: "finalnya online kan?", mention: false });
    await chat.settled();
    expect(answer).toHaveBeenCalledOnce();
    expect(entries().filter((entry) => entry.msg === "chat let a message pass").map((entry) => entry.why)).toEqual(["brief", "elsewhere", "quiet"]);

    const deaf = setup();
    await deaf.send({ content: "gogo, final kapan?", mention: false });
    await deaf.chat.settled();
    expect(deaf.answer).not.toHaveBeenCalled();
  });

  it("tells no one when it can't answer: no apology, no slowing down, no rest", async () => {
    const { send, chat, entries } = await talking([new ModelError("unavailable", "answered 503")]);
    const failed = await send({ content: "online kan?", mention: false });
    await chat.settled();
    expect(failed.replies).toEqual([]);
    expect(entries().find((entry) => entry.msg === "the model did not answer")).toMatchObject({ followed: "window" });

    const capped = await talking(["Tidak dipakai."], { userDailyLimit: 1 });
    const unasked = await capped.send({ content: "online kan?", mention: false });
    await capped.chat.settled();
    expect(unasked.replies).toEqual([]);
    expect(capped.entries().find((entry) => entry.msg === "chat let a message pass")).toMatchObject({ why: "person" });

    const spent = await talking(["Tidak dipakai."], { dailyLimit: 3 });
    const quiet = await spent.send({ content: "online kan?", mention: false });
    await spent.chat.settled();
    expect(quiet.replies).toEqual([]);
    expect(spent.entries().find((entry) => entry.msg === "chat let a message pass")).toMatchObject({ why: "budget" });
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

  it("tells /status which model answered last, none before the first answer", async () => {
    const { send, chat } = setup();
    expect(chat.status().lastModel).toBeUndefined();
    await send();
    expect(chat.status().lastModel).toBe("gemini-test");
  });

  it("rests for the day once the daily limit is spent", async () => {
    const { send, answer, chat, now, advance } = setup({ config: { dailyLimit: 1 } });
    await send();
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    expect(answer).toHaveBeenCalledOnce();
    expect(chat.status()).toMatchObject({ requests: 1, limit: 1, quotaErrors: 0, restingUntil: undefined, lastModel: "gemini-test" });
    // The next quota day starts afresh.
    advance(nextQuotaDay(now()) - now());
    expect(said(await send({ author: { id: "999999999999999992" } }))).toHaveLength(1);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("answers a person up to their daily cap, says so once, and starts afresh the next day", async () => {
    const { send, answer, advance, now } = setup({ config: { userDailyLimit: 2 } });
    await send();
    advance(60 * 60_000);
    await send();
    advance(60 * 60_000);
    expect(said(await send())).toEqual([CHAT_TEXT.enoughToday("Gogo")]);
    expect(said(await send())).toEqual([]);
    // Someone else still gets answers.
    expect(said(await send({ author: { id: "999999999999999991" } }))).toHaveLength(1);
    expect(answer).toHaveBeenCalledTimes(3);
    advance(nextQuotaDay(now()) - now());
    expect(said(await send())).toHaveLength(1);
  });

  it("counts Anthropic's cap per day in WIB", async () => {
    const { send, answer, now, advance } = setup({ config: { provider: "anthropic", dailyLimit: 1 } });
    await send();
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    advance(nextQuotaDay(now(), WIB) - now());
    expect(said(await send({ author: { id: "999999999999999992" } }))).toHaveLength(1);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("counts OpenRouter's free day from midnight UTC", async () => {
    const { send, answer, now, advance } = setup({ config: { provider: "openrouter", dailyLimit: 1 } });
    await send();
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    advance(nextQuotaDay(now(), "UTC") - now());
    expect(said(await send({ author: { id: "999999999999999992" } }))).toHaveLength(1);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it("stops at OpenRouter's daily cap and rests until midnight UTC, without asking again meanwhile", async () => {
    const capped = new ModelError("quota", "answered 429", { provider: "openrouter", status: 429, daily: true });
    const { send, answer, chat, now, advance } = setup({ config: { provider: "openrouter" }, answers: [capped, "Sudah bisa lagi."] });
    expect(said(await send())).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    expect(chat.status().restingUntil).toBe(nextQuotaDay(now(), "UTC"));
    advance(60 * 60_000);
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    expect(answer).toHaveBeenCalledOnce();
    advance(nextQuotaDay(now(), "UTC") - now());
    expect(said(await send({ author: { id: "999999999999999992" } }))).toEqual(["Sudah bisa lagi."]);
  });

  it("rests as long as Google asks after a 429, without asking again meanwhile", async () => {
    const quota = new ModelError("quota", "answered 429 RESOURCE_EXHAUSTED", { status: 429, retryAfterMs: 30_000 });
    const { send, answer, chat, advance, now } = setup({ answers: [quota, "Sudah bisa lagi."] });
    expect(said(await send())).toEqual([CHAT_TEXT.resting("Gogo")]);
    expect(chat.status()).toMatchObject({ quotaErrors: 1, restingUntil: now() + 30_000 });
    advance(10_000);
    expect(said(await send({ author: { id: "999999999999999991" } }))).toEqual([CHAT_TEXT.resting("Gogo")]);
    expect(answer).toHaveBeenCalledOnce();
    advance(20_000);
    expect(said(await send({ author: { id: "999999999999999992" } }))).toEqual(["Sudah bisa lagi."]);
  });

  it("rests until the next quota day when the day's quota is gone, saying so each time", async () => {
    const quota = new ModelError("quota", "answered 429", { status: 429, daily: true });
    const { send, chat, now, advance } = setup({ answers: [quota] });
    expect(said(await send())).toEqual([CHAT_TEXT.restingToday("Gogo")]);
    expect(chat.status().restingUntil).toBe(nextQuotaDay(now()));
    advance(60 * 60_000);
    expect(said(await send())).toEqual([CHAT_TEXT.restingToday("Gogo")]);
  });
});

describe("failures", () => {
  it.each([
    ["blocked", CHAT_TEXT.blocked],
    ["unavailable", CHAT_TEXT.overloaded],
    ["unauthorized", CHAT_TEXT.failed],
    ["timeout", CHAT_TEXT.overloaded],
    ["network", CHAT_TEXT.failed],
    ["request", CHAT_TEXT.failed],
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
    expect(answered).toMatchObject([{ where: "channel", channelId: IDS.channel, finishReason: "STOP", thoughtTokens: 300, model: "gemini-test" }, { where: "dm" }]);
    expect(answered[1]).not.toHaveProperty("channelId");
  });
});
