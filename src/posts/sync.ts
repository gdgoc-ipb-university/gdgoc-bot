import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { RESTJSONErrorCodes, type Client } from "discord.js";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { readPost } from "./render.ts";

/** Mentions render as names and never notify anyone, whatever the client's defaults. */
const NO_PINGS = { parse: [] };

/** A zero-width space, for a message the post no longer needs: Discord refuses an empty one. */
export const BLANK = "\u200b";

/** How far back the bot looks for a post the state file doesn't know. */
export const SCAN_LIMIT = 1000;
const PAGE = 100;

/** Next to the updater's state on the VM: ~/.local/state/gdgoc-bot/. */
export function defaultStateFile(env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "gdgoc-bot", "posts.json");
}

/** The parts of a discord.js message and channel the sync uses, so tests can fake them. */
export interface PostMessage {
  id: string;
  author: { id: string };
  content: string;
  edit(options: { content: string; allowedMentions: typeof NO_PINGS }): Promise<unknown>;
}
export interface PostChannel {
  messages: { fetch(options: string | { limit: number; before?: string }): Promise<unknown> };
  send(options: { content: string; allowedMentions: typeof NO_PINGS }): Promise<PostMessage>;
}

type PostsState = Record<string, { channelId: string; messageIds: string[] } | undefined>;

export interface SyncOptions {
  client: Client<true>;
  config: Pick<Config, "rulesChannelId" | "welcomeChannelId">;
  log: Logger;
  stateFile?: string;
  scanLimit?: number;
  /** The messages for `content/posts/<name>.md`; replaced in tests. */
  render?: (name: string) => Promise<string[]>;
}

/**
 * Brings the rules and the welcome post in Discord up to date with `content/posts/`. Each
 * post is its own: a failure is logged and the next post still syncs. Never throws.
 */
export async function syncPosts(options: SyncOptions): Promise<void> {
  const { client, config, log, stateFile = defaultStateFile(), scanLimit = SCAN_LIMIT, render = readPost } = options;
  const posts = [
    { name: "rules", channelId: config.rulesChannelId, variable: "RULES_CHANNEL_ID" },
    { name: "welcome", channelId: config.welcomeChannelId, variable: "WELCOME_CHANNEL_ID" },
  ].flatMap(({ name, channelId, variable }) => {
    if (channelId) return [{ name, channelId }];
    log.info("post skipped: its channel isn't set", { post: name, variable });
    return [];
  });
  if (posts.length === 0) return;
  const state = await readState(stateFile, log);

  for (const { name, channelId } of posts) {
    let syncing = false;
    try {
      const messages = await render(name);
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased() || !channel.isSendable()) throw new Error("the bot can't post in this channel");
      const saved = state[name];
      const known = saved?.channelId === channelId && Array.isArray(saved.messageIds) ? saved.messageIds : undefined;
      syncing = true;
      const { messageIds, ...counts } = await syncPost(channel as PostChannel, client.user.id, messages, known, scanLimit);
      state[name] = { channelId, messageIds };
      log.info("post synced", { post: name, channelId, ...counts });
    } catch (error) {
      // A half-done sync may have posted messages the state doesn't list; the next
      // start finds them by their headings instead.
      if (syncing) state[name] = undefined;
      log.error("could not sync post", { post: name, channelId, error });
    }
  }

  try {
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(`${stateFile}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
    await rename(`${stateFile}.tmp`, stateFile);
  } catch (error) {
    log.error("could not save the posts state file", { file: stateFile, error });
  }
}

/**
 * Edits the post's messages whose text changed, sends the missing ones after them, and
 * blanks the ones it no longer needs, which a longer text later reuses. Only messages
 * the bot wrote are ever edited, and nothing is deleted.
 */
export async function syncPost(
  channel: PostChannel,
  botId: string,
  messages: readonly string[],
  known: readonly string[] | undefined,
  scanLimit = SCAN_LIMIT,
) {
  const existing = known ? await fetchKnown(channel, known) : await findByHeading(channel, messages, botId, scanLimit);
  const own = existing.filter((message) => message.author.id === botId);
  const result = { messageIds: [] as string[], posted: 0, edited: 0, unchanged: 0, blanked: 0 };

  for (const [i, content] of [...messages, ...own.slice(messages.length).map(() => BLANK)].entries()) {
    const message = own[i];
    if (!message) {
      result.messageIds.push((await channel.send({ content, allowedMentions: NO_PINGS })).id);
      result.posted++;
      continue;
    }
    if (message.content === content) result.unchanged++;
    else {
      await message.edit({ content, allowedMentions: NO_PINGS });
      result[content === BLANK ? "blanked" : "edited"]++;
    }
    result.messageIds.push(message.id);
  }
  return result;
}

/** The messages the state file lists, minus any deleted since. */
async function fetchKnown(channel: PostChannel, ids: readonly string[]): Promise<PostMessage[]> {
  const found: PostMessage[] = [];
  for (const id of ids) {
    try {
      found.push((await channel.messages.fetch(id)) as PostMessage);
    } catch (error) {
      if ((error as { code?: unknown }).code !== RESTJSONErrorCodes.UnknownMessage) throw error;
    }
  }
  return found;
}

/**
 * Without the state file, the post's messages are the bot's own among the channel's last
 * `scanLimit` that start with one of its heading lines, oldest first. Other messages from
 * the bot don't. When the channel is longer and none match, the post may still be further
 * back, so this refuses rather than post it twice.
 */
async function findByHeading(channel: PostChannel, messages: readonly string[], botId: string, scanLimit: number) {
  const headings = new Set(messages.map(firstLine));
  const found: PostMessage[] = [];
  let before: string | undefined;
  for (let read = 0; read < scanLimit; ) {
    // Newest first, as Discord returns them.
    const page = [...((await channel.messages.fetch({ limit: PAGE, before })) as Map<string, PostMessage>).values()];
    found.unshift(...page.filter((message) => message.author.id === botId && headings.has(firstLine(message.content))).reverse());
    read += page.length;
    if (page.length < PAGE) return found;
    before = page.at(-1)?.id;
  }
  if (found.length > 0) return found;
  throw new Error(`the post isn't in the channel's last ${scanLimit} messages; not posting it, to avoid a duplicate`);
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

async function readState(file: string, log: Logger): Promise<PostsState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as PostsState) : {};
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ENOENT") {
      log.warn("could not read the posts state file; finding the posts by their headings", { file, error });
    }
    return {};
  }
}
