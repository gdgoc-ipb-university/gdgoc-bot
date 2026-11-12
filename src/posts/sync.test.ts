import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { renderPost } from "./render.ts";
import { BLANK, defaultStateFile, syncPosts, type SyncOptions } from "./sync.ts";

const BOT = "100000000000000001";
const MEMBER = "100000000000000002";
const RULES = "200000000000000001";
const WELCOME = "200000000000000002";
const discordError = (message: string, code: number) => Object.assign(new Error(message), { code });

/** A text channel holding messages oldest first, answering fetches newest first like Discord. */
function fakeChannel() {
  let nextId = 300000000000000000n;
  const history: { id: string; author: { id: string }; content: string; edit: ReturnType<typeof vi.fn> }[] = [];
  const add = (authorId: string, content: string) => {
    const message = { id: String(nextId++), author: { id: authorId }, content, edit: vi.fn() };
    message.edit.mockImplementation(async (options: { content: string }) => Object.assign(message, options));
    history.push(message);
    return message;
  };
  const fetch = vi.fn(async (options: string | { limit: number; before?: string }) => {
    if (typeof options === "string") {
      const message = history.find((candidate) => candidate.id === options);
      if (!message) throw discordError("Unknown Message", 10008);
      return message;
    }
    const older = history.filter((message) => !options.before || BigInt(message.id) < BigInt(options.before));
    return new Map(older.reverse().slice(0, options.limit).map((message) => [message.id, message]));
  });
  return {
    history,
    add,
    texts: () => history.map((message) => message.content),
    edits: () => history.flatMap((message) => message.edit.mock.calls),
    isTextBased: () => true,
    isSendable: () => true,
    messages: { fetch },
    send: vi.fn(async (options: { content: string }) => add(BOT, options.content)),
  };
}

async function setup() {
  const stateFile = join(await mkdtemp(join(tmpdir(), "posts-")), "gdgoc-bot", "posts.json");
  const channels = new Map<string, ReturnType<typeof fakeChannel>>([[RULES, fakeChannel()], [WELCOME, fakeChannel()]]);
  // Messages as they are, or Markdown to render.
  const texts: Record<string, string[] | string> = { rules: ["# Rules\nBe kind"], welcome: ["# Welcome\nHi"] };
  const lines: string[] = [];
  const client = {
    user: { id: BOT },
    channels: {
      fetch: vi.fn(async (id: string) => {
        const channel = channels.get(id);
        if (!channel) throw discordError("Unknown Channel", 10003);
        return channel;
      }),
    },
  };
  const sync = (config: SyncOptions["config"] = { rulesChannelId: RULES, welcomeChannelId: WELCOME }, scanLimit?: number) =>
    syncPosts({
      client: client as unknown as Client<true>,
      config,
      log: createLogger({ level: "debug", write: (line) => lines.push(line) }),
      stateFile,
      scanLimit,
      render: async (name) => {
        const text = texts[name] ?? [];
        return typeof text === "string" ? renderPost(text) : text;
      },
    });
  const entries = () => lines.splice(0).map((line) => JSON.parse(line) as Record<string, unknown>);
  const rules = channels.get(RULES)!;
  return { stateFile, texts, client, sync, entries, rules, welcome: channels.get(WELCOME)! };
}

