import { createHash } from "node:crypto";
import { DiscordAPIError, MessageFlags, MessageReferenceType, RESTJSONErrorCodes, type Collection, type Message, type MessageCreateOptions } from "discord.js";
import { NO_PINGS } from "../channels.ts";
import type { Logger } from "../log.ts";
import { createBackoff } from "../site/backoff.ts";
import type { GogoSync } from "../site/gogo.ts";
import { NOTICE_KEY, type DmAttachment, type DmEmoji, type DmFailure } from "../store/dms.ts";
import type { Store } from "../store/store.ts";

/**
 * The bot's side of the DM inbox (gdgoc-web#929, ADR 0037). Moderators read the DMs people have with Gogo on the
 * website and answer as Gogo. The first time someone writes, Gogo tells them so, and only what comes after that notice
 * is sent. Message text is in the store until the site has it, and never in the log.
 */

/** Between checks for staff replies while all is well. */
export const DM_INTERVAL_MS = 10_000;
/** A new message is sent this soon, with what else came meanwhile. */
export const DM_BATCH_MS = 3_000;
/** Events in one request; the site takes 50, and 256 KiB. */
const EVENT_LIMIT = 50;
const EVENT_BYTES = 180_000;
const RESULT_LIMIT = 50;
/** Requests one round makes at most, so a backlog doesn't hold the loop. */
const ROUND_REQUESTS = 20;
/** How long events the site never took, and the record of sent replies, are kept: as long as the site keeps DMs. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** How far the bot's clock may be off Discord's when it looks for a message it may have sent. */
const CLOCK_MARGIN_MS = 60_000;
/** How long no new DM is opened after Discord said the bot opens them too fast. */
export const OPEN_PAUSE_MS = 60_000;
/** What the site takes of a message, a name, and an attachment's name. */
const TEXT_LIMIT = 4_000;
const NAME_LIMIT = 100;
const FILE_NAME_LIMIT = 200;
/** In `sync_state`: the conversations staff hold, to outlast a restart. */
const TAKEOVERS = "dmTakeovers";

export const noticeText = (siteUrl: string) =>
  `Sebelum lanjut, info singkat: mulai pesanmu berikutnya, moderator GDGoC IPB bisa membaca dan membalas chat ini. Selengkapnya: ${siteUrl}/privasi#dm-gogo`;

/** The same for someone staff write to first (gdgoc-web#947). Aldio's wording. */
export const staffNoticeText = (siteUrl: string) =>
  `Halo! Pengurus GDGoC IPB mau menghubungi kamu lewat Gogo. Moderator bisa membaca dan membalas chat ini. Selengkapnya: ${siteUrl}/privasi#dm-gogo`;

/** What the inbox needs of a DM channel. */
export interface DmChannel {
  id: string;
  send(message: MessageCreateOptions): Promise<{ id: string }>;
  messages: { fetch(options: { after: string; limit: number }): Promise<Pick<Collection<string, Message>, "values">> };
}

export interface InboxOptions {
  store: Store;
  site: Pick<GogoSync, "dms">;
  log: Logger;
  siteUrl: string;
  /** Opens the DM with someone, as `client.users.createDM`. */
  open: (userId: string) => Promise<DmChannel>;
  now?: () => number;
}

export interface Inbox {
  start(): void;
  /**
   * Starts no more rounds, and no more staff replies in the one in flight; resolves once that has settled. A reply
   * Discord is being asked to post is waited for, and reported after the restart.
   */
  stop(): Promise<void>;
  /** One round now; false when the site couldn't be reached. Never throws. */
  round(): Promise<boolean>;
  /** Whether staff hold the conversation with this person, so Gogo's own answers stay off. */
  takenOver(userId: string): boolean;
  /** A DM someone wrote: sends the notice if they never had it, and queues what they wrote after it. Never throws. */
  received(message: Message): Promise<void>;
  /** What Gogo itself answered to a DM, as a reply to `replyTo` if given. An answer to something from before the notice stays out with it. Never throws. */
  answered(message: Message, id: string | undefined, text: string, replyTo?: string, attachments?: DmAttachment[]): void;
  /** An edited message; one from before the notice, or outside a known DM, is ignored. */
  edited(message: Message): void;
  deleted(channelId: string, id: string): void;
  /** A reaction added, removed or cleared, by either side. In a server, before the notice or outside a known DM, it is ignored. */
  reacted(change: "add" | "remove" | "clear", reaction: GatewayReaction): void;
}

