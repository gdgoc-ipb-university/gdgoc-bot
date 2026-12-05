import { RESTJSONErrorCodes, type APIEmbed, type Client } from "discord.js";
import { NO_PINGS, cardPost, sendableChannel } from "../channels.ts";
import type { Logger } from "../log.ts";
import { SiteApiError, isTransient, type SiteApi, type SiteChanges } from "../site/api.ts";
import type { AnnouncementKind, Store } from "../store/store.ts";
import { cardSha256, eventCard, taskCard } from "./cards.ts";
import { announceTimelines } from "./timeline.ts";

/** The store's cursor for `/bot/v1/changes`: the `since` of the next poll. */
export const CHANGES_CURSOR = "changes";

/** Where each kind of post goes and whom it pings; unset turns a channel or a ping off. */
export interface AnnounceTargets {
  eventsChannelId: string | undefined;
  /** For tasks whose cohort has no channel of its own. */
  tasksChannelId: string | undefined;
  eventsPingRoleId: string | undefined;
  tasksPingRoleId: string | undefined;
}

export interface PollOptions {
  client: Client<true>;
  siteApi: SiteApi;
  store: Store;
  config: AnnounceTargets;
  log: Logger;
  now?: () => number;
}

export interface PollResult {
  /** Set when the site asked the bot to wait before asking again. */
  retryAfterMs?: number;
}

/** An item from `/changes`, ready to post or to edit the bot's post with. */
interface Item {
  kind: AnnouncementKind;
  itemId: string;
  updatedAt: number;
  /** Whether to post it when the bot hasn't yet; otherwise only an earlier post is edited. */
  isNew: boolean;
  channelId: string;
  card: APIEmbed;
  pingRoleId: string | undefined;
  /** When a held post of it stops being news: an event's end. */
  staleAt: number | null;
}

/** What a new post needs. */
type NewPost = Pick<Item, "kind" | "itemId" | "updatedAt" | "channelId" | "card" | "pingRoleId">;

/**
 * Asks the site what changed since the last poll, posts what is new and edits the posts
 * whose card changed. The first poll only sets the cursor, so what already exists isn't
 * posted. The cursor moves on only when every item went through, so a failed one comes
 * again next time; posts are keyed on the item's id, so nothing is posted twice. A new
 * post for a channel staff paused is held in the store, and goes out at the first poll
 * after the pause ends. A program's milestones never get cards: a change to its schedule gets
 * one message instead (`announceTimelines`). Never throws: failures are logged and retried at
 * the next poll.
 */
export async function pollChanges(options: PollOptions): Promise<PollResult> {
  const { log } = options;
  try {
    await poll(options);
    return {};
  } catch (error) {
    if (!(error instanceof SiteApiError)) {
      log.error("could not announce the site's changes", { error });
      return {};
    }
    log[isTransient(error) ? "warn" : "error"]("could not read the site's changes", { kind: error.kind, status: error.status, error });
    return error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs };
  }
}

async function poll(options: PollOptions): Promise<void> {
  const { siteApi, store, log, now = Date.now } = options;
  const since = store.cursor(CHANGES_CURSOR);
  const changes = await siteApi.changes(since ?? now());
  if (since === undefined) {
    store.setCursor(CHANGES_CURSOR, changes.next);
    log.info("announcements start from now", { since: changes.next });
    return;
  }

  await releaseHeld(options);
  let failed = 0;
  for (const item of await itemsOf(options, changes, since)) {
    if (!(await announce(options, item))) failed++;
  }
  await announceTimelines(options, changes);
  if (failed > 0) {
    log.warn("announcements left for the next poll", { failed });
    return;
  }
  store.setCursor(CHANGES_CURSOR, changes.next);
  log.debug("announcements polled", { events: changes.events.length, tasks: changes.tasks.length, next: changes.next });
}

