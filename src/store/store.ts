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
  // 3 (#6): the chat's last exchanges per channel or DM, kept a day, and its requests per quota day.
  `CREATE TABLE chat_turns (
     conversation TEXT NOT NULL,
     asked_at INTEGER NOT NULL,
     question TEXT NOT NULL,
     answer TEXT NOT NULL
   ) STRICT;
   CREATE INDEX chat_turns_by_conversation ON chat_turns (conversation, asked_at);
   CREATE TABLE chat_usage (day TEXT PRIMARY KEY, requests INTEGER NOT NULL, quota_errors INTEGER NOT NULL) STRICT;`,
  // 4 (#7): where staff paused announcements and reminders, `all` for every channel, and the new posts held meanwhile.
  `CREATE TABLE pauses (scope TEXT PRIMARY KEY, paused_by TEXT NOT NULL, paused_at INTEGER NOT NULL) STRICT;
   CREATE TABLE held_posts (
     kind TEXT NOT NULL CHECK (kind IN ('event', 'task')),
     item_id TEXT NOT NULL,
     channel_id TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     card_json TEXT NOT NULL,
     ping_role_id TEXT,
     stale_at INTEGER,
     held_at INTEGER NOT NULL,
     PRIMARY KEY (kind, item_id)
   ) STRICT;`,
  // 5 (#100): the note the chat keeps about a member who opted in, and their mode. No row is `mati`.
  `CREATE TABLE member_notes (
     user_id TEXT PRIMARY KEY,
     mode TEXT NOT NULL CHECK (mode IN ('manual', 'otomatis')),
     note TEXT,
     updated_at INTEGER NOT NULL,
     last_chat_at INTEGER NOT NULL
   ) STRICT;`,
  // 6 (#118): the community's facts the chat learned or staff added, never who said them.
  `CREATE TABLE community_facts (
     id INTEGER PRIMARY KEY,
     text TEXT NOT NULL,
     topic TEXT NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('staff', 'member')),
     created_at INTEGER NOT NULL,
     last_used_at INTEGER NOT NULL,
     pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))
   ) STRICT;
   -- The chat's counters and marks that must outlast a restart: daily caps, cooldowns, pauses.
   CREATE TABLE chat_marks (
     key TEXT PRIMARY KEY,
     value INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   ) STRICT;`,
  // 7 (#127): members an administrator allowed to teach Gogo, and the rules they taught, with who taught them.
  `CREATE TABLE memory_teachers (
     user_id TEXT PRIMARY KEY,
     added_by TEXT NOT NULL,
     added_at INTEGER NOT NULL
   ) STRICT;
   ALTER TABLE community_facts ADD COLUMN kind TEXT NOT NULL DEFAULT 'fact' CHECK (kind IN ('fact', 'rule'));
   ALTER TABLE community_facts ADD COLUMN keywords TEXT NOT NULL DEFAULT '';
   ALTER TABLE community_facts ADD COLUMN taught_by TEXT;
   ALTER TABLE community_facts ADD COLUMN taught_as TEXT CHECK (taught_as IN ('staff', 'trusted'));`,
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

/** A question the chat answered, as it was sent to the model, and the answer it posted. */
export interface ChatTurn {
  /** The channel, thread or DM it was asked in: its exchanges are one history. */
  conversation: string;
  /** Who asked: their Discord user id, to tell the speakers apart. Never sent to the model. */
  speaker: string;
  askedAt: number;
  question: string;
  answer: string;
}

/** The chat's use of the model on one quota day, for the daily limit and staff's /status. */
export interface ChatUsage {
  /** YYYY-MM-DD in Pacific time, when Google's daily quotas reset. */
  day: string;
  requests: number;
  /** Answers of 429 from the model. */
  quotaErrors: number;
}

/** A pause's scope for every channel at once; any other scope is a channel id. */
export const EVERY_CHANNEL = "all";

/** Staff paused the announcements and reminders in a channel, or in every channel (#7). */
export interface Pause {
  /** A channel id, or `all`. */
  scope: string;
  /** Who paused it: their Discord user id. */
  pausedBy: string;
  pausedAt: number;
}

