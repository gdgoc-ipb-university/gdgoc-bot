import type { DatabaseSync } from "node:sqlite";

/**
 * What the store keeps for the website sync (#129): the changes waiting to be pushed, the sync's
 * own state, and the day's counts per channel. The site's ids and versions sit on the facts and
 * teachers themselves. Nothing here holds message text or who said a learned fact.
 */

/** Who made a change, as the site's audit trail records it; a learned fact's teller is never sent. */
export interface ChangeBy {
  kind: "chat" | "gogo" | "staff" | "teacher";
  /** A staff member's or teacher's Discord id; null for `chat` and `gogo`. */
  discordId: string | null;
}

/** A fact as the site has it (gdgoc-web `docs/GOGO.md`), without its id and version. */
export interface SiteFactFields {
  kind: "fact" | "rule";
  text: string;
  topic: string;
  source: "staff" | "trusted" | "member";
  teacherId: string | null;
  triggers: string[];
  pinned: boolean;
  createdAt: number;
  lastUsedAt: number;
}

/** A change to a fact, queued until the site has it. A fact is named by its ref, or by its site id when it came from the page. */
export type FactChange =
  | { op: "create" | "update"; ref: string | null; siteId: string | null; fact: SiteFactFields; by: ChangeBy }
  | { op: "delete"; ref: string | null; siteId: string | null; baseVersion: number; reason: "removed" | "expired" | "full"; by: ChangeBy }
  | { op: "touch"; ref: string | null; siteId: string | null; lastUsedAt: number };

/** A change to the trusted teachers, queued likewise. `name` is sent, never kept past the push. */
export type TeacherChange =
  | { op: "allow"; discordId: string; name: string | null; by: string }
  | { op: "remove"; discordId: string; by: string | null; reason?: "left"; baseVersion: number };

export interface Queued<T> {
  id: number;
  change: T;
}

/** One WIB day's counts in one channel, or `dm` for every DM together. */
export interface ActivityCounts {
  answers: number;
  chimeIns: number;
  reactions: number;
  requests: number;
  limited: number;
  learned: number;
  costMicroUsd: number;
}

export interface ActivityRow extends ActivityCounts {
  day: string;
  channelId: string;
}

/** The store's side of the sync. */
export interface SyncStore {
  /** Turns queuing on: from then on, each change with a `by` waits in the outbox. Off, nothing is queued, as before the sync. */
  startSyncing(): void;
  syncing(): boolean;
  queueFact(change: FactChange): void;
  queueTeacher(change: TeacherChange): void;
  /** The oldest queued changes of a kind, at most `limit`. */
  outbox(kind: "fact", limit: number): Queued<FactChange>[];
  outbox(kind: "teacher", limit: number): Queued<TeacherChange>[];
  dropOutbox(ids: readonly number[]): void;
  outboxSize(): number;
  /** The sync's own state: the stored `storeId`, the pulled `version`, channel settings. */
  syncState(key: string): string | undefined;
  setSyncState(key: string, value: string): void;
  /** Adds to a day's counts in a channel. */
  countActivity(day: string, channelId: string, counts: Partial<ActivityCounts>): void;
  /** Every channel's counts on these days. */
  activity(days: readonly string[]): ActivityRow[];
  /** Deletes the counts of days before `day`. */
  purgeActivity(beforeDay: string): number;
}

/** Migration 8 (#129): the site's ids and versions, refs for facts, and the sync's tables. */
export const SYNC_MIGRATION = `ALTER TABLE community_facts ADD COLUMN ref TEXT;
   UPDATE community_facts SET ref = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', 1 + abs(random()) % 4, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)));
   CREATE UNIQUE INDEX community_facts_ref ON community_facts (ref);
   ALTER TABLE community_facts ADD COLUMN site_id TEXT;
   ALTER TABLE community_facts ADD COLUMN site_version INTEGER;
   CREATE UNIQUE INDEX community_facts_site_id ON community_facts (site_id);
   ALTER TABLE memory_teachers ADD COLUMN site_version INTEGER;
   CREATE TABLE sync_outbox (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('fact', 'teacher')),
     change TEXT NOT NULL
   ) STRICT;
   CREATE TABLE sync_state (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   ) STRICT;
   CREATE TABLE activity_counts (
     day TEXT NOT NULL,
     channel_id TEXT NOT NULL,
     answers INTEGER NOT NULL DEFAULT 0,
     chime_ins INTEGER NOT NULL DEFAULT 0,
     reactions INTEGER NOT NULL DEFAULT 0,
     requests INTEGER NOT NULL DEFAULT 0,
     limited INTEGER NOT NULL DEFAULT 0,
     learned INTEGER NOT NULL DEFAULT 0,
     cost_micro_usd INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (day, channel_id)
   ) STRICT;`;

