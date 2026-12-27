import { EventEmitter } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Collection, Events, PermissionFlagsBits, PermissionsBitField, Status, type APIEmbed, type Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { STOP_LIMIT_MS, readHealth, startBot } from "./bot.ts";
import { CHAT_CONFIG, fakeMessage, fakeModel } from "./chat/test-chat.ts";
import type { ChatModel } from "./chat/gemini.ts";
import { fakeInteraction } from "./commands/test-interaction.ts";
import type { Command } from "./commands/types.ts";
import type { Config } from "./config.ts";
import { createLogger } from "./log.ts";
import type { SiteApi } from "./site/api.ts";
import { fakeSiteApi } from "./site/test-examples.ts";

const config: Config = {
  discordBotToken: "test-token",
  discordClientId: "111111111111111111",
  discordGuildId: "222222222222222222",
  siteUrl: "https://www.example.com",
  siteApi: undefined,
  healthPort: 0,
  incidentWebhookUrl: undefined,
  logLevel: "debug",
  postChannels: {},
  staffLogChannelId: undefined,
  staffRoleIds: [],
  memberCommandsPublic: false,
  memberRoleId: undefined,
  creatorId: undefined,
  announce: {
    eventsChannelId: undefined,
    tasksChannelId: undefined,
    eventsPingRoleId: undefined,
    tasksPingRoleId: undefined,
    intervalMinutes: 5,
  },
  remind: { beforeHours: [24, 2], pingRoleId: undefined },
};

/** Just enough of discord.js's Client for startBot and readHealth. */
class FakeClient extends EventEmitter {
  readyAt: Date | null = null;
  ws = { ping: -1, shards: new Collection([[0, { status: Status.Connecting }]]) };
  login = vi.fn(async () => "test-token");
  destroy = vi.fn(async () => {});
  channels = { fetch: vi.fn(async () => Promise.reject(Object.assign(new Error("Missing Access"), { code: 50001 }))) };
  isReady() {
    return this.readyAt !== null && this.ws.shards.get(0)?.status === Status.Ready;
  }
  connect(guildIds: string[]) {
    this.readyAt = new Date();
    this.ws.ping = 40;
    this.ws.shards.set(0, { status: Status.Ready });
    const guilds = { cache: new Map(guildIds.map((id) => [id, {}])) };
    this.emit(Events.ClientReady, { guilds, user: { id: config.discordClientId }, channels: this.channels });
  }
}

async function setup(
  options: {
    put?: () => Promise<unknown>;
    get?: () => Promise<unknown>;
    login?: () => Promise<string>;
    config?: Config;
    siteApi?: SiteApi;
    storeFile?: string;
    chatModel?: ChatModel;
    /** The bot's own commands rather than a test command. */
    ownCommands?: boolean;
  } = {},
) {
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
  const client = new FakeClient();
  if (options.login) client.login.mockImplementation(options.login);
  const rest = { put: vi.fn(options.put ?? (async () => [])), get: vi.fn(options.get ?? (async () => ({ flags: 0 }))) };
  const command: Command = { data: { name: "ping", description: "test" }, execute: vi.fn(async () => {}) };
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const postsStateFile = join(await mkdtemp(join(tmpdir(), "bot-")), "posts.json");
  const start = () =>
    startBot({
      config: options.config ?? config,
      log,
      client: client as unknown as Client,
      rest,
      commands: options.ownCommands ? undefined : [command],
      siteApi: options.siteApi,
      postsStateFile,
      storeFile: options.storeFile ?? join(dirname(postsStateFile), "store.db"),
      chatModel: options.chatModel,
    });
  const healthUrl = () => `http://127.0.0.1:${String(entries().find((entry) => entry.msg === "health endpoint listening")?.port)}/health`;
  return { client, rest, command, entries, start, healthUrl };
}

const announcing: Config = {
  ...config,
  siteApi: { url: "https://example-deployment.convex.site", key: "test-key" },
  announce: { ...config.announce, eventsChannelId: "333333333333333333" },
};

