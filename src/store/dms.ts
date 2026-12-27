import type { DatabaseSync } from "node:sqlite";

/**
 * What the store keeps for the DM inbox on the website (gdgoc-web#929, ADR 0037): the DM events waiting to be sent there,
 * which hold message text only until the site has it, who was told that moderators can read their DMs, and which of the
 * bot's own messages went out, so none is sent twice.
 */

/** An attachment as the site gets it: never the file or its address. */
export interface DmAttachment {
  name: string;
  type: string | null;
}

/** What happened in a DM, as the site takes it (gdgoc-web `docs/GOGO.md`). `replyTo` is the id of the message it replies to, never its text. */
export type DmEvent =
  | { op: "message"; id: string; author: "person" | "gogo"; user: { id: string; name: string; username: string }; text: string; attachments: DmAttachment[]; replyTo?: string }
  | { op: "edit"; id: string; text: string; attachments: DmAttachment[]; editedAt: number }
  | { op: "delete"; id: string }
  | DmReactionEvent;

/** An emoji: `name` is the character, or a custom emoji's name, which Discord leaves out once it's deleted. */
export interface DmEmoji {
  id: string | null;
  name: string;
  animated: boolean;
}

/**
 * A reaction on the message `id` in the DM with `userId` (gdgoc-web#945). `at` is when the bot saw it, later with every
 * event, so the site can tell one that comes again from a new one. A null `emoji` clears them all.
 */
export type DmReactionEvent = { op: "reaction"; id: string; userId: string; at: number } & (
  | { change: "add" | "remove"; by: "person" | "gogo"; emoji: DmEmoji }
  | { change: "clear"; emoji: DmEmoji | null }
);

export type DmFailure = "closed" | "gone" | "refused";

/** One message of the bot's own that must go out once. `sending` means Discord may or may not have it. */
export type DmSend = { startedAt: number } & ({ state: "sending" } | { state: "sent"; messageId: string } | { state: "failed"; reason: DmFailure });

/** What became of a staff reply, for the site. */
export type DmResult = { id: string } & ({ state: "sent"; messageId: string } | { state: "failed"; reason: DmFailure });

export interface DmStore {
  /** The message that told someone their DMs can be read; nothing up to it is ever sent to the site. */
  notice(userId: string): string | undefined;
  /** The same by DM channel, with whose it is, for an edit, a delete or a reaction that doesn't say. */
  personIn(channelId: string): { userId: string; notice: string } | undefined;
  setNotice(userId: string, channelId: string, messageId: string): void;
  queue(event: DmEvent, now: number): void;
  /** The oldest events, at most `limit` and `bytes` of JSON, but always one. */
  outbox(limit: number, bytes: number): { id: number; event: DmEvent }[];
  dropOutbox(ids: readonly number[]): void;
  outboxSize(): number;
  sendOf(key: string): DmSend | undefined;
  /** Written before Discord is asked, so a crash after it leaves a trace. */
  startSend(key: string, now: number): void;
  finishSend(key: string, outcome: { messageId: string } | { reason: DmFailure }, now: number): void;
  /** Forgets a send, to try it again as if new. */
  dropSend(key: string): void;
  /** Whether a send already owns this message. */
  claimed(messageId: string): boolean;
  /** Outcomes of staff replies the site hasn't confirmed. */
  unreported(limit: number): DmResult[];
  reported(ids: readonly string[]): void;
  /** Deletes events and staff replies' records older than `before`; how many events went. */
  purge(before: number): number;
}

/** A staff reply's key is the site's id for it; a notice's is this and the person's Discord id. */
export const NOTICE_KEY = "notice:";

/** Migration 9 (gdgoc-web#929). */
export const DM_MIGRATION = `CREATE TABLE dm_people (
     user_id TEXT PRIMARY KEY,
     channel_id TEXT NOT NULL,
     notice_id TEXT NOT NULL
   ) STRICT;
   CREATE INDEX dm_people_channel ON dm_people (channel_id);
   CREATE TABLE dm_outbox (
     id INTEGER PRIMARY KEY,
     event TEXT NOT NULL,
     queued_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE dm_sends (
     key TEXT PRIMARY KEY,
     state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'failed')),
     started_at INTEGER NOT NULL,
     message_id TEXT,
     reason TEXT,
     reported INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1))
   ) STRICT;
   CREATE INDEX dm_sends_message ON dm_sends (message_id);`;

