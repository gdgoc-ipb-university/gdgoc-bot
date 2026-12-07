import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ComponentType, RESTJSONErrorCodes, type APIActionRowComponent, type APIEmbed, type Client } from "discord.js";
import { POSTS, type Config, type PostName } from "../config.ts";
import type { Logger } from "../log.ts";
import { readPost, type Post, type PostButton } from "./render.ts";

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
  /** As Discord returns them: an uploaded image comes back as a CDN link to the upload. */
  embeds: readonly { title: string | null; description: string | null; color: number | null; image: { url: string } | null }[];
  /** Leaves out the uploads an embed shows, such as the banner. */
  attachments: ReadonlyMap<string, { name: string }>;
  /** Rows of buttons, as discord.js returns them. */
  components: readonly { components?: readonly ShownButton[] }[];
  edit(options: PostPayload): Promise<PostMessage>;
}
/** A button as discord.js returns it. */
export interface ShownButton {
  style?: number | null;
  label?: string | null;
  url?: string | null;
  customId?: string | null;
}
export interface PostChannel {
  messages: { fetch(options: string | { limit: number; before?: string }): Promise<unknown> };
  send(options: PostPayload): Promise<PostMessage>;
}
export interface PostPayload {
  content: string;
  embeds: APIEmbed[];
  files?: { attachment: Buffer; name: string }[];
  /** The uploads to keep when not all of them. A new array each time: discord.js adds `files` to it. */
  attachments?: never[];
  /** The buttons, sent only to a message that has or should have some. */
  components?: APIActionRowComponent<PostButton>[];
  allowedMentions: typeof NO_PINGS;
}

/** What the state file knows about a post: its messages and the banner the first one shows. */
interface Known {
  messageIds: readonly string[];
  bannerSha256?: unknown;
}
type PostsState = Record<string, (Known & { channelId: string }) | undefined>;

export interface SyncOptions {
  client: Client<true>;
  config: Pick<Config, "postChannels">;
  log: Logger;
  stateFile?: string;
  scanLimit?: number;
  /** The post in `content/posts/<name>.md`; replaced in tests. */
  render?: (name: string) => Promise<Post>;
}

/**
 * Brings the posts in Discord up to date with `content/posts/`. Each post is its own: a
 * failure is logged and the next post still syncs. Never throws.
 */
