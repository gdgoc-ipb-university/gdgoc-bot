import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiscordAPIError, Events, RESTJSONErrorCodes, type Client } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { openStore } from "../store/store.ts";
import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";
import { SiteApiError } from "../site/api.ts";
import { fakeGogoSite } from "../site/test-gogo.ts";
import { REPORT_INTERVAL_MS, activityDays, channelReport, createSiteReports, memoryLogLine, startChat, sweepLeavers } from "./start.ts";
import { CHAT_CONFIG, IDS, fakeMessage, fakeModel } from "./test-chat.ts";

const GUILD = "222222222222222222";
const STAYED = "555555555555555555";
const LEFT = "666666666666666666";
const UNSURE = "777777777777777777";

describe("stopping (#302)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives up the requests to the site at once, closes the store after them, and keeps what the site hasn't taken", async () => {
    const storeFile = join(await mkdtemp(join(tmpdir(), "chat-")), "store.db");
    const before = openStore(storeFile);
    before.sync.startSyncing();
    before.sync.setSyncState("imported", "true");
    before.sync.queueFact({ op: "touch", ref: "ref-1", siteId: null, lastUsedAt: 1 });
    before.dms.queue({ op: "delete", id: "300000000000000010" }, Date.now());
    before.close();
    const pending: { signal: AbortSignal; fail: (cause: unknown) => void }[] = [];
    vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) => {
      const { promise, reject } = Promise.withResolvers<never>();
      signal.addEventListener("abort", () => reject(signal.reason));
      pending.push({ signal, fail: reject });
      return promise;
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const lines: string[] = [];
      const client = Object.assign(new EventEmitter(), { user: { id: IDS.bot, displayName: "Gogo" }, guilds: { cache: new Map() }, ws: new EventEmitter(), isReady: () => true });
      const chat = await startChat({
        client: client as unknown as Client,
        config: { ...CHAT_CONFIG, dms: true, dmInbox: true },
        guildId: IDS.guild,
        siteUrl: "https://www.example.com",
        siteApi: undefined,
        siteSync: { url: "https://www.example.com", key: "test-key" },
        model: fakeModel().model,
        storeFile,
        log: createLogger({ level: "debug", write: (line) => void lines.push(line) }),
      });
      client.emit(Events.ClientReady);
      await vi.waitFor(() => expect(pending).toHaveLength(2));
      await chat?.stop();
      expect(pending.map(({ signal }) => signal.aborted)).toEqual([true, true]);
      for (const { fail } of pending) fail(new Error("late"));
      await new Promise(setImmediate);
      expect(unhandled).not.toHaveBeenCalled();
      expect(lines.filter((line) => /"level":"(warn|error)"/.test(line))).toEqual([]);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    const after = openStore(storeFile);
    expect([after.sync.outboxSize(), after.dms.outboxSize()]).toEqual([1, 1]);
    after.close();
  });
});

describe("sweepLeavers (#100)", () => {
  it("deletes the notes of members Discord no longer knows in the server, and keeps the rest when it can't tell", async () => {
    const store = openStore(":memory:");
    for (const id of [STAYED, LEFT, UNSURE]) store.saveNote(id, "Track Web.", 0);
    // Teachers too (#127).
    for (const id of [STAYED, LEFT]) store.addTeacher(id, "200000000000000009", 0);
    const unknown = new DiscordAPIError({ code: RESTJSONErrorCodes.UnknownMember, message: "Unknown Member" }, RESTJSONErrorCodes.UnknownMember, 404, "GET", "/guilds/x/members/y", {});
    const fetch = vi.fn(async ({ user: id, force }: { user: string; force: boolean }) => {
      expect(force).toBe(true);
      if (id === LEFT) throw unknown;
      if (id === UNSURE) throw new Error("socket hang up");
      return {};
    });
    const client = { guilds: { cache: new Map([[GUILD, { members: { fetch } }]]) } } as never;
    const lines: string[] = [];
    expect(await sweepLeavers(client, GUILD, store, createLogger({ level: "info", write: (line) => void lines.push(line) }))).toBe(2);
    expect(store.noteOwners()).toEqual([STAYED, UNSURE]);
    expect(store.teachers().map((teacher) => teacher.userId)).toEqual([STAYED]);
    expect(lines.join("")).not.toContain(LEFT);
  });
});