export function createSyncStore(db: DatabaseSync): SyncStore {
  let on = false;
  const insertChange = db.prepare("INSERT INTO sync_outbox (kind, change) VALUES (?, ?)");
  const selectChanges = db.prepare("SELECT id, change FROM sync_outbox WHERE kind = ? ORDER BY id LIMIT ?");
  const deleteChange = db.prepare("DELETE FROM sync_outbox WHERE id = ?");
  const countChanges = db.prepare("SELECT count(*) AS n FROM sync_outbox");
  const selectState = db.prepare("SELECT value FROM sync_state WHERE key = ?");
  const upsertState = db.prepare("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  const addCounts = db.prepare(
    `INSERT INTO activity_counts (day, channel_id, answers, chime_ins, reactions, requests, limited, learned, cost_micro_usd)
     VALUES ($day, $channelId, $answers, $chimeIns, $reactions, $requests, $limited, $learned, $costMicroUsd)
     ON CONFLICT (day, channel_id) DO UPDATE SET answers = answers + excluded.answers, chime_ins = chime_ins + excluded.chime_ins,
       reactions = reactions + excluded.reactions, requests = requests + excluded.requests, limited = limited + excluded.limited,
       learned = learned + excluded.learned, cost_micro_usd = cost_micro_usd + excluded.cost_micro_usd`,
  );
  const selectDay = db.prepare(
    `SELECT day, channel_id AS channelId, answers, chime_ins AS chimeIns, reactions, requests, limited, learned, cost_micro_usd AS costMicroUsd
     FROM activity_counts WHERE day = ? ORDER BY channel_id`,
  );
  const deleteDays = db.prepare("DELETE FROM activity_counts WHERE day < ?");
  const queue = (kind: "fact" | "teacher", change: unknown) => {
    if (on) insertChange.run(kind, JSON.stringify(change));
  };
  const read = (kind: "fact" | "teacher", limit: number) =>
    (selectChanges.all(kind, limit) as { id: number; change: string }[]).map(({ id, change }) => ({ id, change: JSON.parse(change) as unknown }));

  return {
    startSyncing: () => void (on = true),
    syncing: () => on,
    queueFact: (change) => queue("fact", change),
    queueTeacher: (change) => queue("teacher", change),
    outbox: ((kind: "fact" | "teacher", limit: number) => read(kind, limit)) as SyncStore["outbox"],
    dropOutbox: (ids) => {
      for (const id of ids) deleteChange.run(id);
    },
    outboxSize: () => (countChanges.get() as { n: number }).n,
    syncState: (key) => (selectState.get(key) as { value: string } | undefined)?.value,
    setSyncState: (key, value) => void upsertState.run(key, value),
    countActivity: (day, channelId, counts) =>
      void addCounts.run({
        day,
        channelId,
        answers: counts.answers ?? 0,
        chimeIns: counts.chimeIns ?? 0,
        reactions: counts.reactions ?? 0,
        requests: counts.requests ?? 0,
        limited: counts.limited ?? 0,
        learned: counts.learned ?? 0,
        costMicroUsd: Math.round(counts.costMicroUsd ?? 0),
      }),
    activity: (days) => days.flatMap((day) => selectDay.all(day) as unknown as ActivityRow[]),
    purgeActivity: (beforeDay) => Number(deleteDays.run(beforeDay).changes),
  };
}