describe("startBot", () => {
  it("serves health, registers the commands, then logs in with the token", async () => {
    const { client, rest, entries, start, healthUrl } = await setup();
    const bot = await start();
    try {
      expect(rest.put).toHaveBeenCalledOnce();
      expect(client.login).toHaveBeenCalledWith("test-token");
      expect(entries().map((entry) => entry.msg)).toEqual([
        "health endpoint listening",
        "site api not configured, so /event, /tugas, announcements and reminders are off",
        "the chat is off: neither CHAT_CHANNEL_IDS nor CHAT_DMS is set",
        "registered slash commands",
      ]);
      expect((await fetch(healthUrl())).status).toBe(503);

      client.connect([config.discordGuildId]);
      const response = await fetch(healthUrl());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "ok", gatewayPingMs: 40 });
      expect(entries().find((entry) => entry.msg === "connected to discord")).toMatchObject({ guilds: 1 });
    } finally {
      await bot.stop();
    }
    expect(client.destroy).toHaveBeenCalledOnce();
  });

  it("warns when the bot isn't in the configured server", async () => {
    const { client, entries, start } = await setup();
    const bot = await start();
    client.connect(["333333333333333333"]);
    await bot.stop();
    expect(entries().find((entry) => entry.level === "warn")).toMatchObject({ guildId: config.discordGuildId });
  });

  it("routes slash commands to their handler", async () => {
    const { client, command, start } = await setup();
    const bot = await start();
    client.emit(Events.InteractionCreate, fakeInteraction());
    await vi.waitFor(() => expect(command.execute).toHaveBeenCalledOnce());
    await bot.stop();
  });

  it("syncs the posts once connected, logging what fails", async () => {
    const { client, entries, start } = await setup({ config: { ...config, postChannels: { rules: "333333333333333333" } } });
    const bot = await start();
    client.connect([config.discordGuildId]);
    await vi.waitFor(() => expect(entries().find((entry) => entry.msg === "could not sync post")).toBeDefined());
    expect(client.channels.fetch).toHaveBeenCalledWith("333333333333333333");
    expect(entries().filter((entry) => entry.post)).toMatchObject([
      { msg: "post skipped: its channel isn't set", post: "welcome" },
      { msg: "post skipped: its channel isn't set", post: "perkenalan" },
      { msg: "post skipped: its channel isn't set", post: "verifikasi" },
      { msg: "could not sync post", post: "rules", error: { code: 50001 } },
    ]);
    await bot.stop();
  });

  it("answers staff's /status with how it is doing, the last errors included", async () => {
    const { client, start } = await setup({ ownCommands: true, put: () => Promise.reject(new Error("Missing Access")) });
    const bot = await start();
    client.connect([config.discordGuildId]);
    const interaction = fakeInteraction({
      commandName: "status",
      memberPermissions: new PermissionsBitField([PermissionFlagsBits.ManageGuild]),
      member: { roles: [] },
    });
    client.emit(Events.InteractionCreate, interaction);
    await vi.waitFor(() => expect(interaction.reply).toHaveBeenCalledOnce());
    const [answer] = interaction.reply.mock.calls[0] as unknown as [{ embeds: APIEmbed[] }];
    expect(answer.embeds[0]?.fields?.map((field) => field.value)).toEqual([
      expect.stringMatching(/^Menyala kurang dari semenit · ping gateway 40 ms$/),
      "Mati",
      "Pengumuman mati, pengingat mati",
      "Tidak ada",
      expect.stringMatching(/ · `could not register slash commands` \(Error\)$/),
    ]);
    await bot.stop();
  });

  it("still logs in when registration fails", async () => {
    const { client, entries, start } = await setup({ put: () => Promise.reject(new Error("Missing Access")) });
    const bot = await start();
    expect(client.login).toHaveBeenCalledOnce();
    expect(entries().find((entry) => entry.level === "error")).toMatchObject({ msg: "could not register slash commands" });
    await bot.stop();
  });

  it("frees the health port when login fails", async () => {
    const { start, healthUrl } = await setup({
      login: () => Promise.reject(Object.assign(new Error("An invalid token was provided."), { code: "TokenInvalid" })),
    });
    await expect(start()).rejects.toMatchObject({ code: "TokenInvalid" });
    await expect(fetch(healthUrl())).rejects.toThrow();
  });
});

