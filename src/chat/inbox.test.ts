import { DiscordAPIError, MessageFlags, MessageReferenceType, RESTJSONErrorCodes, type Message, type MessageCreateOptions } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { SiteApiError } from "../site/api.ts";
import { SYNC_MAX_BACKOFF_MS } from "../site/backoff.ts";
import { fakeGogoSite } from "../site/test-gogo.ts";
import { openStore, type Store } from "../store/store.ts";
import { DM_BATCH_MS, DM_INTERVAL_MS, OPEN_PAUSE_MS, createInbox, noticeText, staffNoticeText, type DmChannel } from "./inbox.ts";
import { IDS, fakeMessage, type FakeMessageOptions } from "./test-chat.ts";

const START = Date.UTC(2026, 11, 25, 3);
const NOTICE = noticeText("https://www.example.com");
const refused = (code: number, status = 403) => new DiscordAPIError({ code, message: "Cannot send" }, code, status, "POST", "/channels/x/messages", {});

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

/** Discord's side of one DM: it gives ids by time, keeps the history, and honours an enforced nonce for a few minutes. */
function fakeDm() {
  let last = 0n;
  const id = () => {
    const next = BigInt(Date.now() - 1_420_070_400_000) << 22n;
    last = next > last ? next : last + 1n;
    return String(last);
  };
  const history: { id: string; at: number; content: string; nonce: string | undefined; author: { bot: boolean } }[] = [];
  const payloads: MessageCreateOptions[] = [];
  let failures: { error: Error; delivered: boolean }[] = [];
  const channel: DmChannel = {
    id: IDS.dm,
    async send(message) {
      payloads.push(message);
      const failure = failures.shift();
      const nonce = typeof message.nonce === "string" ? message.nonce : undefined;
      const known = history.find((each) => message.enforceNonce === true && each.nonce === nonce && Date.now() - each.at < 3 * 60_000);
      const made = known ?? { id: id(), at: Date.now(), content: message.content ?? "", nonce, author: { bot: true } };
      if (!known && failure?.delivered !== false) history.push(made);
      if (failure) throw failure.error;
      return { id: made.id };
    },
    messages: {
      // Discord's history doesn't say the nonce.
      fetch: async ({ after, limit }) => new Map(history.filter((each) => BigInt(each.id) > BigInt(after)).slice(0, limit).map((each) => [each.id, { ...each, nonce: null } as unknown as Message])),
    },
  };
  return {
    channel,
    payloads,
    texts: () => history.filter((each) => each.author.bot).map((each) => each.content),
    /** The next sends fail; `delivered`, Discord has the message all the same. */
    failNext: (...next: { error: Error; delivered: boolean }[]) => void (failures = next),
    /** A message someone writes there now. */
    write(content: string, options: FakeMessageOptions = {}): Message {
      vi.advanceTimersByTime(1);
      const made = { id: id(), at: Date.now(), content, nonce: undefined, author: { bot: false } };
      history.push(made);
      const fake = fakeMessage({ dm: true, mention: false, content, id: made.id, at: made.at, ...options });
      Object.assign(fake.raw.channel, channel);
      return fake.message;
    },
    /** An id for something Gogo answers now. */
    id: () => (vi.advanceTimersByTime(1), id()),
  };
}

function setup(options: { store?: Store; dm?: ReturnType<typeof fakeDm>; site?: ReturnType<typeof fakeGogoSite>; open?: (userId: string) => Promise<DmChannel> } = {}) {
  const store = options.store ?? openStore(":memory:"), dm = options.dm ?? fakeDm(), site = options.site ?? fakeGogoSite();
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => void lines.push(line) });
  const inbox = createInbox({ store, site: site.site, log, siteUrl: "https://www.example.com", open: options.open ?? (async () => dm.channel) });
  return { store, dm, site, inbox, lines };
}
const stored = (site: ReturnType<typeof fakeGogoSite>) => [...site.dms.messages.values()].map((event) => (event.op === "message" ? [event.author, event.text] : [event.op]));