/** A reaction event as Discord's gateway sends it. Clearing names nobody, and no emoji when it takes them all. */
export interface GatewayReaction {
  guild_id?: string;
  channel_id: string;
  message_id: string;
  user_id?: string;
  emoji?: { id: string | null; name: string | null; animated?: boolean };
}

/** An outcome that won't change, or undefined for one worth another try. */
export function refusal(error: unknown): DmFailure | undefined {
  if (!(error instanceof DiscordAPIError)) return undefined;
  switch (error.code) {
    case RESTJSONErrorCodes.CannotSendMessagesToThisUser:
    case RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds:
      return "closed";
    case RESTJSONErrorCodes.UnknownUser:
      return "gone";
    case RESTJSONErrorCodes.OpeningDirectMessagesTooFast:
      return undefined;
  }
  // A 401 is the bot's token, not this message.
  return error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429 ? "refused" : undefined;
}

/** The notice's id, or why it can't be sent; neither while it may still work. */
interface Told {
  notice?: string;
  reason?: DmFailure;
}

/** Discord's ids grow with time. */
const later = (id: string, than: string) => BigInt(id) > BigInt(than);
const snowflakeAt = (ms: number) => String(BigInt(Math.max(0, ms - 1_420_070_400_000)) << 22n);
/** Discord takes at most 25 characters. */
const nonceOf = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 25);

function attachmentsOf(message: Message): DmAttachment[] {
  return [
    ...[...message.attachments.values()].map(({ name, contentType }) => ({ name: name.slice(0, FILE_NAME_LIMIT), type: contentType?.slice(0, NAME_LIMIT) ?? null })),
    ...[...message.stickers.values()].map(({ name }) => ({ name: name.slice(0, FILE_NAME_LIMIT), type: "sticker" })),
  ].slice(0, 20);
}

/** The message someone replied to. A forward references one too; without a type, Discord means a reply. */
function repliedTo({ reference }: Message): string | undefined {
  return (reference?.type ?? MessageReferenceType.Default) === MessageReferenceType.Default ? reference?.messageId : undefined;
}

