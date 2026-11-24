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

/**
 * A change to a fact, queued until the site has it. A fact is named by its ref, or by its site id when it came from the page.
 * `baseVersion` is the site's version the change was made on, taken when it's queued, so a newer edit on the page wins;
 * null when the site had no copy yet, and the bot's own create is the base.
 */
export type FactChange =
  | { op: "create"; ref: string | null; siteId: string | null; fact: SiteFactFields; by: ChangeBy }
  | { op: "update"; ref: string | null; siteId: string | null; baseVersion: number | null; fact: SiteFactFields; by: ChangeBy }
  | { op: "delete"; ref: string | null; siteId: string | null; baseVersion: number | null; reason: "removed" | "expired" | "full"; by: ChangeBy }
  | { op: "touch"; ref: string | null; siteId: string | null; lastUsedAt: number };

/**
 * A change to the trusted teachers, queued likewise, with the site's version of that person when it was queued (0 when
 * the site never had them). `name` is sent, never kept past the push.
 */
export type TeacherChange =
  | { op: "allow"; discordId: string; name: string | null; by: string; baseVersion: number }
  | { op: "remove"; discordId: string; by: string | null; reason?: "left"; baseVersion: number };

export interface Queued<T> {
  id: number;
  change: T;
}

export type OutboxRun = { kind: "fact"; queued: Queued<FactChange>[] } | { kind: "teacher"; queued: Queued<TeacherChange>[] };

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
  /** A touch adds to the fact's touch still waiting, if there is one, so each fact has one at most. */
  queueFact(change: FactChange): void;
  /** Takes the place of the changes to the same person still waiting, keeping the version the first was made on. */
  queueTeacher(change: TeacherChange): void;
  /**
   * The oldest queued changes of a kind, at most `limit`. They're in flight until dropped: a change queued meanwhile
   * is added after them, never merged into them.
   */
  outbox(kind: "fact", limit: number): Queued<FactChange>[];
  outbox(kind: "teacher", limit: number): Queued<TeacherChange>[];
  /** The oldest run of changes of one kind, at most its limit, so facts and teachers go in the order they were made. */
  outboxRun(limits: { fact: number; teacher: number }): OutboxRun | undefined;
  dropOutbox(ids: readonly number[]): void;
  /** The changes in flight weren't sent: later ones may merge into them again. */
  release(): void;
  /** Puts back a change to push again, such as on another base version. */
  replaceOutbox(id: number, change: FactChange | TeacherChange): void;
  /**
   * Moves the waiting updates, deletes and teacher changes of a fact (by ref) or teacher made on `from`, or on the
   * bot's own create, onto `to`: the version the bot's own push made. Those in flight stay as they are.
   */
  rebase(kind: "fact" | "teacher", subject: string, from: number | null, to: number): void;
  /** Whether a change to a fact (by ref) or teacher waits, not counting those in flight. */
  waits(kind: "fact" | "teacher", subject: string): boolean;
  /** Whether a create for this ref waits, in flight or not. */
  creates(ref: string): boolean;
  /** Forgets every waiting change and every teacher version, for another store on the site. */
  clear(): void;
  outboxSize(): number;
  /** How many of the oldest changes were dropped to keep the outbox under `OUTBOX_LIMIT` since last asked. */
  overflowed(): number;
  /** The site's last version of a person as a teacher, allowed or removed; 0 when it never had them. */
  teacherVersion(discordId: string): number;
  setTeacherVersion(discordId: string, version: number): void;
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