/** A store in which they had the notice long ago. */
function toldStore(): Store {
  const store = openStore(":memory:");
  store.dms.setNotice(IDS.author, IDS.dm, "1");
  return store;
}

/** Someone who had the notice. */
async function told(world: ReturnType<typeof setup>) {
  await world.inbox.received(world.dm.write("Pesan pertama"));
  return world;
}

describe("the notice", () => {
  it("goes out once, in Indonesian with the privacy page, before anything is stored, and nothing from before it ever is", async () => {
    const { dm, site, inbox } = setup();
    const first = dm.write("Rahasia sebelum pemberitahuan"), second = dm.write("Yang kedua, juga sebelumnya");
    // Two at once still get one.
    await Promise.all([inbox.received(first), inbox.received(second)]);
    expect(dm.texts()).toEqual([NOTICE]);
    expect(NOTICE).toMatch(/moderator GDGoC IPB bisa membaca dan membalas chat ini.*https:\/\/www\.example\.com\/privasi/);
    // Gogo's answer to what came before it stays out too, and an edit of it.
    inbox.answered(first, dm.id(), "Jawaban soal rahasia itu");
    inbox.edited(Object.assign(first, { content: "Rahasia, diubah", editedTimestamp: Date.now() }));
    inbox.deleted(IDS.dm, first.id);
    const next = dm.write("Sesudahnya");
    await inbox.received(next);
    inbox.answered(next, dm.id(), "Oke!");
    await inbox.round();
    expect(dm.texts()).toEqual([NOTICE]);
    expect(stored(site)).toEqual([["person", "Sesudahnya"], ["gogo", "Oke!"]]);
    expect(JSON.stringify(site.calls)).not.toMatch(/ahasia/);
  });

  it("stores nothing while it can't be sent, and tries again with their next message", async () => {
    const { dm, site, inbox } = setup();
    dm.failNext({ error: refused(RESTJSONErrorCodes.CannotSendMessagesToThisUser), delivered: false }, { error: new Error("socket hang up"), delivered: false });
    for (const text of ["Satu", "Dua"]) await inbox.received(dm.write(text));
    await inbox.round();
    expect(site.dms.messages.size).toBe(0);
    await inbox.received(dm.write("Tiga"));
    await inbox.received(dm.write("Empat"));
    await inbox.round();
    expect(dm.texts()).toEqual([NOTICE]);
    expect(stored(site)).toEqual([["person", "Empat"]]);
  });

  it("isn't repeated after a restart, even one that lost track of whether it went out", async () => {
    const dm = fakeDm(), store = openStore(":memory:");
    dm.failNext({ error: new Error("socket hang up"), delivered: true });
    await setup({ dm, store }).inbox.received(dm.write("Satu"));
    // Long past the time Discord checks a nonce.
    vi.advanceTimersByTime(60 * 60_000);
    const { inbox, site } = setup({ dm, store });
    await inbox.received(dm.write("Dua"));
    await inbox.round();
    expect(dm.texts()).toEqual([NOTICE]);
    expect(stored(site)).toEqual([["person", "Dua"]]);
  });

  it("isn't sent to bots", async () => {
    const { dm, inbox } = setup();
    await inbox.received(dm.write("Beep", { author: { id: IDS.other, bot: true } }));
    expect(dm.texts()).toEqual([]);
  });
});