describe("memoryLogLine (#118)", () => {
  it("says what changed and whether staff or a member gave it, never who", () => {
    expect(memoryLogLine({ action: "save", fact: { id: 3, text: "Ngumpul tiap `Jumat`.", topic: "kebiasaan", source: "member" } })).toBe(
      "Gogo menyimpan ingatan #3 [kebiasaan] (dari member): Ngumpul tiap 'Jumat'.",
    );
    // Staff's changes with /ingatan say which staff member.
    expect(memoryLogLine({ action: "forget", fact: { id: 4, text: "Maskot bebek.", topic: "maskot", source: "staff" } }, "200000000000000009")).toBe("<@200000000000000009> menghapus ingatan #4 [maskot] (dari pengurus): Maskot bebek.");
  });
});

describe("the website reports (#129)", () => {
  it("reports the public text channels, in order, with whether CHAT_CHANNEL_IDS lists each", () => {
    const everyone = { id: "1" };
    const channel = (id: string, name: string, type: ChannelType, position: number, visible = true) => ({
      id,
      name,
      type,
      topic: null,
      position,
      parent: { name: "Komunitas", position: 0 },
      isThread: () => false,
      permissionsFor: () => ({ has: (flag: bigint) => flag === PermissionFlagsBits.ViewChannel && visible }),
    });
    const guild = {
      roles: { everyone },
      channels: {
        cache: new Map(
          [channel("2", "ngobrol", ChannelType.GuildText, 1), channel("3", "info", ChannelType.GuildAnnouncement, 0), channel("4", "voice", ChannelType.GuildVoice, 2), channel("5", "pengurus", ChannelType.GuildText, 3, false)].map((each) => [each.id, each]),
        ),
      },
    } as unknown as Pick<Guild, "channels" | "roles">;
    expect(channelReport(guild, ["2"])).toEqual([
      { id: "3", name: "info", category: "Komunitas", position: 0, envChat: false },
      { id: "2", name: "ngobrol", category: "Komunitas", position: 1, envChat: true },
    ]);
  });

  it("sends today's and the seven days before's counts, today's with its limits, and forgets older days", () => {
    const store = openStore(":memory:");
    const now = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 2 });
    store.sync.countActivity("2026-11-20", "dm", { reactions: 1 });
    store.sync.countActivity("2026-11-10", "333", { answers: 9 });
    const limits = { answers: { used: 3, cap: 300 } };
    const days = activityDays(store, now, limits);
    expect(days.map((day) => day.day)).toEqual(["2026-11-24", "2026-11-20"]);
    expect(days[0]).toEqual({ day: "2026-11-24", channels: [{ channelId: "333", answers: 2, chimeIns: 0, reactions: 0, requests: 0, limited: 0, learned: 0, costMicroUsd: 0 }], limits });
    expect(days[1]).not.toHaveProperty("limits");
    expect(store.sync.activity(["2026-11-10"])).toEqual([]);
  });

  it("sends no counts of a channel @everyone can't view", () => {
    const store = openStore(":memory:");
    const now = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 2 });
    store.sync.countActivity("2026-11-24", "444", { answers: 1 });
    store.sync.countActivity("2026-11-24", "dm", { answers: 1 });
    const [today] = activityDays(store, now, undefined, (channelId) => channelId === "333");
    expect(today?.channels.map((each) => each.channelId)).toEqual(["333", "dm"]);
  });
});