/** A new post for an event or a task, held while its channel is paused. */
export interface HeldPost {
  kind: AnnouncementKind;
  itemId: string;
  channelId: string;
  /** The site's `updatedAt` of the version the card shows. */
  updatedAt: number;
  /** The card as it will be posted. */
  cardJson: string;
  pingRoleId: string | null;
  /** When it stops being news: an event's end. A task's post stays news. */
  staleAt: number | null;
  heldAt: number;
}

/** How the chat keeps a note about a member (#100); `mati`, the default, has no row. */
export type NoteMode = "mati" | "manual" | "otomatis";

/** The note about one member who opted in. */
export interface MemberNote {
  userId: string;
  mode: Exclude<NoteMode, "mati">;
  /** Unset until there is something to keep, or after /memori hapus. */
  note: string | undefined;
  updatedAt: number;
  /** When they last chatted with the bot, or turned memory on: the note goes 90 days after. */
  lastChatAt: number;
}

/** A fact about the community (#118): who it came from is only staff or member, never a person. */
export interface CommunityFact {
  id: number;
  text: string;
  topic: string;
  source: "staff" | "member";
  createdAt: number;
  /** When an answer last drew on it; it goes 90 days after unless pinned. */
  lastUsedAt: number;
  pinned: boolean;
  /** A fact, or a rule or running joke a trusted teacher taught (#127). */
  kind: "fact" | "rule";
  /** Words that bring Gogo in when someone writes one in its channels; a rule's only. */
  keywords: string[];
  /** Who taught a rule, and as staff or as a member an administrator allowed; never kept for a fact. */
  taughtBy: string | undefined;
  taughtAs: "staff" | "trusted" | undefined;
}

/** What a new or changed fact is made of. */
export type NewFact = Pick<CommunityFact, "text" | "topic" | "source"> & Partial<Pick<CommunityFact, "kind" | "keywords" | "taughtBy" | "taughtAs">>;

/** A member an administrator allowed to teach Gogo (#127). */
export interface MemoryTeacher {
  userId: string;
  addedBy: string;
  addedAt: number;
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
  /** The conversation's last `count` turns asked at or after `since`, by anyone, the oldest first. */
  chatTurns(conversation: string, since: number, count: number): ChatTurn[];
  /** Adds a turn and drops the conversation's older ones beyond the last `keep`. */
  addChatTurn(turn: ChatTurn, keep: number): void;
  /** Deletes every turn asked before `before`, and says how many. */
  purgeChatTurns(before: number): number;
  /** The day's usage, zero when nothing was counted yet. */
  chatUsage(day: string): ChatUsage;
  /** Counts a request to the model on the day, and returns the day's requests. */
  countChatRequest(day: string): number;
  countChatQuotaError(day: string): void;
  /** The pauses, the oldest first. */
  pauses(): Pause[];
  /** Adds the pause; false, keeping the earlier one, when its scope is already paused. */
  pause(pause: Pause): boolean;
  /** Ends the pause of one scope, or every pause; says how many ended. */
  endPauses(scope?: string): number;
  /** Whether posts to the channel wait: it, or every channel, is paused. */
  isPaused(channelId: string): boolean;
  heldPost(kind: AnnouncementKind, itemId: string): HeldPost | undefined;
  /** The held posts, the first held first. */
  heldPosts(): HeldPost[];
  /** Adds the post, or replaces the one held for its kind and item id. */
  holdPost(post: HeldPost): void;
  deleteHeldPost(kind: AnnouncementKind, itemId: string): void;
  memberNote(userId: string): MemberNote | undefined;
  /** Sets the mode, keeping the note; `mati` deletes the row and the note with it. */
  setNoteMode(userId: string, mode: NoteMode, now: number): void;
  /** Keeps the note, in the member's mode, or `manual` when they had none. */
  saveNote(userId: string, note: string, now: number): void;
  /** Deletes the note and keeps the mode; false when there was no row. */
  clearNote(userId: string): boolean;
  /** They chatted with the bot now, which keeps their note another 90 days. */
  touchNote(userId: string, now: number): void;
  deleteMemberNote(userId: string): void;
  /** Deletes every note whose member last chatted before `before`, and says how many. */
  purgeNotes(before: number): number;
  /** The members with a row, for the check that they're still in the server. */
  noteOwners(): string[];
  /** Every community fact, pinned first, then by topic and age. */
  facts(): CommunityFact[];
  fact(id: number): CommunityFact | undefined;
  /** Adds a fact and returns its id. */
  addFact(fact: NewFact, now: number): number;
  /** Replaces a fact's text, topic and source (and a rule's keywords and teacher), and counts as a use; false when there's none. */
  updateFact(id: number, fact: NewFact, now: number): boolean;
  forgetFact(id: number): boolean;
  pinFact(id: number, pinned: boolean): boolean;
  touchFacts(ids: readonly number[], now: number): void;
  /** Deletes unpinned facts last used before `before`, and says how many. */
  purgeFacts(before: number): number;
  /** Deletes the least recently used unpinned member's fact, to make room; false when there's none: staff's are never dropped. */
  dropStalestFact(): boolean;
  /** The members allowed to teach Gogo, the earliest first (#127). */
  teachers(): MemoryTeacher[];
  isTeacher(userId: string): boolean;
  /** False when they already were one. */
  addTeacher(userId: string, addedBy: string, now: number): boolean;
  removeTeacher(userId: string): boolean;
  /** A counter or mark the chat keeps across restarts, until it expires; undefined when there's none or it expired. */
  mark(key: string, now: number): number | undefined;
  setMark(key: string, value: number, expiresAt: number): void;
  /** Adds to a counter, from 0 when there's none or it expired by `now`, and returns the new value; the expiry is the latest given. */
  addMark(key: string, by: number, expiresAt: number, now: number): number;
  deleteMark(key: string): void;
  /** Deletes expired marks, and says how many. */
  purgeMarks(now: number): number;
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