describe("the outbox", () => {
  it("sends a few seconds after a message, in one request, with attachments by name and type only", async () => {
    const { dm, site, inbox } = await told(setup());
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    const before = site.calls.length;
    await inbox.received(dm.write("Ini tugasku", { attachments: [{ name: "tugas.pdf", contentType: "application/pdf", url: "https://cdn.discordapp.com/x" }], stickers: [{ name: "Hore" }] }));
    await inbox.received(dm.write("Tolong cek ya"));
    await vi.advanceTimersByTimeAsync(DM_BATCH_MS - 10);
    expect(site.calls).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(10);
    expect(site.calls).toHaveLength(before + 1);
    expect(site.calls.at(-1)?.body).toMatchObject({ events: [
      { op: "message", author: "person", user: { id: IDS.author, name: "Budi Santoso", username: "budi_test" }, text: "Ini tugasku", attachments: [{ name: "tugas.pdf", type: "application/pdf" }, { name: "Hore", type: "sticker" }] },
      { text: "Tolong cek ya", attachments: [] },
    ] });
    expect(JSON.stringify(site.calls)).not.toContain("cdn.discordapp.com");
    // Idle, it only checks for replies.
    await vi.advanceTimersByTimeAsync(DM_INTERVAL_MS);
    expect(site.calls.at(-1)?.body).toEqual({ events: [], results: [] });
    await inbox.stop();
  });

  it("keeps messages while the site is down, across a restart, and sends each once with the same id", async () => {
    const world = await told(setup());
    const { dm, site, store, inbox, lines } = world;
    await inbox.received(dm.write("Isi yang tertahan"));
    site.goDown();
    expect(await inbox.round()).toBe(false);
    expect(store.dms.outboxSize()).toBe(1);
    site.comeBack();
    site.loseAnswer("dms");
    const again = setup({ dm, site, store });
    // The site has it, but its answer was lost: the same event goes again.
    expect(await again.inbox.round()).toBe(false);
    expect(await again.inbox.round()).toBe(true);
    expect(store.dms.outboxSize()).toBe(0);
    expect(stored(site)).toEqual([["person", "Isi yang tertahan"]]);
    expect([...lines, ...again.lines].join("")).not.toMatch(/tertahan|Pesan pertama/);
  });

  it("backs off while the site fails, and a new message doesn't hurry it", async () => {
    const { dm, site, inbox } = await told(setup());
    site.goDown();
    const round = vi.spyOn(site.site, "dms");
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    await inbox.received(dm.write("Halo"));
    await vi.advanceTimersByTimeAsync(DM_INTERVAL_MS * 2 - 10);
    expect(round).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10);
    expect(round).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    const calls = round.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SYNC_MAX_BACKOFF_MS);
    expect(round).toHaveBeenCalledTimes(calls + 1);
    await inbox.stop();
  });

  it("splits a backlog into requests the site takes", async () => {
    const { dm, site, inbox, store } = await told(setup());
    for (let n = 0; n < 60; n++) await inbox.received(dm.write("é".repeat(4_000)));
    const before = site.calls.length;
    await inbox.round();
    expect(site.dms.messages.size).toBe(60);
    expect(store.dms.outboxSize()).toBe(0);
    for (const { body } of site.calls.slice(before)) expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(256 * 1024);
  });

  it("says which message a reply answers by its id alone, and nothing for a forward (gdgoc-web#939)", async () => {
    const { dm, site, inbox } = setup();
    const secret = dm.write("Rahasia sebelum pemberitahuan");
    await inbox.received(secret);
    const refer = (content: string, type: MessageReferenceType | undefined, messageId = secret.id) =>
      Object.assign(dm.write(content), { reference: { channelId: IDS.dm, guildId: undefined, messageId, type } });
    const reply = refer("Yang ini", MessageReferenceType.Default);
    await inbox.received(reply);
    await inbox.received(refer("Tanpa jenis", undefined, reply.id));
    await inbox.received(refer("Diteruskan", MessageReferenceType.Forward));
    await inbox.received(dm.write("Biasa"));
    inbox.answered(reply, dm.id(), "Oke!", reply.id);
    await inbox.round();
    const { events } = site.calls.at(-1)?.body as { events: { text: string; replyTo?: string }[] };
    expect(events.map(({ text, replyTo }) => [text, replyTo])).toEqual([["Yang ini", secret.id], ["Tanpa jenis", reply.id], ["Diteruskan", undefined], ["Biasa", undefined], ["Oke!", reply.id]]);
    expect(JSON.stringify(site.calls)).not.toContain("ahasia");
  });

  it("follows edits and deletes, not a link's preview, and only in a DM that had the notice", async () => {
    const { dm, site, inbox } = await told(setup());
    const message = dm.write("Lihat https://example.com");
    await inbox.received(message);
    inbox.edited(message);
    inbox.edited(Object.assign(message, { content: "Lihat ini", editedTimestamp: Date.now() }));
    inbox.deleted(IDS.dm, message.id);
    inbox.deleted(IDS.channel, message.id);
    await inbox.round();
    const { events } = site.calls.at(-1)?.body as { events: { op: string }[] };
    expect(events).toMatchObject([{ op: "message" }, { op: "edit", id: message.id, text: "Lihat ini" }, { op: "delete", id: message.id }]);
  });

  it("sends both sides' reactions with a rising time, and logs nothing of them (gdgoc-web#945)", async () => {
    const { dm, site, inbox, lines } = await told(setup());
    const message = dm.write("Oke?"), on = { channel_id: IDS.dm, message_id: message.id }, like = { id: null, name: "👍" };
    await inbox.received(message);
    const at = Date.now(), before = lines.length;
    inbox.reacted("add", { ...on, user_id: IDS.author, emoji: like });
    inbox.reacted("add", { ...on, user_id: IDS.bot, emoji: { id: "123456789012345678", name: "pesta", animated: true } });
    inbox.reacted("remove", { ...on, user_id: IDS.author, emoji: like });
    // Deleted from its server since, so Discord has no name for it.
    inbox.reacted("clear", { ...on, emoji: { id: "123456789012345678", name: null } });
    inbox.reacted("clear", on);
    await inbox.round();
    const event = { op: "reaction", id: message.id, userId: IDS.author }, thumb = { id: null, name: "👍", animated: false };
    expect((site.calls.at(-1)?.body as { events: unknown[] }).events.slice(1)).toEqual([
      { ...event, at, change: "add", by: "person", emoji: thumb },
      { ...event, at: at + 1, change: "add", by: "gogo", emoji: { id: "123456789012345678", name: "pesta", animated: true } },
      { ...event, at: at + 2, change: "remove", by: "person", emoji: thumb },
      { ...event, at: at + 3, change: "clear", emoji: { id: "123456789012345678", name: "", animated: false } },
      { ...event, at: at + 4, change: "clear", emoji: null },
    ]);
    expect(lines.slice(before).join()).not.toMatch(/👍|pesta/);
  });

  it("ignores reactions in a server, on the notice or anything before it, and in a DM without one (gdgoc-web#945)", async () => {
    const { dm, site, inbox, store } = setup(), first = dm.write("Pertama");
    const reaction = { channel_id: IDS.dm, message_id: first.id, user_id: IDS.author, emoji: { id: null, name: "👍" } };
    inbox.reacted("add", reaction);
    await inbox.received(first);
    const next = dm.write("Kedua");
    inbox.reacted("add", reaction);
    inbox.reacted("add", { ...reaction, message_id: store.dms.notice(IDS.author)! });
    inbox.reacted("add", { ...reaction, message_id: next.id, guild_id: IDS.guild });
    inbox.reacted("add", { ...reaction, message_id: next.id, channel_id: IDS.channel });
    await inbox.round();
    expect(site.calls.at(-1)?.body).toEqual({ events: [], results: [] });
  });
});