async function itemsOf({ siteApi, config, now = Date.now }: PollOptions, changes: SiteChanges, since: number): Promise<Item[]> {
  const items: Item[] = [];
  const { eventsChannelId, tasksChannelId } = config;

  // A milestone, a step of a program's schedule, is announced with its schedule, never alone (#199).
  const events = changes.events.filter((event) => event.kind === "event");
  if (eventsChannelId && events.length > 0) {
    const names = new Map((await siteApi.programs()).programs.map((program) => [program.id, program.name]));
    for (const event of events) {
      if (event.updatedAt === null) continue;
      // An event comes here only when a release of the site adds it or changes it; one already over isn't news.
      const isNew = event.endsAt > now();
      const card = eventCard(event, names.get(event.program));
      items.push({ kind: "event", itemId: event.id, updatedAt: event.updatedAt, isNew, channelId: eventsChannelId, card, pingRoleId: config.eventsPingRoleId, staleAt: event.endsAt });
    }
  }

  if (changes.tasks.length > 0) {
    // A cohort's own channel, once the site creates it (gdgoc-web#244), wins over the tasks channel.
    const cohortChannels = new Map<string, string>();
    if (changes.tasks.some((task) => task.cohort !== null)) {
      for (const cohort of (await siteApi.cohorts()).cohorts) if (cohort.discordChannelId) cohortChannels.set(cohort.id, cohort.discordChannelId);
    }
    for (const task of changes.tasks) {
      const channelId = (task.cohort && cohortChannels.get(task.cohort.id)) ?? tasksChannelId;
      if (!channelId) continue;
      // Published after the last poll: new. Otherwise it changed, and only an earlier post is edited.
      const isNew = task.publishedAt !== null && task.publishedAt > since;
      items.push({ kind: "task", itemId: task.id, updatedAt: task.updatedAt, isNew, channelId, card: taskCard(task), pingRoleId: config.tasksPingRoleId, staleAt: null });
    }
  }
  return items;
}

/**
 * Posts what was held for the channels no longer paused, the first held first. An event
 * over by then is dropped, as it would be at its first poll. A failed post stays held.
 */
async function releaseHeld(options: PollOptions): Promise<void> {
  const { store, log, now = Date.now } = options;
  for (const held of store.heldPosts()) {
    if (store.isPaused(held.channelId)) continue;
    const { kind, itemId, channelId } = held;
    if (held.staleAt !== null && held.staleAt <= now()) {
      store.deleteHeldPost(kind, itemId);
      log.info("held announcement dropped: the event is over", { kind, itemId, channelId });
      continue;
    }
    const card = JSON.parse(held.cardJson) as APIEmbed;
    if (await post(options, { kind, itemId, channelId, updatedAt: held.updatedAt, card, pingRoleId: held.pingRoleId ?? undefined })) {
      store.deleteHeldPost(kind, itemId);
    }
  }
}

/** Posts or edits one item and remembers it, or holds a new post while its channel is paused. False when it should be tried again. */
async function announce(options: PollOptions, item: Item): Promise<boolean> {
  const { client, store, log, now = Date.now } = options;
  const { kind, itemId } = item;
  const known = store.announcement(kind, itemId);
  const sha256 = cardSha256(item.card);

  if (known) {
    // The same version again, from the overlap between polls or after a failed one.
    if (item.updatedAt <= known.updatedAt) return true;
    if (sha256 !== known.cardSha256) {
      const at = { kind, itemId, channelId: known.channelId, messageId: known.messageId };
      try {
        const channel = await sendableChannel(client, known.channelId);
        await channel.messages.edit(known.messageId, { embeds: [item.card], allowedMentions: NO_PINGS });
        log.info("announcement edited", at);
      } catch (error) {
        // Deleted in Discord, with its channel or alone: leave it gone rather than post it again.
        const code = (error as { code?: unknown }).code;
        if (code !== RESTJSONErrorCodes.UnknownMessage && code !== RESTJSONErrorCodes.UnknownChannel) {
          log.error("could not edit an announcement", { ...at, error });
          return false;
        }
        log.warn("announcement deleted in discord, so not edited", at);
      }
    }
    store.saveAnnouncement({ ...known, updatedAt: item.updatedAt, cardSha256: sha256 });
    return true;
  }

  // Held, it comes again only when it changed; the latest version is the one to post.
  const held = store.heldPost(kind, itemId);
  if (!item.isNew && !held) return true;
  if (store.isPaused(item.channelId)) {
    const { channelId, updatedAt, pingRoleId = null, staleAt } = item;
    store.holdPost({ kind, itemId, channelId, updatedAt, cardJson: JSON.stringify(item.card), pingRoleId, staleAt, heldAt: held?.heldAt ?? now() });
    if (!held) log.info("announcement held: its channel is paused", { kind, itemId, channelId });
    return true;
  }
  if (!(await post(options, item))) return false;
  if (held) store.deleteHeldPost(kind, itemId);
  return true;
}

/** Posts a new item and remembers it. False when it should be tried again. */
async function post({ client, store, log, now = Date.now }: PollOptions, item: NewPost): Promise<boolean> {
  const { kind, itemId, channelId } = item;
  try {
    const channel = await sendableChannel(client, channelId);
    const message = await channel.send(cardPost(item.card, item.pingRoleId));
    store.saveAnnouncement({ kind, itemId, channelId, messageId: message.id, updatedAt: item.updatedAt, cardSha256: cardSha256(item.card), postedAt: now() });
    log.info("announcement posted", { kind, itemId, channelId, messageUrl: message.url });
    return true;
  } catch (error) {
    log.error("could not post an announcement", { kind, itemId, channelId, error });
    return false;
  }
}