describe("syncPosts", () => {
  it("posts each post once on the first start, without pings", async () => {
    const { sync, entries, rules, welcome, stateFile } = await setup();
    await sync();
    expect(rules.send).toHaveBeenCalledExactlyOnceWith({ content: "# Rules\nBe kind", allowedMentions: { parse: [] } });
    expect(welcome.texts()).toEqual(["# Welcome\nHi"]);
    expect(entries()).toMatchObject([
      { msg: "post synced", post: "rules", posted: 1, edited: 0, unchanged: 0 },
      { msg: "post synced", post: "welcome", posted: 1 },
    ]);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      rules: { channelId: RULES, messageIds: [rules.history[0]?.id] },
      welcome: { channelId: WELCOME, messageIds: [welcome.history[0]?.id] },
    });
  });

  it("changes nothing on a restart with the same text", async () => {
    const { sync, entries, rules } = await setup();
    await sync();
    entries();
    await sync();
    expect(rules.send).toHaveBeenCalledOnce();
    expect(rules.edits()).toEqual([]);
    expect(entries()[0]).toMatchObject({ post: "rules", posted: 0, edited: 0, unchanged: 1 });
  });

  it("edits the same message when the text changed", async () => {
    const { sync, texts, rules } = await setup();
    await sync();
    texts.rules = ["# Rules\nBe kind, always"];
    await sync();
    expect(rules.send).toHaveBeenCalledOnce();
    expect(rules.texts()).toEqual(["# Rules\nBe kind, always"]);
  });

  it("adds a message when the post grows, blanks it when it shrinks, and reuses it", async () => {
    const { sync, texts, rules } = await setup();
    await sync();
    texts.rules = ["# Rules\nBe kind", "## More\nAnd patient"];
    await sync();
    expect(rules.texts()).toEqual(["# Rules\nBe kind", "## More\nAnd patient"]);
    texts.rules = ["# Rules\nBe kind"];
    await sync();
    expect(rules.texts()).toEqual(["# Rules\nBe kind", BLANK]);
    texts.rules = ["# Rules\nBe kind", "## Again"];
    await sync();
    expect(rules.texts()).toEqual(["# Rules\nBe kind", "## Again"]);
    expect(rules.send).toHaveBeenCalledTimes(2);
  });

  it("finds its post by heading when the state file is lost, leaving other messages alone", async () => {
    const { sync, texts, entries, stateFile, welcome } = await setup();
    welcome.add(MEMBER, "# Welcome\nHi");
    await sync();
    welcome.add(BOT, "Another announcement");
    welcome.add(MEMBER, "Hello!");
    await rm(stateFile);
    texts.welcome = ["# Welcome\nHi there"];
    await sync();
    expect(welcome.send).toHaveBeenCalledOnce();
    expect(welcome.texts()).toEqual([
      "# Welcome\nHi",
      "# Welcome\nHi there",
      "Another announcement",
      "Hello!",
    ]);
    expect(entries().filter((entry) => entry.level !== "info")).toEqual([]);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toMatchObject({ welcome: { messageIds: [welcome.history[1]?.id] } });
  });

  it("posts nothing when the post may be further back than it looks", async () => {
    const { sync, entries, rules } = await setup();
    for (let i = 0; i < 4; i++) rules.add(MEMBER, `Message ${String(i)}`);
    // 100 per page, so a limit of 1 reads one full page and stops.
    for (let i = 0; i < 100; i++) rules.add(MEMBER, "Hi");
    await sync({ rulesChannelId: RULES, welcomeChannelId: undefined }, 1);
    expect(rules.send).not.toHaveBeenCalled();
    expect(entries()).toMatchObject([
      { msg: "post skipped: its channel isn't set", post: "welcome", variable: "WELCOME_CHANNEL_ID" },
      {
        level: "error",
        msg: "could not sync post",
        post: "rules",
        error: { message: "the post isn't in the channel's last 1 messages; not posting it, to avoid a duplicate" },
      },
    ]);
  });

  it("skips a post without a channel, without reading or writing the state file", async () => {
    const { sync, entries, client, stateFile } = await setup();
    await sync({ rulesChannelId: undefined, welcomeChannelId: undefined });
    expect(client.channels.fetch).not.toHaveBeenCalled();
    expect(entries().map((entry) => entry.variable)).toEqual(["RULES_CHANNEL_ID", "WELCOME_CHANNEL_ID"]);
    await expect(readFile(stateFile)).rejects.toThrow();
  });

  it("logs a post it can't send and still syncs the other", async () => {
    const { sync, texts, entries, welcome } = await setup();
    texts.rules = "# Rules\nAsk {role:nobody}";
    welcome.send.mockRejectedValueOnce(discordError("Missing Permissions", 50013));
    await sync({ rulesChannelId: RULES, welcomeChannelId: "200000000000000099" });
    await sync();
    expect(entries()).toMatchObject([
      { level: "error", post: "rules", error: { name: "PostError", message: "unknown placeholders: {role:nobody}" } },
      { level: "error", post: "welcome", error: { message: "Unknown Channel", code: 10003 } },
      { level: "error", post: "rules" },
      { level: "error", post: "welcome", error: { code: 50013 } },
    ]);
  });
});

describe("defaultStateFile", () => {
  it("sits next to the updater's state", () => {
    expect(defaultStateFile({ XDG_STATE_HOME: "/state" })).toBe("/state/gdgoc-bot/posts.json");
    expect(defaultStateFile({})).toMatch(/\/\.local\/state\/gdgoc-bot\/posts\.json$/);
  });
});