describe("a staff reply", () => {
  const reply = { id: "balasan-1", userId: IDS.author, text: "Halo @everyone, ini pengurus." };

  it("goes out once as Gogo, pinging nobody, and is reported in the same round", async () => {
    const { dm, site, inbox } = setup({ store: toldStore() });
    site.dms.replies.push(reply);
    await inbox.round();
    await inbox.round();
    expect(dm.texts()).toEqual([reply.text]);
    expect(dm.payloads[0]).toMatchObject({ allowedMentions: { parse: [] }, enforceNonce: true, flags: MessageFlags.SuppressEmbeds });
    expect(String(dm.payloads[0]?.nonce).length).toBeLessThanOrEqual(25);
    expect(site.dms.results).toEqual([{ id: reply.id, state: "sent", messageId: expect.any(String) as unknown }]);
  });

  it.each([
    ["seconds", 5_000],
    ["an hour, when Discord no longer knows the nonce", 60 * 60_000],
  ])("isn't sent twice when the bot dies after Discord took it and comes back after %s", async (_, away) => {
    const dm = fakeDm(), store = toldStore(), site = fakeGogoSite();
    site.dms.replies.push(reply);
    // Discord has the message, and the bot never hears so.
    dm.failNext({ error: new Error("killed"), delivered: true });
    await setup({ dm, store, site }).inbox.round();
    expect(site.dms.results).toEqual([]);
    vi.advanceTimersByTime(away);
    await setup({ dm, store, site }).inbox.round();
    expect(dm.texts()).toEqual([reply.text]);
    expect(site.dms.results).toMatchObject([{ id: reply.id, state: "sent" }]);
  });

  it("isn't sent twice when the bot dies, or the answer is lost, between sending and reporting", async () => {
    const dm = fakeDm(), store = toldStore(), site = fakeGogoSite();
    site.dms.replies.push(reply);
    const first = setup({ dm, store, site });
    const { send } = dm.channel;
    dm.channel.send = async (message) => {
      const sent = await send(message);
      site.goDown();
      return sent;
    };
    await first.inbox.round();
    site.comeBack();
    // Handed out again all the same, as the site doesn't know yet.
    site.loseAnswer("dms");
    const next = setup({ dm, store, site });
    await next.inbox.round();
    await next.inbox.round();
    expect(dm.texts()).toEqual([reply.text]);
    expect(site.dms.replies).toEqual([]);
  });

  it("goes out after a crash before Discord took it, and tells apart two with the same text", async () => {
    const dm = fakeDm(), store = toldStore(), site = fakeGogoSite();
    site.dms.replies.push(reply, { ...reply, id: "balasan-2" });
    dm.failNext({ error: new Error("killed"), delivered: false });
    const first = setup({ dm, store, site });
    await first.inbox.round();
    // The person's second reply waits for the first.
    expect(dm.texts()).toEqual([]);
    dm.failNext({ error: new Error("killed"), delivered: true }, { error: new Error("killed"), delivered: false });
    await first.inbox.round();
    await setup({ dm, store, site }).inbox.round();
    await setup({ dm, store, site }).inbox.round();
    expect(dm.texts()).toEqual([reply.text, reply.text]);
    expect(site.dms.results.map(({ id, state }) => [id, state])).toEqual([["balasan-1", "sent"], ["balasan-2", "sent"]]);
  });

  it.each([
    [RESTJSONErrorCodes.CannotSendMessagesToThisUser, 403, "closed"],
    [RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds, 403, "closed"],
    [RESTJSONErrorCodes.UnknownUser, 404, "gone"],
    [RESTJSONErrorCodes.InvalidFormBodyOrContentType, 400, "refused"],
  ])("fails for good on Discord's %i, with a reason and without another try", async (code, status, reason) => {
    const { dm, site, inbox, lines } = setup({ store: toldStore() });
    site.dms.replies.push(reply);
    dm.failNext({ error: refused(code, status), delivered: false });
    await inbox.round();
    await inbox.round();
    expect(dm.payloads).toHaveLength(1);
    expect(site.dms.results).toEqual([{ id: reply.id, state: "failed", reason }]);
    expect(lines.join("")).not.toContain("pengurus");
  });

  it("fails for good when the DM can't even be opened", async () => {
    const { site, inbox } = setup({ store: toldStore(), open: () => Promise.reject(refused(RESTJSONErrorCodes.UnknownUser, 404)) });
    site.dms.replies.push(reply);
    await inbox.round();
    expect(site.dms.results).toEqual([{ id: reply.id, state: "failed", reason: "gone" }]);
  });
});