describe("createSiteReports (#129)", () => {
  function setup() {
    const store = openStore(":memory:");
    let at = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 1 });
    const site = { channels: vi.fn(async () => ({ known: 1, storeId: "s", serverTime: 0 })), activity: vi.fn(async () => ({ days: 1, skipped: [], storeId: "s", serverTime: 0 })) };
    const lines: string[] = [];
    const reports = createSiteReports({
      site,
      store,
      log: createLogger({ write: (line) => void lines.push(line) }),
      channels: () => [{ id: "333", name: "ngobrol", category: null, position: 0, envChat: false }],
      limitsToday: () => undefined,
      isPublic: () => true,
      now: () => at,
    });
    return { site, reports, lines, later: (ms: number) => void (at += ms) };
  }

  it("logs a report that failed, sends the other, and tries it again next round", async () => {
    const { site, reports, lines, later } = setup();
    site.channels.mockRejectedValueOnce(new SiteApiError("server", "/bot/v1/gogo/channels", "answered 500", { status: 500 }));
    await expect(reports.send()).resolves.toBeUndefined();
    expect(site.activity).toHaveBeenCalledTimes(1);
    expect(lines.some((line) => line.includes("could not report to the site") && line.includes('"report":"channels"'))).toBe(true);
    later(60_000);
    await reports.send();
    expect(site.channels).toHaveBeenCalledTimes(2);
    // Sent, the channels wait for a change; the counts for 10 minutes.
    expect(site.activity).toHaveBeenCalledTimes(1);
    later(REPORT_INTERVAL_MS);
    await reports.send();
    expect([site.channels.mock.calls.length, site.activity.mock.calls.length]).toEqual([2, 2]);
    reports.channelsChanged();
    await reports.send();
    expect(site.channels).toHaveBeenCalledTimes(3);
  });
});