describe("readHealth", () => {
  it("is starting before the first connection, then ok, then reconnecting", () => {
    const client = new FakeClient();
    const read = () => readHealth(client as unknown as Client, 0, 65_500);
    expect(read()).toEqual({ status: "starting", gatewayPingMs: null, uptimeSeconds: 65 });
    client.connect([]);
    expect(read()).toMatchObject({ status: "ok", gatewayPingMs: 40 });
    client.ws.shards.set(0, { status: Status.Reconnecting });
    expect(read()).toMatchObject({ status: "reconnecting" });
  });
});

describe("startBot with announcements", () => {
  it("polls the site's changes once connected, and stops with the bot", async () => {
    const siteApi = fakeSiteApi();
    const { client, entries, start } = await setup({ config: announcing, siteApi });
    const bot = await start();
    expect(entries().find((entry) => entry.msg === "announcements on")).toMatchObject({ eventsChannelId: "333333333333333333", intervalMinutes: 5 });
    expect(siteApi.changes).not.toHaveBeenCalled();
    client.connect([config.discordGuildId]);
    await vi.waitFor(() => expect(entries().map((entry) => entry.msg)).toContain("announcements start from now"));
    await bot.stop();
    expect(siteApi.changes).toHaveBeenCalledOnce();
  });

  it("reads the site's tasks for reminders with the tasks channel set, and stops with the bot", async () => {
    const siteApi = fakeSiteApi();
    const withTasks = { ...announcing, announce: { ...announcing.announce, tasksChannelId: "444444444444444444" } };
    const { client, entries, start } = await setup({ config: withTasks, siteApi });
    const bot = await start();
    expect(entries().find((entry) => entry.msg === "reminders on")).toMatchObject({ beforeHours: [24, 2] });
    expect(siteApi.tasks).not.toHaveBeenCalled();
    client.connect([config.discordGuildId]);
    await vi.waitFor(() => expect(siteApi.tasks).toHaveBeenCalledOnce());
    await bot.stop();
  });

  it("leaves reminders off without the tasks channel", async () => {
    const siteApi = fakeSiteApi();
    const { client, entries, start } = await setup({ config: announcing, siteApi });
    const bot = await start();
    client.connect([config.discordGuildId]);
    await bot.stop();
    expect(entries().map((entry) => entry.msg)).toContain("reminders are off: ANNOUNCE_TASKS_CHANNEL_ID isn't set");
    expect(siteApi.tasks).not.toHaveBeenCalled();
  });

  it("stays off without a channel", async () => {
    const siteApi = fakeSiteApi();
    const off = { ...announcing, announce: config.announce };
    const { client, entries, start } = await setup({ config: off, siteApi });
    const bot = await start();
    client.connect([config.discordGuildId]);
    await bot.stop();
    expect(entries().map((entry) => entry.msg)).toContain(
      "announcements and reminders are off: neither ANNOUNCE_EVENTS_CHANNEL_ID nor ANNOUNCE_TASKS_CHANNEL_ID is set",
    );
    expect(siteApi.changes).not.toHaveBeenCalled();
  });

  it("runs without them when the store can't be opened", async () => {
    const siteApi = fakeSiteApi();
    const blocked = join(await mkdtemp(join(tmpdir(), "bot-")), "file");
    await writeFile(blocked, "");
    const { client, entries, start } = await setup({ config: announcing, siteApi, storeFile: join(blocked, "store.db") });
    const bot = await start();
    expect(client.login).toHaveBeenCalled();
    client.connect([config.discordGuildId]);
    await bot.stop();
    expect(entries().find((entry) => entry.level === "error")?.msg).toBe("could not open the store, so announcements and reminders are off");
    expect(siteApi.changes).not.toHaveBeenCalled();
  });
});