describe("a chat staff start (gdgoc-web#947)", () => {
  const first = { id: "balasan-1", userId: IDS.author, text: "Halo, ini pengurus." }, words = staffNoticeText("https://www.example.com");

  it("begins with its notice, then the message, and what the person writes back reaches the site", async () => {
    const { dm, site, inbox } = setup(), before = dm.write("Dari sebelum pemberitahuan");
    site.dms.replies.push(first, { ...first, id: "balasan-2", text: "Satu lagi" });
    await inbox.round();
    expect(words).toBe("Halo! Pengurus GDGoC IPB mau menghubungi kamu lewat Gogo. Moderator bisa membaca dan membalas chat ini. Selengkapnya: https://www.example.com/privasi#dm-gogo");
    expect(dm.texts()).toEqual([words, first.text, "Satu lagi"]);
    expect(dm.payloads[0]).toMatchObject({ allowedMentions: { parse: [] } });
    inbox.edited(Object.assign(before, { editedTimestamp: Date.now() }));
    await inbox.received(dm.write("Halo juga"));
    await inbox.round();
    expect(dm.texts()).toHaveLength(3);
    expect(stored(site)).toEqual([["person", "Halo juga"]]);
  });

  it("gets no second notice when they had one, of either kind", async () => {
    const wrote = await told(setup());
    wrote.site.dms.replies.push(first);
    await wrote.inbox.round();
    expect(wrote.dm.texts()).toEqual([NOTICE, first.text]);
  });

  it.each(["person", "staff"])("sends one notice when they write at the same moment, the %s a little earlier", async (earlier) => {
    const { dm, site, inbox } = setup();
    site.dms.replies.push(first);
    const theirs = dm.write("Kebetulan");
    await Promise.all(earlier === "person" ? [inbox.received(theirs), inbox.round()] : [inbox.round(), vi.advanceTimersByTimeAsync(0).then(() => inbox.received(theirs))]);
    await inbox.round();
    expect(dm.texts()).toEqual([earlier === "person" ? NOTICE : words, first.text]);
    expect(stored(site)).toEqual([]);
  });

  it.each([
    [RESTJSONErrorCodes.CannotSendMessagesToThisUser, "closed"],
    [RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds, "closed"],
  ])("fails with Discord's %i on the notice, without sending the message, and a retry begins with the notice again", async (code, reason) => {
    const { dm, site, inbox } = setup();
    site.dms.replies.push(first);
    dm.failNext({ error: refused(code), delivered: false });
    await inbox.round();
    expect(dm.payloads.map(({ content }) => content)).toEqual([words]);
    expect(site.dms.results).toEqual([{ id: first.id, state: "failed", reason }]);
    site.dms.replies.push({ ...first, id: "balasan-2" });
    await inbox.round();
    expect(dm.texts()).toEqual([words, first.text]);
  });

  it("holds the message back while the notice can't be sent for now, and looks for one that did go out", async () => {
    const { dm, site, inbox } = setup();
    site.dms.replies.push(first);
    dm.failNext({ error: new Error("lost"), delivered: true });
    await inbox.round();
    expect([dm.texts(), site.dms.results]).toEqual([[words], []]);
    vi.advanceTimersByTime(60 * 60_000);
    await inbox.round();
    expect(dm.texts()).toEqual([words, first.text]);
  });

  it("finds the notice of the other kind after a crash, rather than send both", async () => {
    const dm = fakeDm(), store = openStore(":memory:"), site = fakeGogoSite();
    dm.failNext({ error: new Error("killed"), delivered: true });
    await setup({ dm, store, site }).inbox.received(dm.write("Halo"));
    vi.advanceTimersByTime(60 * 60_000);
    site.dms.replies.push(first);
    await setup({ dm, store, site }).inbox.round();
    expect(dm.texts()).toEqual([NOTICE, first.text]);
  });

  it("waits a minute, and doesn't fail, when Discord says the bot opens DMs too fast", async () => {
    const dm = fakeDm(), open = vi.fn(async () => dm.channel), { site, inbox } = setup({ dm, open });
    open.mockRejectedValueOnce(refused(RESTJSONErrorCodes.OpeningDirectMessagesTooFast, 400));
    site.dms.replies.push(first);
    await inbox.round();
    vi.advanceTimersByTime(OPEN_PAUSE_MS - 1);
    await inbox.round();
    expect([open.mock.calls.length, site.dms.results]).toEqual([1, []]);
    vi.advanceTimersByTime(1);
    await inbox.round();
    expect(dm.texts()).toEqual([words, first.text]);
  });
});