  const selectNote = db.prepare(
    "SELECT user_id AS userId, mode, note, updated_at AS updatedAt, last_chat_at AS lastChatAt FROM member_notes WHERE user_id = ?",
  );
  const upsertMode = db.prepare(
    `INSERT INTO member_notes (user_id, mode, note, updated_at, last_chat_at) VALUES ($userId, $mode, NULL, $now, $now)
     ON CONFLICT (user_id) DO UPDATE SET mode = excluded.mode`,
  );
  const upsertNote = db.prepare(
    `INSERT INTO member_notes (user_id, mode, note, updated_at, last_chat_at) VALUES ($userId, 'manual', $note, $now, $now)
     ON CONFLICT (user_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at, last_chat_at = excluded.last_chat_at`,
  );
  const clearNote = db.prepare("UPDATE member_notes SET note = NULL WHERE user_id = ?");
  const touchNote = db.prepare("UPDATE member_notes SET last_chat_at = $now WHERE user_id = $userId");
  const deleteNote = db.prepare("DELETE FROM member_notes WHERE user_id = ?");
  const purgeNotes = db.prepare("DELETE FROM member_notes WHERE last_chat_at < ?");
  const selectOwners = db.prepare("SELECT user_id AS userId FROM member_notes ORDER BY user_id");
  const factColumns = "id, text, topic, source, created_at AS createdAt, last_used_at AS lastUsedAt, pinned, kind, keywords, taught_by AS taughtBy, taught_as AS taughtAs";
  const selectFacts = db.prepare(`SELECT ${factColumns} FROM community_facts ORDER BY pinned DESC, topic, id`);
  const selectFact = db.prepare(`SELECT ${factColumns} FROM community_facts WHERE id = ?`);
  const insertFact = db.prepare(
    "INSERT INTO community_facts (text, topic, source, created_at, last_used_at, kind, keywords, taught_by, taught_as) VALUES ($text, $topic, $source, $now, $now, $kind, $keywords, $taughtBy, $taughtAs)",
  );
  const updateFact = db.prepare(
    "UPDATE community_facts SET text = $text, topic = $topic, source = $source, last_used_at = $now, kind = $kind, keywords = $keywords, taught_by = $taughtBy, taught_as = $taughtAs WHERE id = $id",
  );
  const selectTeachers = db.prepare("SELECT user_id AS userId, added_by AS addedBy, added_at AS addedAt FROM memory_teachers ORDER BY added_at, user_id");
  const selectTeacher = db.prepare("SELECT 1 FROM memory_teachers WHERE user_id = ?");
  const insertTeacher = db.prepare("INSERT OR IGNORE INTO memory_teachers (user_id, added_by, added_at) VALUES (?, ?, ?)");
  const deleteTeacher = db.prepare("DELETE FROM memory_teachers WHERE user_id = ?");
  /** A fact's columns as bound: a fact keeps no keywords and no teacher. */
  const factParams = ({ text, topic, source, kind = "fact", keywords = [], taughtBy, taughtAs }: NewFact) => ({
    text,
    topic,
    source,
    kind,
    keywords: kind === "rule" ? keywords.join("\n") : "",
    taughtBy: kind === "rule" ? (taughtBy ?? null) : null,
    taughtAs: kind === "rule" ? (taughtAs ?? null) : null,
  });
  const deleteFact = db.prepare("DELETE FROM community_facts WHERE id = ?");
  const pinFact = db.prepare("UPDATE community_facts SET pinned = $pinned WHERE id = $id");
  const touchFact = db.prepare("UPDATE community_facts SET last_used_at = $now WHERE id = $id");
  const purgeFacts = db.prepare("DELETE FROM community_facts WHERE pinned = 0 AND last_used_at < ?");
  const selectMark = db.prepare("SELECT value FROM chat_marks WHERE key = ? AND expires_at > ?");
  const upsertMark = db.prepare("INSERT INTO chat_marks (key, value, expires_at) VALUES ($key, $value, $expiresAt) ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at");
  const addToMark = db.prepare(
    "INSERT INTO chat_marks (key, value, expires_at) VALUES ($key, $by, $expiresAt) ON CONFLICT (key) DO UPDATE SET value = CASE WHEN chat_marks.expires_at > $now THEN chat_marks.value + $by ELSE $by END, expires_at = excluded.expires_at RETURNING value",
  );
  const deleteMark = db.prepare("DELETE FROM chat_marks WHERE key = ?");
  const purgeMarks = db.prepare("DELETE FROM chat_marks WHERE expires_at <= ?");
  // Only a member's plain fact makes room: never staff's, a pinned one, or a rule (#127).
  const dropStalest = db.prepare("DELETE FROM community_facts WHERE id = (SELECT id FROM community_facts WHERE pinned = 0 AND source = 'member' AND kind = 'fact' ORDER BY last_used_at, id LIMIT 1)");
  type FactRow = Omit<CommunityFact, "pinned" | "keywords" | "taughtBy" | "taughtAs"> & { pinned: number; keywords: string; taughtBy: string | null; taughtAs: "staff" | "trusted" | null };
  const asFact = (row: FactRow): CommunityFact => ({
    ...row,
    pinned: row.pinned === 1,
    keywords: row.keywords ? row.keywords.split("\n") : [],
    taughtBy: row.taughtBy ?? undefined,
    taughtAs: row.taughtAs ?? undefined,
  });