describe("startBot with the chat", () => {
  const chatting: Config = { ...config, discordGuildId: "222222222222222222", chat: CHAT_CONFIG };

  it("starts ExosAI with community memory but without thinking controls or web search", async () => {
    const chat = { ...CHAT_CONFIG, provider: "exosai" as const, models: ["deepseek-v4.1-flash:free"], apiKey: "test-exosai", triageDailyLimit: 0 };
    const { start, entries } = await setup({ config: { ...chatting, chat } });
    const bot = await start();
    await bot.stop();
    const startup = entries().find((entry) => entry.msg === "chat on");
    expect(startup).toMatchObject({ provider: "exosai", models: chat.models, web: false, communityMemory: true, digestDailyLimit: 0 });
    expect(startup).not.toHaveProperty("thinkingLevel");
    expect(JSON.stringify(entries())).not.toContain(chat.apiKey);
  });

  it("answers a mention in an allowed channel, and stops listening with the bot", async () => {
    const { model, answer } = fakeModel(["Hai!"]);
    const { client, entries, start } = await setup({ config: chatting, chatModel: model });
    const bot = await start();
    expect(entries().find((entry) => entry.msg === "chat on")).toMatchObject({ provider: "gemini", models: ["gemini-test"], channelIds: CHAT_CONFIG.channelIds, dms: false, web: false });
    const fake = fakeMessage();
    client.emit(Events.MessageCreate, fake.message);
    // The answer waits a reading pause and its typing time, as a person would (#155).
    await vi.waitFor(() => expect(fake.replies).toHaveLength(1), { timeout: 5_000 });
    await bot.stop();
    client.emit(Events.MessageCreate, fakeMessage().message);
    expect(answer).toHaveBeenCalledOnce();
  });

  it("stops within its limit though Discord never answers, leaving the store open under what still runs (#302)", async () => {
    const { client, entries, start } = await setup({ config: chatting, chatModel: fakeModel(["Hai!"]).model });
    const bot = await start();
    const fake = fakeMessage();
    fake.raw.reply.mockReturnValue(new Promise(() => {}));
    client.emit(Events.MessageCreate, fake.message);
    await vi.waitFor(() => expect(fake.raw.reply).toHaveBeenCalled(), { timeout: 5_000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stopping = bot.stop();
      await vi.advanceTimersByTimeAsync(STOP_LIMIT_MS - 1);
      expect(client.destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
    expect(client.destroy).toHaveBeenCalledOnce();
    expect(entries().at(-1)).toMatchObject({ level: "warn", msg: "stopping before the work in flight has ended" });
  });

  it("drops an answer whose message is deleted meanwhile, also where it doesn't read every message (#155)", async () => {
    const { model, answer, pause } = fakeModel(["Hai!"]);
    const { client, entries, start } = await setup({ config: chatting, chatModel: model });
    const bot = await start();
    const release = pause();
    const fake = fakeMessage();
    client.emit(Events.MessageCreate, fake.message);
    await vi.waitFor(() => expect(answer).toHaveBeenCalledOnce());
    client.emit(Events.MessageDelete, fake.message);
    release();
    expect(entries().find((entry) => entry.msg === "chat dropped a draft")).toMatchObject({ why: "deleted" });
    await bot.stop();
    expect(fake.replies).toEqual([]);
  });

  it("reads its channels when the Developer Portal allows it, and asks Discord only when it may", async () => {
    const allowed = await setup({ config: chatting, chatModel: fakeModel().model, get: async () => ({ flags: 1 << 18 }) });
    await (await allowed.start()).stop();
    expect(allowed.entries().find((entry) => entry.msg === "chat on")).toMatchObject({ reads: true });

    const refused = await setup({ config: chatting, chatModel: fakeModel().model });
    await (await refused.start()).stop();
    expect(refused.entries().find((entry) => entry.msg === "chat on")).toMatchObject({ reads: false });
    expect(refused.entries().find((entry) => entry.level === "warn")?.msg).toMatch(/^the Message Content intent is off/);

    const off = await setup({ config: { ...chatting, chat: { ...CHAT_CONFIG, follow: false } }, chatModel: fakeModel().model });
    await (await off.start()).stop();
    expect(off.rest.get).not.toHaveBeenCalled();
    expect(off.entries().find((entry) => entry.msg === "chat on")).toMatchObject({ reads: false });
  });

  it("runs without it when the store can't be opened", async () => {
    const blocked = join(await mkdtemp(join(tmpdir(), "bot-")), "file");
    await writeFile(blocked, "");
    const { client, entries, start } = await setup({ config: chatting, chatModel: fakeModel().model, storeFile: join(blocked, "store.db") });
    const bot = await start();
    expect(client.login).toHaveBeenCalled();
    expect(entries().find((entry) => entry.level === "error")?.msg).toBe("could not open the store, so the chat is off");
    expect(client.listenerCount(Events.MessageCreate)).toBe(0);
    await bot.stop();
  });
});