describe("a stop (#302)", () => {
  it("waits for the round in flight, keeps what the site hasn't taken, and touches the store no more", async () => {
    const { dm, site, store, inbox, lines } = await told(setup());
    await inbox.received(dm.write("Tertahan saat berhenti"));
    const { promise, reject } = Promise.withResolvers<never>();
    vi.spyOn(site.site, "dms").mockReturnValueOnce(promise);
    inbox.start();
    await vi.advanceTimersByTimeAsync(0);
    const ended = vi.fn();
    const stopping = Promise.resolve(inbox.stop()).then(ended);
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).not.toHaveBeenCalled();
    reject(new SiteApiError("stopped", "/bot/v1/gogo/dms", "was given up on"));
    await stopping;
    expect(store.dms.outboxSize()).toBe(1);
    store.close();
    await vi.advanceTimersByTimeAsync(SYNC_MAX_BACKOFF_MS);
    expect(lines.filter((line) => /"level":"(warn|error)"/.test(line))).toEqual([]);
  });

  it("lets the reply Discord is taking finish and starts no other, and each arrives once after the restart", async () => {
    const dm = fakeDm(), store = toldStore(), site = fakeGogoSite();
    site.dms.replies.push({ id: "balasan-1", userId: IDS.author, text: "Satu" }, { id: "balasan-2", userId: IDS.author, text: "Dua" });
    const { inbox } = setup({ dm, store, site });
    const { promise: taken, resolve: take } = Promise.withResolvers<void>();
    const { send } = dm.channel;
    dm.channel.send = async (message) => {
      await taken;
      return send(message);
    };
    const round = inbox.round();
    await vi.advanceTimersByTimeAsync(0);
    const stopping = inbox.stop();
    take();
    await Promise.all([stopping, round]);
    expect(dm.texts()).toEqual(["Satu"]);
    expect(site.dms.results).toEqual([]);
    const restarted = setup({ dm, store, site }).inbox;
    await restarted.round();
    expect(dm.texts()).toEqual(["Satu", "Dua"]);
    expect(site.dms.results.map(({ id, state }) => [id, state])).toEqual([["balasan-1", "sent"], ["balasan-2", "sent"]]);
  });
});