export async function syncPosts(options: SyncOptions): Promise<void> {
  const { client, config, log, stateFile = defaultStateFile(), scanLimit = SCAN_LIMIT, render = readPost } = options;
  const posts = (Object.keys(POSTS) as PostName[]).flatMap((name) => {
    const channelId = config.postChannels[name];
    if (channelId) return [{ name, channelId }];
    log.info("post skipped: its channel isn't set", { post: name, variable: POSTS[name] });
    return [];
  });
  if (posts.length === 0) return;
  const state = await readState(stateFile, log);

  for (const { name, channelId } of posts) {
    let syncing = false;
    try {
      const post = await render(name);
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isTextBased() || !channel.isSendable()) throw new Error("the bot can't post in this channel");
      const saved = state[name];
      const known = saved?.channelId === channelId && Array.isArray(saved.messageIds) ? saved : undefined;
      syncing = true;
      const { messageIds, ...counts } = await syncPost(channel as PostChannel, client.user.id, post, known, scanLimit);
      state[name] = { channelId, messageIds, bannerSha256: post.banner.sha256 };
      log.info("post synced", { post: name, channelId, ...counts });
    } catch (error) {
      // A half-done sync may have posted messages the state doesn't list; the next
      // start finds them by their titles instead.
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
 * Edits the post's messages whose embeds changed, sends the missing ones after them, and
 * blanks the ones it no longer needs, which a longer post later reuses. The banner is
 * uploaded again only when the first message doesn't show it or the state file doesn't
 * say it's this one. Only messages the bot wrote are ever edited, and nothing is deleted.
 */
export async function syncPost(
  channel: PostChannel,
  botId: string,
  post: Post,
  known: Known | undefined,
  scanLimit = SCAN_LIMIT,
) {
  const existing = known
    ? await fetchKnown(channel, known.messageIds)
    : await findByTitle(channel, post.messages, botId, scanLimit);
  const own = existing.filter((message) => message.author.id === botId);
  const banner = () => [{ attachment: post.banner.data, name: post.banner.name }];
  const result = { messageIds: [] as string[], posted: 0, edited: 0, unchanged: 0, blanked: 0, bannerUploaded: false };

  for (const [i, embeds] of [...post.messages, ...own.slice(post.messages.length).map((): APIEmbed[] => [])].entries()) {
    const content = embeds.length > 0 ? "" : BLANK;
    const message = own[i];
    // The buttons go under the post's last message; any other loses the ones it had.
    const buttons = i === post.messages.length - 1 ? post.buttons : [];
    const rows = buttons.length > 0 ? [{ type: ComponentType.ActionRow as const, components: buttons }] : [];
    if (!message) {
      const files = i === 0 ? { files: banner() } : {};
      const components = rows.length > 0 ? { components: rows } : {};
      result.messageIds.push((await channel.send({ content, embeds, ...files, ...components, allowedMentions: NO_PINGS })).id);
      result.posted++;
      result.bannerUploaded ||= i === 0;
      continue;
    }

    // Only the first message has an upload: the banner, kept when the state file says it's this one.
    const first = i === 0;
    const keepsBanner = first && known?.bannerSha256 === post.banner.sha256 && showsBanner(message, post.banner.name);
    const uploadsMatch = first ? keepsBanner : message.attachments.size === 0;
    const shown = shownButtons(message);
    if (uploadsMatch && message.content === content && sameEmbeds(message.embeds, embeds) && sameButtons(shown, buttons)) {
      result.unchanged++;
    } else {
      const replace = () => ({ ...(first && { files: banner() }), attachments: [] });
      const components = rows.length > 0 || shown.length > 0 ? { components: rows } : {};
      const edited = await message.edit({ content, embeds, ...(keepsBanner ? {} : replace()), ...components, allowedMentions: NO_PINGS });
      // A text-only edit relies on Discord to go on showing the upload; if it doesn't, the banner goes up again.
      const lost = keepsBanner && !showsBanner(edited, post.banner.name);
      if (lost) await message.edit({ content, embeds, ...replace(), ...components, allowedMentions: NO_PINGS });
      result[content === BLANK ? "blanked" : "edited"]++;
      result.bannerUploaded ||= (first && !keepsBanner) || lost;
    }
    result.messageIds.push(message.id);
  }
  return result;
}

/**
 * Compares embeds as Discord returns them: no text and empty text are the same, trailing
 * whitespace doesn't count, and for the banner only its presence is compared.
 */
function sameEmbeds(actual: PostMessage["embeds"], wanted: readonly APIEmbed[]): boolean {
  const text = (value: string | null | undefined) => (value ?? "").trim();
  return (
    actual.length === wanted.length &&
    wanted.every((embed, i) => {
      const other = actual[i];
      return (
        text(other?.title) === text(embed.title) &&
        text(other?.description) === text(embed.description) &&
        (other?.color ?? undefined) === embed.color &&
        Boolean(other?.image) === Boolean(embed.image)
      );
    })
  );
}

/** Every button on the message, row after row. */
function shownButtons(message: Pick<PostMessage, "components">): ShownButton[] {
  return message.components.flatMap((row) => row.components ?? []);
}

/** Compares buttons by what members see and press: style, label, and the link or custom id. */
function sameButtons(actual: readonly ShownButton[], wanted: readonly PostButton[]): boolean {
  return (
    actual.length === wanted.length &&
    wanted.every((button, i) => {
      const other = actual[i];
      return (
        other?.style === button.style &&
        (other.label ?? undefined) === button.label &&
        (other.url ?? undefined) === ("url" in button ? button.url : undefined) &&
        (other.customId ?? undefined) === ("custom_id" in button ? button.custom_id : undefined)
      );
    })
  );
}

/** Whether the first embed shows the uploaded banner, which Discord returns as a CDN link ending in `/<name>?…`. */
function showsBanner(message: Pick<PostMessage, "embeds">, name: string): boolean {
  const url = message.embeds[0]?.image?.url;
  return url !== undefined && URL.parse(url)?.pathname.endsWith(`/${name}`) === true;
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
 * `scanLimit` that start with one of its messages' first section titles, oldest first.
 * Other messages from the bot don't. When the channel is longer and none match, the post
 * may still be further back, so this refuses rather than post it twice.
 */
async function findByTitle(channel: PostChannel, messages: readonly APIEmbed[][], botId: string, scanLimit: number) {
  const titles = new Set(messages.map(firstTitle).filter((title) => title !== undefined));
  const found: PostMessage[] = [];
  let before: string | undefined;
  for (let read = 0; read < scanLimit; ) {
    // Newest first, as Discord returns them.
    const page = [...((await channel.messages.fetch({ limit: PAGE, before })) as Map<string, PostMessage>).values()];
    found.unshift(...page.filter((message) => message.author.id === botId && titles.has(titleOf(message) ?? "")).reverse());
    read += page.length;
    if (page.length < PAGE) return found;
    before = page.at(-1)?.id;
  }
  if (found.length > 0) return found;
  throw new Error(`the post isn't in the channel's last ${scanLimit} messages; not posting it, to avoid a duplicate`);
}

/** The title of the first embed that isn't the banner. */
function firstTitle(embeds: readonly { title?: string | null; image?: object | null }[]): string | undefined {
  return embeds.find((embed) => !embed.image)?.title ?? undefined;
}

/** Before #22 the posts were plain text, starting with a heading line that is now their first title. */
function titleOf(message: PostMessage): string | undefined {
  return message.embeds.length > 0 ? firstTitle(message.embeds) : /^#{1,3} (.+)/.exec(message.content)?.[1]?.trim();
}

async function readState(file: string, log: Logger): Promise<PostsState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as PostsState) : {};
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ENOENT") {
      log.warn("could not read the posts state file; finding the posts by their titles", { file, error });
    }
    return {};
  }
}