/** The most changes kept waiting: past it the oldest go, so a long outage can't fill the disk. */
export const OUTBOX_LIMIT = 10_000;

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
     subject TEXT,
     change TEXT NOT NULL
   ) STRICT;
   CREATE INDEX sync_outbox_subject ON sync_outbox (kind, subject);
   CREATE TABLE sync_teachers (
     discord_id TEXT PRIMARY KEY,
     version INTEGER NOT NULL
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
  /** The last change handed out by `outbox` and not dropped yet; later ones may still be merged. */
  let inFlight = 0;
  let overflowed = 0;
  // The subject is a fact's ref or a teacher's Discord id, to find what still waits for each.
  const insertChange = db.prepare("INSERT INTO sync_outbox (kind, subject, change) VALUES (?, ?, ?)");
  const selectChanges = db.prepare("SELECT id, change FROM sync_outbox WHERE kind = ? ORDER BY id LIMIT ?");
  const deleteChange = db.prepare("DELETE FROM sync_outbox WHERE id = ?");
  const countChanges = db.prepare("SELECT count(*) AS n FROM sync_outbox");
  const dropOldest = db.prepare("DELETE FROM sync_outbox WHERE id IN (SELECT id FROM sync_outbox ORDER BY id LIMIT ?)");
  const mergeTouch = db.prepare(
    `UPDATE sync_outbox SET change = json_set(change, '$.lastUsedAt', max(json_extract(change, '$.lastUsedAt'), $lastUsedAt))
     WHERE id = (SELECT id FROM sync_outbox WHERE kind = 'fact' AND subject = $ref AND id > $after AND json_extract(change, '$.op') = 'touch' LIMIT 1)`,
  );
  const selectPerson = db.prepare("SELECT id, change FROM sync_outbox WHERE kind = 'teacher' AND subject = ? AND id > ? ORDER BY id");
  const selectOldest = db.prepare("SELECT id, kind, change FROM sync_outbox ORDER BY id LIMIT ?");
  const updateChange = db.prepare("UPDATE sync_outbox SET change = ? WHERE id = ?");
  const rebase = db.prepare(
    `UPDATE sync_outbox SET change = json_set(change, '$.baseVersion', $to)
     WHERE kind = $kind AND subject = $subject AND id > $after AND json_extract(change, '$.op') IN ('update', 'delete', 'allow', 'remove')
       AND (json_extract(change, '$.baseVersion') IS NULL OR json_extract(change, '$.baseVersion') = $from)`,
  );
  const selectWaiting = db.prepare("SELECT 1 FROM sync_outbox WHERE kind = ? AND subject = ? AND id > ? LIMIT 1");
  const selectCreate = db.prepare("SELECT 1 FROM sync_outbox WHERE kind = 'fact' AND subject = ? AND json_extract(change, '$.op') = 'create' LIMIT 1");
  const clearOutbox = db.prepare("DELETE FROM sync_outbox");
  const clearTeachers = db.prepare("DELETE FROM sync_teachers");
  const selectTeacherVersion = db.prepare("SELECT version FROM sync_teachers WHERE discord_id = ?");
  const upsertTeacherVersion = db.prepare(
    "INSERT INTO sync_teachers (discord_id, version) VALUES (?, ?) ON CONFLICT (discord_id) DO UPDATE SET version = max(version, excluded.version)",
  );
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
  const queue = (kind: "fact" | "teacher", subject: string | null, change: unknown) => {
    insertChange.run(kind, subject, JSON.stringify(change));
    const over = (countChanges.get() as { n: number }).n - OUTBOX_LIMIT;
    if (over > 0) overflowed += Number(dropOldest.run(over).changes);
  };
  const read = (kind: "fact" | "teacher", limit: number) => {
    const rows = (selectChanges.all(kind, limit) as { id: number; change: string }[]).map(({ id, change }) => ({ id, change: JSON.parse(change) as unknown }));
    inFlight = Math.max(inFlight, ...rows.map((row) => row.id));
    return rows;
  };

  return {
    startSyncing: () => void (on = true),
    syncing: () => on,
    queueFact: (change) => {
      if (!on) return;
      if (change.op === "touch" && change.ref && mergeTouch.run({ after: inFlight, ref: change.ref, lastUsedAt: change.lastUsedAt }).changes > 0) return;
      queue("fact", change.ref, change);
    },
    queueTeacher: (change) => {
      if (!on) return;
      const waiting = selectPerson.all(change.discordId, inFlight) as { id: number; change: string }[];
      for (const { id } of waiting) deleteChange.run(id);
      const first = waiting[0] && (JSON.parse(waiting[0].change) as TeacherChange);
      queue("teacher", change.discordId, first ? { ...change, baseVersion: first.baseVersion } : change);
    },
    outbox: ((kind: "fact" | "teacher", limit: number) => read(kind, limit)) as SyncStore["outbox"],
    outboxRun: (limits) => {
      const rows = selectOldest.all(Math.max(limits.fact, limits.teacher)) as { id: number; kind: "fact" | "teacher"; change: string }[];
      const kind = rows[0]?.kind;
      if (!kind) return undefined;
      const end = rows.findIndex((row) => row.kind !== kind);
      const run = rows.slice(0, end === -1 ? rows.length : end).slice(0, limits[kind]);
      inFlight = Math.max(inFlight, ...run.map((row) => row.id));
      return { kind, queued: run.map(({ id, change }) => ({ id, change: JSON.parse(change) as never })) };
    },
    dropOutbox: (ids) => {
      for (const id of ids) deleteChange.run(id);
      inFlight = 0;
    },
    release: () => void (inFlight = 0),
    replaceOutbox: (id, change) => void updateChange.run(JSON.stringify(change), id),
    rebase: (kind, subject, from, to) => void rebase.run({ kind, subject, after: inFlight, from, to }),
    waits: (kind, subject) => selectWaiting.get(kind, subject, inFlight) !== undefined,
    creates: (ref) => selectCreate.get(ref) !== undefined,
    clear: () => {
      clearOutbox.run();
      clearTeachers.run();
      inFlight = 0;
    },
    outboxSize: () => (countChanges.get() as { n: number }).n,
    overflowed: () => {
      const dropped = overflowed;
      overflowed = 0;
      return dropped;
    },
    teacherVersion: (discordId) => (selectTeacherVersion.get(discordId) as { version: number } | undefined)?.version ?? 0,
    setTeacherVersion: (discordId, version) => void upsertTeacherVersion.run(discordId, version),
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