describe("a takeover", () => {
  it("holds until its end, also after a restart while the site is down, and ends early when handed back", async () => {
    const { store, site, inbox } = setup();
    const until = START + 12 * 60 * 60_000;
    expect(inbox.takenOver(IDS.author)).toBe(false);
    site.dms.takeovers = [{ userId: IDS.author, until }];
    await inbox.round();
    expect([inbox.takenOver(IDS.author), inbox.takenOver(IDS.other)]).toEqual([true, false]);
    site.goDown();
    const restarted = setup({ store, site }).inbox;
    vi.setSystemTime(until - 1);
    expect(restarted.takenOver(IDS.author)).toBe(true);
    vi.setSystemTime(until);
    expect(restarted.takenOver(IDS.author)).toBe(false);
    vi.setSystemTime(START);
    site.comeBack();
    site.dms.takeovers = [];
    await restarted.round();
    expect(restarted.takenOver(IDS.author)).toBe(false);
    expect(setup({ store, site }).inbox.takenOver(IDS.author)).toBe(false);
  });
});

it("lets go of text the site never took after 30 days", async () => {
  const { dm, site, store, inbox } = await told(setup());
  await inbox.received(dm.write("Lama tertahan"));
  site.goDown();
  await inbox.round();
  vi.setSystemTime(Date.now() + 30 * 24 * 60 * 60_000 + 1);
  await inbox.round();
  expect(store.dms.outboxSize()).toBe(0);
});