  // Migration 3's `conversation` column holds `<conversation>:<speaker>`, so telling the speakers
  // apart needed no migration: a release that knows fewer refuses the store, which would take
  // announcements and reminders down with the chat after a rollback. Rows from before it have
  // no speaker, match no prefix, and are purged within a day.
  const inConversation = "substr(conversation, 1, length($prefix)) = $prefix";
  const selectTurns = db.prepare(
    `SELECT key, askedAt, question, answer FROM (
       SELECT conversation AS key, asked_at AS askedAt, question, answer, rowid FROM chat_turns
        WHERE ${inConversation} AND asked_at >= $since ORDER BY asked_at DESC, rowid DESC LIMIT $count
     ) ORDER BY askedAt, rowid`,
  );
  const insertTurn = db.prepare("INSERT INTO chat_turns (conversation, asked_at, question, answer) VALUES ($key, $askedAt, $question, $answer)");
  const trimTurns = db.prepare(
    `DELETE FROM chat_turns WHERE ${inConversation} AND rowid NOT IN (
       SELECT rowid FROM chat_turns WHERE ${inConversation} ORDER BY asked_at DESC, rowid DESC LIMIT $keep
     )`,
  );
  const deleteTurns = db.prepare("DELETE FROM chat_turns WHERE asked_at < ?");
  const selectUsage = db.prepare("SELECT day, requests, quota_errors AS quotaErrors FROM chat_usage WHERE day = ?");
  const countRequest = db.prepare(
    `INSERT INTO chat_usage (day, requests, quota_errors) VALUES (?, 1, 0)
     ON CONFLICT (day) DO UPDATE SET requests = requests + 1 RETURNING requests`,
  );
  const countQuotaError = db.prepare(
    "INSERT INTO chat_usage (day, requests, quota_errors) VALUES (?, 0, 1) ON CONFLICT (day) DO UPDATE SET quota_errors = quota_errors + 1",
  );