export function createDmStore(db: DatabaseSync): DmStore {
  const selectNotice = db.prepare("SELECT notice_id AS id FROM dm_people WHERE user_id = ?");
  const selectChannel = db.prepare("SELECT user_id AS userId, notice_id AS notice FROM dm_people WHERE channel_id = ?");
  const insertPerson = db.prepare("INSERT INTO dm_people (user_id, channel_id, notice_id) VALUES (?, ?, ?) ON CONFLICT (user_id) DO NOTHING");
  const insertEvent = db.prepare("INSERT INTO dm_outbox (event, queued_at) VALUES (?, ?)");
  const selectEvents = db.prepare("SELECT id, event FROM dm_outbox ORDER BY id LIMIT ?");
  const deleteEvent = db.prepare("DELETE FROM dm_outbox WHERE id = ?");
  const countEvents = db.prepare("SELECT count(*) AS n FROM dm_outbox");
  const purgeEvents = db.prepare("DELETE FROM dm_outbox WHERE queued_at < ?");
  const selectSend = db.prepare("SELECT state, started_at AS startedAt, message_id AS messageId, reason FROM dm_sends WHERE key = ?");
  const insertSend = db.prepare("INSERT INTO dm_sends (key, state, started_at) VALUES (?, 'sending', ?)");
  const upsertSend = db.prepare(
    `INSERT INTO dm_sends (key, state, started_at, message_id, reason) VALUES ($key, $state, $now, $messageId, $reason)
     ON CONFLICT (key) DO UPDATE SET state = excluded.state, message_id = excluded.message_id, reason = excluded.reason`,
  );
  const deleteSend = db.prepare("DELETE FROM dm_sends WHERE key = ?");
  const selectClaim = db.prepare("SELECT 1 FROM dm_sends WHERE message_id = ?");
  const selectUnreported = db.prepare(
    `SELECT key AS id, state, message_id AS messageId, reason FROM dm_sends
     WHERE reported = 0 AND state <> 'sending' AND key NOT GLOB '${NOTICE_KEY}*' ORDER BY started_at LIMIT ?`,
  );
  const markReported = db.prepare("UPDATE dm_sends SET reported = 1 WHERE key = ?");
  const purgeSends = db.prepare(`DELETE FROM dm_sends WHERE started_at < ? AND key NOT GLOB '${NOTICE_KEY}*'`);
  // finishSend is the only writer of an outcome, so a sent row has its message and a failed one its reason.

  return {
    notice: (userId) => (selectNotice.get(userId) as { id: string } | undefined)?.id,
    personIn: (channelId) => selectChannel.get(channelId) as { userId: string; notice: string } | undefined,
    setNotice: (userId, channelId, messageId) => void insertPerson.run(userId, channelId, messageId),
    queue: (event, now) => void insertEvent.run(JSON.stringify(event), now),
    outbox: (limit, bytes) => {
      const rows = selectEvents.all(limit) as { id: number; event: string }[];
      let size = 0;
      const end = rows.findIndex(({ event }, index) => (size += Buffer.byteLength(event)) > bytes && index > 0);
      return rows.slice(0, end === -1 ? rows.length : end).map(({ id, event }) => ({ id, event: JSON.parse(event) as DmEvent }));
    },
    dropOutbox: (ids) => {
      for (const id of ids) deleteEvent.run(id);
    },
    outboxSize: () => (countEvents.get() as { n: number }).n,
    sendOf: (key) => selectSend.get(key) as unknown as DmSend | undefined,
    startSend: (key, now) => void insertSend.run(key, now),
    finishSend: (key, outcome, now) => {
      const sent = "messageId" in outcome;
      upsertSend.run({ key, now, state: sent ? "sent" : "failed", messageId: sent ? outcome.messageId : null, reason: sent ? null : outcome.reason });
    },
    dropSend: (key) => void deleteSend.run(key),
    claimed: (messageId) => selectClaim.get(messageId) !== undefined,
    unreported: (limit) =>
      (selectUnreported.all(limit) as unknown as DmResult[]).map((row) =>
        row.state === "sent" ? { id: row.id, state: row.state, messageId: row.messageId } : { id: row.id, state: row.state, reason: row.reason },
      ),
    reported: (ids) => {
      for (const id of ids) markReported.run(id);
    },
    purge: (before) => {
      purgeSends.run(before);
      return Number(purgeEvents.run(before).changes);
    },
  };
}
