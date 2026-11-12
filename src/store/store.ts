import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Next to posts.json and the updater's state on the VM: ~/.local/state/gdgoc-bot/store.db. */
export function defaultStoreFile(env = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "gdgoc-bot", "store.db");
}

/**
 * Each runs once, in order, in a transaction, and `PRAGMA user_version` counts those
 * applied. Only ever append: a released migration never changes.
 */
export const MIGRATIONS: readonly string[] = [
  // 1 (#4): what was announced, and how far the bot has read the site's changes.
  `CREATE TABLE announcements (
     kind TEXT NOT NULL CHECK (kind IN ('event', 'task')),
     item_id TEXT NOT NULL,
     channel_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     card_sha256 TEXT NOT NULL,
     posted_at INTEGER NOT NULL,
     PRIMARY KEY (kind, item_id)
   ) STRICT;
   CREATE TABLE cursors (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;`,
  // 2 (#5): deadline reminders, one per task, hours before and deadline, so a moved deadline gets new rows.
  `CREATE TABLE reminders (
     task_id TEXT NOT NULL,
     hours_before INTEGER NOT NULL,
     due_at INTEGER NOT NULL,
     send_at INTEGER NOT NULL,
     state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'skipped', 'cancelled')),
     title TEXT NOT NULL,
     url TEXT NOT NULL,
     cohort_name TEXT,
     channel_id TEXT NOT NULL,
     ping_role_id TEXT,
     message_id TEXT,
     changed_at INTEGER NOT NULL,
     PRIMARY KEY (task_id, hours_before, due_at)
   ) STRICT;
   CREATE INDEX reminders_pending ON reminders (send_at) WHERE state = 'pending';`,
];

export type AnnouncementKind = "event" | "task";

/** A post the bot made for an event or a task on the site. */
export interface Announcement {
  kind: AnnouncementKind;
  /** The item's id on the site. */
  itemId: string;
  channelId: string;
  messageId: string;
  /** The site's `updatedAt` of the version the post shows. */
  updatedAt: number;
  /** The card as last posted or edited, to tell whether an update changes it. */
  cardSha256: string;
  postedAt: number;
}

export type ReminderState = "pending" | "sent" | "skipped" | "cancelled";

/** A reminder of a task's deadline: what it shows and where, as of the last read of the site. */
export interface Reminder {
  taskId: string;
  hoursBefore: number;
  /** The deadline it is for; a moved deadline gets reminders of its own. */
  dueAt: number;
  sendAt: number;
  state: ReminderState;
  title: string;
  url: string;
  cohortName: string | null;
  channelId: string;
  pingRoleId: string | null;
  /** Once sent. */
  messageId: string | null;
  /** When its state last changed. */
  changedAt: number;
}

/** The store couldn't be opened; names the file and the reason, nothing from it. */
export class StoreError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StoreError";
  }
}

/** What the bot keeps between starts, typed per table. Synchronous: the file is local and small. */
export interface Store {
  announcement(kind: AnnouncementKind, itemId: string): Announcement | undefined;
  /** Adds the announcement, or replaces the one with its kind and item id. */
  saveAnnouncement(announcement: Announcement): void;
  cursor(name: string): number | undefined;
  setCursor(name: string, value: number): void;
  reminder(taskId: string, hoursBefore: number, dueAt: number): Reminder | undefined;
  /** Adds the reminder, or replaces the one for its task, hours before and deadline. */
  saveReminder(reminder: Reminder): void;
  /** The pending reminders, the soonest first. */
  pendingReminders(): Reminder[];
  close(): void;
}

/** Opens the file, creating it and its directory if needed, and applies new migrations. */
export function openStore(file = defaultStoreFile(), migrations = MIGRATIONS): Store {
  let db: DatabaseSync;
  try {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
  } catch (error) {
    throw new StoreError(`could not open the store at ${file}`, { cause: error });
  }
  try {
    migrate(db, migrations);
    return statements(db);
  } catch (error) {
    db.close();
    throw error instanceof StoreError ? error : new StoreError(`could not migrate the store at ${file}`, { cause: error });
  }
}