export function createInbox({ store, site, log, siteUrl, open, now = Date.now }: InboxOptions): Inbox {
  const { dms, sync } = store;
  const backoff = createBackoff({ name: "dm inbox", interval: DM_INTERVAL_MS, log });
  let takeovers = new Map(JSON.parse(sync.syncState(TAKEOVERS) ?? "[]") as [string, number][]);
  /** The notice being sent to each person, so two messages at once get one. */
  const noticing = new Map<string, Promise<Told>>();
  /** No new DM is opened before then. */
  let openAfter = 0;
  let reactedAt = 0;
  let timer: NodeJS.Timeout | undefined;
  let due = Infinity;
  let running: Promise<boolean> | undefined;
  let stopped = false;

  /**
   * Sends one message once. "sending" is in the store before Discord is asked. When it's still there afterwards, the bot
   * crashed or lost the answer, so it looks for the message in the DM before it sends again. The nonce covers the few
   * minutes in which Discord checks it, when a message may not be in the history yet. `or` is another text it may have
   * gone out with. Throws what is worth another try.
   */
  async function sendOnce(channel: DmChannel, key: string, content: string, or?: string): Promise<{ messageId: string } | { reason: DmFailure }> {
    const nonce = nonceOf(key);
    const known = dms.sendOf(key);
    if (known?.state === "sent") return { messageId: known.messageId };
    if (known?.state === "failed") return { reason: known.reason };
    const finish = <T extends { messageId: string } | { reason: DmFailure }>(outcome: T): T => {
      dms.finishSend(key, outcome, now());
      return outcome;
    };
    if (known) {
      const since = await channel.messages.fetch({ after: snowflakeAt(known.startedAt - CLOCK_MARGIN_MS), limit: 100 });
      const found = [...since.values()].find((each) => each.author.bot && (each.nonce === nonce || each.content === content || each.content === or) && !dms.claimed(each.id));
      if (found) return finish({ messageId: found.id });
    } else dms.startSend(key, now());
    try {
      const { id } = await channel.send({ content, nonce, enforceNonce: true, allowedMentions: NO_PINGS, flags: MessageFlags.SuppressEmbeds });
      return finish({ messageId: id });
    } catch (error) {
      const reason = refusal(error);
      if (!reason) throw error;
      return finish({ reason });
    }
  }

  /** Tells someone, once, that moderators can read this DM, in the words for who writes first. */
  async function notify(userId: string, channel: DmChannel, by: "person" | "staff"): Promise<Told> {
    const key = NOTICE_KEY + userId, texts = [noticeText(siteUrl), staffNoticeText(siteUrl)] as const;
    try {
      const outcome = await sendOnce(channel, key, texts[by === "staff" ? 1 : 0], texts[by === "staff" ? 0 : 1]);
      if ("reason" in outcome) {
        // Nothing is stored without it; their next message, or staff's, tries again.
        dms.dropSend(key);
        log.warn("dm inbox could not send its notice", { reason: outcome.reason });
        return outcome;
      }
      dms.setNotice(userId, channel.id, outcome.messageId);
      log.info("dm inbox sent its notice");
      return { notice: outcome.messageId };
    } catch (error) {
      slowDown(error);
      log.warn("dm inbox could not send its notice", { error });
      return {};
    }
  }

  /** The notice someone had, sent now if they never did. Whoever writes first, it goes out once. */
  function noticeFor(userId: string, channel: DmChannel, by: "person" | "staff"): Promise<Told> {
    const notice = dms.notice(userId);
    if (notice) return Promise.resolve({ notice });
    const sending = noticing.get(userId) ?? notify(userId, channel, by).finally(() => noticing.delete(userId));
    noticing.set(userId, sending);
    return sending;
  }

  function slowDown(error: unknown): void {
    if (error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.OpeningDirectMessagesTooFast) openAfter = now() + OPEN_PAUSE_MS;
  }

  function queue(event: Parameters<typeof dms.queue>[0]): void {
    dms.queue(event, now());
    wake(DM_BATCH_MS);
  }
  const userOf = ({ author }: Message) => ({ id: author.id, name: (author.globalName ?? author.username).slice(0, NAME_LIMIT), username: author.username.slice(0, NAME_LIMIT) });

  /** Pushes what waits, takes staff's replies and takeovers, and sends the replies. One request when there is nothing to do. */
  async function pass(): Promise<void> {
    dms.purge(now() - KEPT_MS);
    for (let request = 0; request < ROUND_REQUESTS && !stopped; request++) {
      const events = dms.outbox(EVENT_LIMIT, EVENT_BYTES);
      const results = dms.unreported(RESULT_LIMIT);
      const answer = await site.dms({ events: events.map(({ event }) => event), results });
      dms.dropOutbox(events.map(({ id }) => id));
      dms.reported(results.map(({ id }) => id));
      const held = answer.takeovers.map(({ userId, until }): [string, number] => [userId, until]);
      if (JSON.stringify(held) !== JSON.stringify([...takeovers])) {
        takeovers = new Map(held);
        sync.setSyncState(TAKEOVERS, JSON.stringify(held));
      }
      // One that has to wait holds back the person's next, so they arrive in the order staff wrote them.
      const waits = new Set<string>();
      for (const { id, userId, text } of answer.replies) {
        if (stopped) return;
        if (!waits.has(userId) && !(await deliver(id, userId, text))) waits.add(userId);
      }
      // Staff see an outcome, and the site the rest of a backlog, without waiting for the next round.
      if (dms.outboxSize() === 0 && dms.unreported(1).length === 0) return;
    }
  }

  /**
   * Sends a staff reply; false when it has to wait, and is handed out again next round. Someone staff write to first gets
   * the notice before it, and without the notice the reply doesn't go out either.
   */
  async function deliver(id: string, userId: string, text: string): Promise<boolean> {
    if (!dms.notice(userId) && now() < openAfter) return false;
    try {
      const channel = await open(userId);
      if (stopped) return false;
      const { notice, reason } = await noticeFor(userId, channel, "staff");
      if (reason) {
        dms.finishSend(id, { reason }, now());
        log.info("dm inbox sent a staff reply", { failed: reason });
        return true;
      }
      if (!notice || stopped) return false;
      const outcome = await sendOnce(channel, id, text);
      log.info("dm inbox sent a staff reply", "reason" in outcome ? { failed: outcome.reason } : {});
      return true;
    } catch (error) {
      const reason = refusal(error);
      // The DM itself couldn't be opened, for good.
      if (reason && !dms.sendOf(id)) {
        dms.finishSend(id, { reason }, now());
        log.info("dm inbox sent a staff reply", { failed: reason });
        return true;
      }
      slowDown(error);
      log.warn("dm inbox could not send a staff reply yet", { error });
      return false;
    }
  }

  async function round(): Promise<boolean> {
    if (running) return running;
    running = (async () => {
      try {
        await pass();
        backoff.worked();
        return true;
      } catch (error) {
        backoff.failed(error, { outbox: dms.outboxSize() });
        return false;
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  /** Runs a round within `ms`, or sooner if one is due sooner. While the site fails, the backoff decides. */
  function wake(ms: number): void {
    if (stopped || running || backoff.failing()) return;
    schedule(ms);
  }
  function schedule(ms: number): void {
    const at = now() + ms;
    if (stopped || at >= due) return;
    clearTimeout(timer);
    due = at;
    timer = setTimeout(() => {
      due = Infinity;
      void round().then((worked) => {
        // The store may be closed once the last round has settled.
        if (stopped) return;
        // What came during the round goes soon after it.
        schedule(worked && dms.outboxSize() > 0 ? DM_BATCH_MS : backoff.delay());
      });
    }, ms);
    timer.unref();
  }

  return {
    start: () => schedule(0),
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
    round,

    takenOver: (userId) => (takeovers.get(userId) ?? 0) > now(),

    async received(message) {
      if (message.author.bot || message.system) return;
      try {
        const { notice } = await noticeFor(message.author.id, message.channel as unknown as DmChannel, "person");
        if (!notice || !later(message.id, notice)) return;
        queue({ op: "message", id: message.id, author: "person", user: userOf(message), text: message.content.slice(0, TEXT_LIMIT), attachments: attachmentsOf(message), replyTo: repliedTo(message) });
      } catch (error) {
        log.error("dm inbox could not keep a message", { error });
      }
    },

    answered(message, id, text, replyTo, attachments = []) {
      try {
        const notice = dms.notice(message.author.id);
        if (!id || !notice || !later(message.id, notice)) return;
        queue({ op: "message", id, author: "gogo", user: userOf(message), text: text.slice(0, TEXT_LIMIT), attachments, replyTo });
      } catch (error) {
        log.error("dm inbox could not keep a message", { error });
      }
    },

    edited(message) {
      const notice = dms.personIn(message.channelId)?.notice;
      // Discord also "updates" a message when it adds a link's preview, which is no edit.
      if (!notice || message.editedTimestamp === null || !later(message.id, notice)) return;
      queue({ op: "edit", id: message.id, text: message.content.slice(0, TEXT_LIMIT), attachments: attachmentsOf(message), editedAt: message.editedTimestamp });
    },

    deleted(channelId, id) {
      const notice = dms.personIn(channelId)?.notice;
      if (notice && later(id, notice)) queue({ op: "delete", id });
    },

    reacted(change, { guild_id: guildId, channel_id: channelId, message_id: id, user_id: reactor, emoji: raw }) {
      const dm = guildId === undefined ? dms.personIn(channelId) : undefined;
      if (!dm || !later(id, dm.notice)) return;
      const emoji: DmEmoji | null = raw && (raw.id || raw.name) ? { id: raw.id, name: (raw.name ?? "").slice(0, NAME_LIMIT), animated: raw.animated ?? false } : null;
      const event = { op: "reaction" as const, id, userId: dm.userId };
      // Two in one millisecond still have an order.
      const at = Math.max(now(), reactedAt + 1);
      if (change === "clear") queue({ ...event, at, change, emoji });
      // A DM has only these two in it.
      else if (emoji && reactor) queue({ ...event, at, change, by: reactor === dm.userId ? "person" : "gogo", emoji });
      reactedAt = at;
    },
  };
}