  const selectPauses = db.prepare("SELECT scope, paused_by AS pausedBy, paused_at AS pausedAt FROM pauses ORDER BY paused_at, scope");
  const insertPause = db.prepare("INSERT INTO pauses (scope, paused_by, paused_at) VALUES ($scope, $pausedBy, $pausedAt) ON CONFLICT (scope) DO NOTHING");
  const deletePause = db.prepare("DELETE FROM pauses WHERE scope = ?");
  const deletePauses = db.prepare("DELETE FROM pauses");
  const selectPaused = db.prepare(`SELECT 1 FROM pauses WHERE scope IN ('${EVERY_CHANNEL}', ?) LIMIT 1`);
  const heldColumns = `kind, item_id AS itemId, channel_id AS channelId, updated_at AS updatedAt, card_json AS cardJson,
    ping_role_id AS pingRoleId, stale_at AS staleAt, held_at AS heldAt`;
  const selectHeld = db.prepare(`SELECT ${heldColumns} FROM held_posts WHERE kind = $kind AND item_id = $itemId`);
  const selectAllHeld = db.prepare(`SELECT ${heldColumns} FROM held_posts ORDER BY held_at, kind, item_id`);
  const upsertHeld = db.prepare(
    `INSERT INTO held_posts (kind, item_id, channel_id, updated_at, card_json, ping_role_id, stale_at, held_at)
     VALUES ($kind, $itemId, $channelId, $updatedAt, $cardJson, $pingRoleId, $staleAt, $heldAt)
     ON CONFLICT (kind, item_id) DO UPDATE SET channel_id = excluded.channel_id, updated_at = excluded.updated_at,
       card_json = excluded.card_json, ping_role_id = excluded.ping_role_id, stale_at = excluded.stale_at, held_at = excluded.held_at`,
  );
  const deleteHeld = db.prepare("DELETE FROM held_posts WHERE kind = $kind AND item_id = $itemId");

