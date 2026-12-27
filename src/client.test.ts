import { ApplicationFlags, IntentsBitField, Partials } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { INTENTS, createClient, messageContentAllowed } from "./client.ts";
import { createLogger } from "./log.ts";

describe("createClient", () => {
  it("asks for the three intents and no privileged one", async () => {
    const client = createClient();
    try {
      expect(new IntentsBitField(INTENTS).toArray()).toEqual(["Guilds", "GuildMessages", "GuildMessageTyping", "DirectMessages", "DirectMessageTyping"]);
      expect(client.options.intents.toArray()).toEqual(["Guilds", "GuildMessages", "GuildMessageTyping", "DirectMessages", "DirectMessageTyping"]);
      expect(client.options.allowedMentions).toEqual({ parse: [] });
    } finally {
      await client.destroy();
    }
  });
});

describe("partials", () => {
  it.each([
    [false, [Partials.Channel]],
    [true, [Partials.Channel, Partials.Message]],
  ])("and reactions take in messages the bot no longer holds only with the DM inbox: %s", async (dmInbox, partials) => {
    const client = createClient({ dmInbox });
    expect(client.options.partials).toEqual(partials);
    // Reactions in DMs too (gdgoc-web#945), and in servers never.
    expect(client.options.intents.has("DirectMessageReactions")).toBe(dmInbox);
    expect(client.options.intents.has("GuildMessageReactions")).toBe(false);
    await client.destroy();
  });
});

describe("the Message Content intent", () => {
  it("is asked for only when told", async () => {
    const client = createClient({ messageContent: true });
    try {
      expect(client.options.intents.toArray()).toEqual(["Guilds", "GuildMessages", "GuildMessageTyping", "DirectMessages", "DirectMessageTyping", "MessageContent"]);
    } finally {
      await client.destroy();
    }
  });

  it.each([
    [ApplicationFlags.GatewayMessageContent, true, undefined],
    [ApplicationFlags.GatewayMessageContentLimited | ApplicationFlags.ApplicationCommandBadge, true, undefined],
    [ApplicationFlags.ApplicationCommandBadge, false, "the Message Content intent is off in the Discord Developer Portal, so the chat reads only messages for it"],
  ])("is allowed by the application's flags %i: %s", async (flags, allowed, warning) => {
    const lines: string[] = [];
    const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
    const get = vi.fn(async () => ({ id: "1", flags }));
    expect(await messageContentAllowed({ get }, log)).toBe(allowed);
    expect(get).toHaveBeenCalledWith("/applications/@me");
    expect(lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual(warning ? [warning] : []);
  });

  it("isn't asked for when the flags can't be read", async () => {
    const lines: string[] = [];
    const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
    expect(await messageContentAllowed({ get: async () => Promise.reject(new Error("503")) }, log)).toBe(false);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ level: "warn", msg: "could not read the application's intents, so the chat reads only messages for it" });
  });
});