describe("the DM inbox (gdgoc-web#929)", () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 25, 3) }));
  afterEach(() => void vi.useRealTimers());

  async function setup(config: Partial<typeof CHAT_CONFIG>) {
    const site = fakeGogoSite();
    const { model } = fakeModel(["Halo juga!"]);
    const sent: string[] = [];
    const channel = { id: IDS.dm, send: async ({ content }: { content: string }) => (sent.push(content), { id: `20000000000000000${sent.length}` }), messages: { fetch: async () => new Map() } };
    const client = Object.assign(new EventEmitter(), {
      user: { id: IDS.bot, displayName: "Gogo" },
      guilds: { cache: new Map() },
      isReady: () => true,
      ws: new EventEmitter(),
      users: { createDM: async () => channel },
    });
    const chat = await startChat({
      client: client as unknown as Client,
      config: { ...CHAT_CONFIG, ...config },
      guildId: IDS.guild,
      siteUrl: "https://www.example.com",
      siteApi: undefined,
      model,
      syncSite: site.site,
      storeFile: join(await mkdtemp(join(tmpdir(), "chat-")), "store.db"),
      log: createLogger({ write: () => {} }),
      wait: async (_ms, signal) => !signal.aborted,
    });
    client.emit(Events.ClientReady);
    const write = async (id: string, content: string) => {
      const fake = fakeMessage({ dm: true, mention: false, content, id, replyId: `${id.slice(0, -1)}9` });
      Object.assign(fake.raw.channel, { send: channel.send, messages: channel.messages });
      client.emit(Events.MessageCreate, fake.message);
      await vi.advanceTimersByTimeAsync(5_000);
      return { ...fake, answers: fake.replies.map((reply) => reply.content) };
    };
    return { site, sent, client, chat, write };
  }

  it("tells someone first, then answers, and from then on sends both sides, edits and deletes to the site", async () => {
    const { site, sent, client, chat, write } = await setup({ dms: true, dmInbox: true });
    expect((await write("100000000000000010", "Pertama")).answers).toEqual(["Halo juga!"]);
    expect(sent).toHaveLength(1);
    const next = await write("300000000000000010", "Kedua");
    expect(next.answers).toEqual(["Halo juga!"]);
    expect(sent).toHaveLength(1);
    client.emit(Events.MessageUpdate, { partial: true, content: null }, Object.assign(next.raw, { content: "Kedua, diubah", editedTimestamp: Date.now(), partial: false }));
    // An update without its text says nothing.
    client.emit(Events.MessageUpdate, { partial: true, content: null }, { ...next.raw, content: null, partial: true });
    client.emit(Events.MessageDelete, { id: next.message.id, channelId: IDS.dm, partial: true });
    await vi.advanceTimersByTimeAsync(10_000);
    const events = site.calls.filter((call) => call.endpoint === "dms").flatMap(({ body }) => (body as { events: { op: string; author?: string; text?: string }[] }).events);
    expect(events.map(({ op, author, text }) => [op, author, text])).toEqual([
      ["message", "person", "Kedua"], ["message", "gogo", "Halo juga!"], ["edit", undefined, "Kedua, diubah"], ["delete", undefined, undefined],
    ]);
    // Gogo answers as a reply to their message (gdgoc-web#939).
    expect(events[1]).toMatchObject({ replyTo: next.message.id });
    await chat?.stop();
  });

  it("sends staff's reply as Gogo and leaves the person's next message to staff, whose text still reaches the site", async () => {
    const { site, sent, chat, write } = await setup({ dms: true, dmInbox: true });
    await write("100000000000000010", "Pertama");
    site.dms.replies.push({ id: "balasan-1", userId: IDS.author, text: "Ini pengurus" });
    site.dms.takeovers = [{ userId: IDS.author, until: Date.now() + 60_000 }];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent.at(-1)).toBe("Ini pengurus");
    expect((await write("300000000000000010", "Makasih kak")).answers).toEqual([]);
    expect([...site.dms.messages.values()]).toMatchObject([{ author: "person", text: "Makasih kak" }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await write("300000000000000020", "Gogo?")).answers).toEqual(["Halo juga!"]);
    await chat?.stop();
  });

  it("sends reactions to the site and answers none (gdgoc-web#945)", async () => {
    const { site, sent, client, chat, write } = await setup({ dms: true, dmInbox: true });
    await write("100000000000000010", "Pertama");
    const { message, answers } = await write("300000000000000010", "Kedua");
    await vi.advanceTimersByTimeAsync(10_000);
    const on = { channel_id: IDS.dm, message_id: message.id }, emoji = { id: null, name: "👍" };
    client.ws.emit("MESSAGE_REACTION_ADD", { ...on, user_id: IDS.author, emoji }, 0);
    client.ws.emit("MESSAGE_REACTION_ADD", { ...on, user_id: IDS.author, emoji, guild_id: IDS.guild, channel_id: IDS.channel }, 0);
    client.ws.emit("MESSAGE_REACTION_REMOVE", { ...on, user_id: IDS.bot, emoji }, 0);
    client.ws.emit("MESSAGE_REACTION_REMOVE_EMOJI", { ...on, emoji }, 0);
    client.ws.emit("MESSAGE_REACTION_REMOVE_ALL", on, 0);
    await vi.advanceTimersByTimeAsync(10_000);
    const events = site.calls.filter((call) => call.endpoint === "dms").flatMap(({ body }) => (body as { events: { op: string }[] }).events);
    expect(events.filter(({ op }) => op === "reaction")).toMatchObject([
      { change: "add", by: "person" }, { change: "remove", by: "gogo" }, { change: "clear", emoji: { name: "👍" } }, { change: "clear", emoji: null },
    ]);
    expect([answers, sent.length]).toEqual([["Halo juga!"], 1]);
    await chat?.stop();
    expect(client.ws.eventNames()).toEqual([]);
  });

  it.each([{ dms: true }, { dms: false, dmInbox: true }])("tells nobody and sends nothing with %o", async (config) => {
    const { site, sent, client, chat, write } = await setup(config);
    await write("100000000000000010", "Pertama");
    await write("300000000000000010", "Kedua");
    expect(client.ws.eventNames()).toEqual([]);
    expect(sent).toEqual([]);
    expect(site.calls.some((call) => call.endpoint === "dms")).toBe(false);
    await chat?.stop();
  });
});
