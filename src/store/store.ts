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

  return {
    announcement: (kind, itemId) => selectAnnouncement.get({ kind, itemId }) as Announcement | undefined,
    saveAnnouncement: (announcement) => void upsertAnnouncement.run({ ...announcement }),
    cursor: (name) => (selectCursor.get(name) as { value: number } | undefined)?.value,
    setCursor: (name, value) => void upsertCursor.run(name, value),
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