function statements(db: DatabaseSync): Store {
  // STRICT tables and the CHECK above guarantee each column's type, so rows are read as is.
  const selectAnnouncement = db.prepare(
    `SELECT kind, item_id AS itemId, channel_id AS channelId, message_id AS messageId, updated_at AS updatedAt,
            card_sha256 AS cardSha256, posted_at AS postedAt
       FROM announcements WHERE kind = $kind AND item_id = $itemId`,
  );
  const upsertAnnouncement = db.prepare(
    `INSERT INTO announcements (kind, item_id, channel_id, message_id, updated_at, card_sha256, posted_at)
     VALUES ($kind, $itemId, $channelId, $messageId, $updatedAt, $cardSha256, $postedAt)
     ON CONFLICT (kind, item_id) DO UPDATE SET channel_id = excluded.channel_id, message_id = excluded.message_id,
       updated_at = excluded.updated_at, card_sha256 = excluded.card_sha256, posted_at = excluded.posted_at`,
  );
  const selectCursor = db.prepare("SELECT value FROM cursors WHERE name = ?");
  const upsertCursor = db.prepare("INSERT INTO cursors (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value");
  const reminderColumns = `task_id AS taskId, hours_before AS hoursBefore, due_at AS dueAt, send_at AS sendAt, state, title, url,
    cohort_name AS cohortName, channel_id AS channelId, ping_role_id AS pingRoleId, message_id AS messageId, changed_at AS changedAt`;
  const selectReminder = db.prepare(
    `SELECT ${reminderColumns} FROM reminders WHERE task_id = $taskId AND hours_before = $hoursBefore AND due_at = $dueAt`,
  );
  const selectPending = db.prepare(`SELECT ${reminderColumns} FROM reminders WHERE state = 'pending' ORDER BY send_at, task_id`);
  const upsertReminder = db.prepare(
    `INSERT INTO reminders (task_id, hours_before, due_at, send_at, state, title, url, cohort_name, channel_id, ping_role_id, message_id, changed_at)
     VALUES ($taskId, $hoursBefore, $dueAt, $sendAt, $state, $title, $url, $cohortName, $channelId, $pingRoleId, $messageId, $changedAt)
     ON CONFLICT (task_id, hours_before, due_at) DO UPDATE SET send_at = excluded.send_at, state = excluded.state,
       title = excluded.title, url = excluded.url, cohort_name = excluded.cohort_name, channel_id = excluded.channel_id,
       ping_role_id = excluded.ping_role_id, message_id = excluded.message_id, changed_at = excluded.changed_at`,
  );

  return {
    announcement: (kind, itemId) => selectAnnouncement.get({ kind, itemId }) as Announcement | undefined,
    saveAnnouncement: (announcement) => void upsertAnnouncement.run({ ...announcement }),
    cursor: (name) => (selectCursor.get(name) as { value: number } | undefined)?.value,
    setCursor: (name, value) => void upsertCursor.run(name, value),
    reminder: (taskId, hoursBefore, dueAt) => selectReminder.get({ taskId, hoursBefore, dueAt }) as Reminder | undefined,
    saveReminder: (reminder) => void upsertReminder.run({ ...reminder }),
    pendingReminders: () => selectPending.all() as unknown as Reminder[],
    close: () => db.close(),
  };
}

function migrate(db: DatabaseSync, migrations: readonly string[]): void {
  const { user_version: applied } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  // A rollback to an older release must not guess at tables it doesn't know.
  if (applied > migrations.length) {
    throw new StoreError(`the store has ${applied} migrations, more than the ${migrations.length} this release knows`);
  }
  for (let version = applied; version < migrations.length; version++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migrations[version] ?? "");
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