  return {
    announcement: (kind, itemId) => selectAnnouncement.get({ kind, itemId }) as Announcement | undefined,
    saveAnnouncement: (announcement) => void upsertAnnouncement.run({ ...announcement }),
    cursor: (name) => (selectCursor.get(name) as { value: number } | undefined)?.value,
    setCursor: (name, value) => void upsertCursor.run(name, value),
    reminder: (taskId, hoursBefore, dueAt) => selectReminder.get({ taskId, hoursBefore, dueAt }) as Reminder | undefined,
    saveReminder: (reminder) => void upsertReminder.run({ ...reminder }),
    pendingReminders: () => selectPending.all() as unknown as Reminder[],
    chatTurns: (conversation, since, count) => {
      const prefix = `${conversation}:`;
      const rows = selectTurns.all({ prefix, since, count }) as unknown as (Omit<ChatTurn, "conversation" | "speaker"> & { key: string })[];
      return rows.map(({ key, ...turn }) => ({ conversation, speaker: key.slice(prefix.length), ...turn }));
    },
    addChatTurn: ({ conversation, speaker, askedAt, question, answer }, keep) => {
      insertTurn.run({ key: `${conversation}:${speaker}`, askedAt, question, answer });
      trimTurns.run({ prefix: `${conversation}:`, keep });
    },
    purgeChatTurns: (before) => Number(deleteTurns.run(before).changes),
    chatUsage: (day) => (selectUsage.get(day) as ChatUsage | undefined) ?? { day, requests: 0, quotaErrors: 0 },
    countChatRequest: (day) => (countRequest.get(day) as { requests: number }).requests,
    countChatQuotaError: (day) => void countQuotaError.run(day),
    pauses: () => selectPauses.all() as unknown as Pause[],
    pause: (pause) => insertPause.run({ ...pause }).changes > 0,
    endPauses: (scope) => Number((scope === undefined ? deletePauses.run() : deletePause.run(scope)).changes),
    isPaused: (channelId) => selectPaused.get(channelId) !== undefined,
    heldPost: (kind, itemId) => selectHeld.get({ kind, itemId }) as HeldPost | undefined,
    heldPosts: () => selectAllHeld.all() as unknown as HeldPost[],
    holdPost: (post) => void upsertHeld.run({ ...post }),
    deleteHeldPost: (kind, itemId) => void deleteHeld.run({ kind, itemId }),
    memberNote: (userId) => {
      const row = selectNote.get(userId) as (Omit<MemberNote, "note"> & { note: string | null }) | undefined;
      return row && { ...row, note: row.note ?? undefined };
    },
    setNoteMode: (userId, mode, now) => void (mode === "mati" ? deleteNote.run(userId) : upsertMode.run({ userId, mode, now })),
    saveNote: (userId, note, now) => void upsertNote.run({ userId, note, now }),
    clearNote: (userId) => clearNote.run(userId).changes > 0,
    touchNote: (userId, now) => void touchNote.run({ userId, now }),
    deleteMemberNote: (userId) => void deleteNote.run(userId),
    purgeNotes: (before) => Number(purgeNotes.run(before).changes),
    noteOwners: () => (selectOwners.all() as { userId: string }[]).map((row) => row.userId),
    facts: () => (selectFacts.all() as unknown as Parameters<typeof asFact>[0][]).map(asFact),
    fact: (id) => {
      const row = selectFact.get(id) as Parameters<typeof asFact>[0] | undefined;
      return row && asFact(row);
    },
    addFact: (fact, now) => Number(insertFact.run({ ...factParams(fact), now }).lastInsertRowid),
    updateFact: (id, fact, now) => updateFact.run({ id, ...factParams(fact), now }).changes > 0,
    forgetFact: (id) => deleteFact.run(id).changes > 0,
    pinFact: (id, pinned) => pinFact.run({ id, pinned: pinned ? 1 : 0 }).changes > 0,
    touchFacts: (ids, now) => {
      for (const id of ids) touchFact.run({ id, now });
    },
    purgeFacts: (before) => Number(purgeFacts.run(before).changes),
    dropStalestFact: () => dropStalest.run().changes > 0,
    teachers: () => selectTeachers.all() as unknown as MemoryTeacher[],
    isTeacher: (userId) => selectTeacher.get(userId) !== undefined,
    addTeacher: (userId, addedBy, now) => insertTeacher.run(userId, addedBy, now).changes > 0,
    removeTeacher: (userId) => deleteTeacher.run(userId).changes > 0,
    mark: (key, now) => (selectMark.get(key, now) as { value: number } | undefined)?.value,
    setMark: (key, value, expiresAt) => void upsertMark.run({ key, value, expiresAt }),
    addMark: (key, by, expiresAt, now) => (addToMark.get({ key, by, expiresAt, now }) as { value: number }).value,
    deleteMark: (key) => void deleteMark.run(key),
    purgeMarks: (now) => Number(purgeMarks.run(now).changes),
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
