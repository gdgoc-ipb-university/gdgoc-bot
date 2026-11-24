import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  EVERY_CHANNEL,
  MIGRATIONS,
  StoreError,
  defaultStoreFile,
  openStore,
  type Announcement,
  type ChatTurn,
  type HeldPost,
  type Reminder,
} from "./store.ts";

async function tempFile() {
  return join(await mkdtemp(join(tmpdir(), "store-")), "nested", "store.db");
}

const POSTED: Announcement = {
  kind: "task",
  itemId: "task-1",
  channelId: "300000000000000001",
  messageId: "500000000000000001",
  updatedAt: 1794470400000,
  cardSha256: "a".repeat(64),
  postedAt: 1794474000000,
};

const HOUR = 3_600_000;
const DUE = 1796144340000;

function reminder(overrides: Partial<Reminder> = {}): Reminder {
  return {
    taskId: "task-1",
    hoursBefore: 24,
    dueAt: DUE,
    sendAt: DUE - 24 * HOUR,
    state: "pending",
    title: "Wireframe halaman utama",
    url: "https://www.example.com/dashboard/tugas/wireframe-halaman-utama",
    cohortName: null,
    channelId: "300000000000000001",
    pingRoleId: null,
    messageId: null,
    changedAt: 1794474000000,
    ...overrides,
  };
}

function userVersion(file: string): number {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

describe("openStore", () => {
  it("creates the file and its directory, and applies every migration", async () => {
    const file = await tempFile();
    openStore(file).close();
    expect(userVersion(file)).toBe(MIGRATIONS.length);
  });

  it("keeps announcements, replacing one with the same kind and item id", () => {
    const store = openStore(":memory:");
    expect(store.announcement("task", "task-1")).toBeUndefined();
    store.saveAnnouncement(POSTED);
    expect({ ...store.announcement("task", "task-1") }).toEqual(POSTED);
    // The same id as an event is another item.
    expect(store.announcement("event", "task-1")).toBeUndefined();

    const edited = { ...POSTED, updatedAt: POSTED.updatedAt + 1, cardSha256: "b".repeat(64) };
    store.saveAnnouncement(edited);
    expect({ ...store.announcement("task", "task-1") }).toEqual(edited);
    store.close();
  });

  it("keeps cursors", () => {
    const store = openStore(":memory:");
    expect(store.cursor("changes")).toBeUndefined();
    store.setCursor("changes", 1);
    store.setCursor("changes", 1794474000000);
    expect(store.cursor("changes")).toBe(1794474000000);
    store.close();
  });

  it("keeps reminders, one per task, hours before and deadline", () => {
    const store = openStore(":memory:");
    expect(store.reminder("task-1", 24, DUE)).toBeUndefined();
    store.saveReminder(reminder());
    expect({ ...store.reminder("task-1", 24, DUE) }).toEqual(reminder());
    // Another deadline for the same task is another reminder.
    expect(store.reminder("task-1", 24, DUE + HOUR)).toBeUndefined();

    const sent = reminder({ state: "sent", messageId: "500000000000000001", cohortName: "Cohort", pingRoleId: "400000000000000001" });
    store.saveReminder(sent);
    expect({ ...store.reminder("task-1", 24, DUE) }).toEqual(sent);
    store.close();
  });

  it("lists the pending reminders, the soonest first", () => {
    const store = openStore(":memory:");
    store.saveReminder(reminder({ hoursBefore: 2, sendAt: DUE - 2 * HOUR }));
    store.saveReminder(reminder());
    store.saveReminder(reminder({ taskId: "task-2", hoursBefore: 2, sendAt: DUE - 2 * HOUR, state: "sent" }));
    store.saveReminder(reminder({ taskId: "task-3", state: "cancelled" }));
    store.saveReminder(reminder({ taskId: "task-4", state: "skipped" }));
    expect(store.pendingReminders().map((r) => [r.taskId, r.hoursBefore])).toEqual([
      ["task-1", 24],
      ["task-1", 2],
    ]);
    store.close();
  });

  it("adds reminders to a store from before them, keeping what it had", async () => {
    const file = await tempFile();
    // As #4's release left it: the first migration only, with a post.
    await mkdir(dirname(file), { recursive: true });
    const old = new DatabaseSync(file);
    old.exec(`${MIGRATIONS[0] ?? ""}; PRAGMA user_version = 1;`);
    old.prepare("INSERT INTO announcements VALUES ('task', 'task-1', '300000000000000001', ?, 1, 'x', 1)").run(POSTED.messageId);
    old.close();

    const store = openStore(file);
    expect(store.announcement("task", "task-1")?.messageId).toBe(POSTED.messageId);
    store.saveReminder(reminder());
    expect(store.pendingReminders()).toHaveLength(1);
    store.close();
    expect(userVersion(file)).toBe(MIGRATIONS.length);
  });

  it("keeps the chat's last turns per conversation, by anyone, the oldest first", () => {
    const store = openStore(":memory:");
    const turn = (conversation: string, speaker: string, askedAt: number): ChatTurn => ({ conversation, speaker, askedAt, question: `q${askedAt}`, answer: `a${askedAt}` });
    // Two people in one channel, and one of them in a DM.
    for (const askedAt of [1, 2, 3]) store.addChatTurn(turn("channel-1", "person-1", askedAt), 3);
    store.addChatTurn(turn("channel-1", "person-2", 4), 3);
    store.addChatTurn(turn("dm-1", "person-1", 5), 3);

    // Only the last three were kept, whoever asked, and a conversation only sees its own.
    expect(store.chatTurns("channel-1", 0, 10).map((row) => ({ ...row }))).toEqual([
      turn("channel-1", "person-1", 2),
      turn("channel-1", "person-1", 3),
      turn("channel-1", "person-2", 4),
    ]);
    expect(store.chatTurns("channel-1", 3, 10).map((row) => row.askedAt)).toEqual([3, 4]);
    expect(store.chatTurns("channel-1", 0, 2).map((row) => row.askedAt)).toEqual([3, 4]);
    expect(store.chatTurns("dm-1", 0, 10)).toHaveLength(1);
    expect(store.chatTurns("channel", 0, 10)).toEqual([]);

    expect(store.purgeChatTurns(4)).toBe(2);
    expect(store.chatTurns("channel-1", 0, 10).map((row) => row.speaker)).toEqual(["person-2"]);
    expect(store.chatTurns("dm-1", 0, 10)).toHaveLength(1);
    store.close();
  });

  it("ignores turns kept before speakers were told apart, until they're purged", async () => {
    const file = await tempFile();
    openStore(file).close();
    // As the release before it kept them: under the channel alone.
    const db = new DatabaseSync(file);
    db.prepare("INSERT INTO chat_turns (conversation, asked_at, question, answer) VALUES ('channel-1', 1, 'q1', 'a1')").run();
    db.close();
    const store = openStore(file);
    store.addChatTurn({ conversation: "channel-1", speaker: "person-1", askedAt: 2, question: "q2", answer: "a2" }, 3);
    expect(store.chatTurns("channel-1", 0, 10).map((row) => row.question)).toEqual(["q2"]);
    expect(store.purgeChatTurns(2)).toBe(1);
    store.close();
  });

  it("adds the chat's tables to a store with reminders, keeping them", async () => {
    const file = await tempFile();
    // As #5's release left it: two migrations, with a pending reminder.
    await mkdir(dirname(file), { recursive: true });
    const old = new DatabaseSync(file);
    old.exec(`${MIGRATIONS[0] ?? ""}; ${MIGRATIONS[1] ?? ""}; PRAGMA user_version = 2;`);
    old
      .prepare("INSERT INTO reminders (task_id, hours_before, due_at, send_at, state, title, url, channel_id, changed_at) VALUES (?, 24, ?, ?, 'pending', 't', 'https://www.example.com/', '300000000000000001', 1)")
      .run("task-1", DUE, DUE - 24 * HOUR);
    old.close();

    const store = openStore(file);
    expect(store.pendingReminders()).toHaveLength(1);
    store.addChatTurn({ conversation: "channel-1", speaker: "person-1", askedAt: 1, question: "q", answer: "a" }, 3);
    expect(store.chatTurns("channel-1", 0, 3)).toHaveLength(1);
    store.close();
    expect(userVersion(file)).toBe(MIGRATIONS.length);
  });

  it("counts the chat's requests and quota errors per day", () => {
    const store = openStore(":memory:");
    expect(store.chatUsage("2026-11-12")).toEqual({ day: "2026-11-12", requests: 0, quotaErrors: 0 });
    expect(store.countChatRequest("2026-11-12")).toBe(1);
    expect(store.countChatRequest("2026-11-12")).toBe(2);
    store.countChatQuotaError("2026-11-12");
    store.countChatQuotaError("2026-11-13");
    expect({ ...store.chatUsage("2026-11-12") }).toEqual({ day: "2026-11-12", requests: 2, quotaErrors: 1 });
    expect({ ...store.chatUsage("2026-11-13") }).toEqual({ day: "2026-11-13", requests: 0, quotaErrors: 1 });
    store.close();
  });

  it("keeps pauses, the first of a scope winning, and ends one or all of them", () => {
    const store = openStore(":memory:");
    const STAFF = "200000000000000001";
    expect(store.pause({ scope: "300000000000000001", pausedBy: STAFF, pausedAt: 2 })).toBe(true);
    expect(store.pause({ scope: EVERY_CHANNEL, pausedBy: STAFF, pausedAt: 1 })).toBe(true);
    expect(store.pause({ scope: "300000000000000001", pausedBy: "200000000000000002", pausedAt: 3 })).toBe(false);
    expect(store.pauses()).toEqual([
      { scope: EVERY_CHANNEL, pausedBy: STAFF, pausedAt: 1 },
      { scope: "300000000000000001", pausedBy: STAFF, pausedAt: 2 },
    ]);
    expect(store.endPauses(EVERY_CHANNEL)).toBe(1);
    expect(store.endPauses(EVERY_CHANNEL)).toBe(0);
    store.pause({ scope: "300000000000000002", pausedBy: STAFF, pausedAt: 4 });
    expect(store.endPauses()).toBe(2);
    expect(store.pauses()).toEqual([]);
    store.close();
  });

  it("tells a channel is paused by its own pause or every channel's", () => {
    const store = openStore(":memory:");
    const pause = (scope: string) => store.pause({ scope, pausedBy: "200000000000000001", pausedAt: 1 });
    expect(store.isPaused("300000000000000001")).toBe(false);
    pause("300000000000000001");
    expect(store.isPaused("300000000000000001")).toBe(true);
    expect(store.isPaused("300000000000000002")).toBe(false);
    pause(EVERY_CHANNEL);
    expect(store.isPaused("300000000000000002")).toBe(true);
    store.close();
  });

  it("holds posts, replacing one with the same kind and item id, and lets them go", () => {
    const store = openStore(":memory:");
    const held: HeldPost = {
      kind: "event",
      itemId: "event-1",
      channelId: "300000000000000001",
      updatedAt: 1,
      cardJson: '{"title":"Final daring"}',
      pingRoleId: null,
      staleAt: 1800205200000,
      heldAt: 10,
    };
    store.holdPost({ ...held, kind: "task", itemId: "task-1", staleAt: null, pingRoleId: "400000000000000001", heldAt: 20 });
    store.holdPost(held);
    store.holdPost({ ...held, updatedAt: 2, cardJson: '{"title":"Final luring"}' });
    expect(store.heldPost("event", "event-1")).toEqual({ ...held, updatedAt: 2, cardJson: '{"title":"Final luring"}' });
    expect(store.heldPosts().map((post) => [post.kind, post.itemId, post.staleAt, post.pingRoleId])).toEqual([
      ["event", "event-1", 1800205200000, null],
      ["task", "task-1", null, "400000000000000001"],
    ]);
    store.deleteHeldPost("event", "event-1");
    expect(store.heldPost("event", "event-1")).toBeUndefined();
    expect(store.heldPosts()).toHaveLength(1);
    store.close();
  });

  it("adds the pauses to a store with the chat's tables, keeping them", async () => {
    const file = await tempFile();
    // As #6's release left it: three migrations, with a day's chat usage.
    await mkdir(dirname(file), { recursive: true });
    const old = new DatabaseSync(file);
    old.exec(`${MIGRATIONS.slice(0, 3).join(";")}; PRAGMA user_version = 3;`);
    old.prepare("INSERT INTO chat_usage (day, requests, quota_errors) VALUES ('2026-11-14', 7, 0)").run();
    old.close();

    const store = openStore(file);
    expect(store.chatUsage("2026-11-14").requests).toBe(7);
    expect(store.pause({ scope: EVERY_CHANNEL, pausedBy: "200000000000000001", pausedAt: 1 })).toBe(true);
    store.close();
    expect(userVersion(file)).toBe(MIGRATIONS.length);
  });

  it("keeps everything across a restart without applying migrations again", async () => {
    const file = await tempFile();
    const first = openStore(file);
    first.saveAnnouncement(POSTED);
    first.setCursor("changes", 42);
    first.pause({ scope: EVERY_CHANNEL, pausedBy: "200000000000000001", pausedAt: 1 });
    first.close();

    const second = openStore(file);
    expect(second.announcement("task", "task-1")?.messageId).toBe(POSTED.messageId);
    expect(second.cursor("changes")).toBe(42);
    expect(second.isPaused("300000000000000001")).toBe(true);
    second.close();
    expect(userVersion(file)).toBe(MIGRATIONS.length);
  });

  it("applies only the migrations a store doesn't have yet", async () => {
    const file = await tempFile();
    openStore(file).close();
    openStore(file, [...MIGRATIONS, "CREATE TABLE later (b INTEGER) STRICT"]).close();
    expect(userVersion(file)).toBe(MIGRATIONS.length + 1);
  });

  it("rolls a failing migration back and says so", async () => {
    const file = await tempFile();
    const migrations = [...MIGRATIONS, "CREATE TABLE two (b INTEGER) STRICT; CREATE TABLE broken ("];
    expect(() => openStore(file, migrations)).toThrow(StoreError);
    expect(userVersion(file)).toBe(MIGRATIONS.length);
    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'two'").get()).toBeUndefined();
    db.close();
  });

  it("refuses a store from a newer release and leaves it as it is", async () => {
    const file = await tempFile();
    openStore(file, [...MIGRATIONS, "CREATE TABLE later (a INTEGER) STRICT"]).close();
    const before = await readFile(file);
    expect(() => openStore(file)).toThrow(`the store has ${MIGRATIONS.length + 1} migrations, more than the ${MIGRATIONS.length}`);
    expect(await readFile(file)).toEqual(before);
  });

  it("says which file it couldn't open", async () => {
    // A directory that can't be made, because a file has its name.
    const blocked = join(await mkdtemp(join(tmpdir(), "store-")), "file");
    await writeFile(blocked, "");
    expect(() => openStore(join(blocked, "store.db"))).toThrow(`could not open the store at ${blocked}/store.db`);
  });
});

describe("defaultStoreFile", () => {
  it("lives in the bot's state directory", () => {
    expect(defaultStoreFile({ XDG_STATE_HOME: "/state" })).toBe("/state/gdgoc-bot/store.db");
    expect(defaultStoreFile({ HOME: "/home/durin" })).toMatch(/\/\.local\/state\/gdgoc-bot\/store\.db$/);
  });
});

describe("member notes (#100)", () => {
  const ME = "555555555555555555";
  const at = Date.parse("2026-11-23T10:00:00Z");

  it("keeps no row for the default mode, and keeps the note across a mode change", () => {
    const store = openStore(":memory:");
    expect(store.memberNote(ME)).toBeUndefined();
    store.setNoteMode(ME, "otomatis", at);
    expect(store.memberNote(ME)).toEqual({ userId: ME, mode: "otomatis", note: undefined, updatedAt: at, lastChatAt: at });
    store.saveNote(ME, "Track Web.", at + 1);
    store.setNoteMode(ME, "manual", at + 2);
    expect(store.memberNote(ME)).toMatchObject({ mode: "manual", note: "Track Web.", updatedAt: at + 1 });
    store.setNoteMode(ME, "mati", at + 3);
    expect(store.memberNote(ME)).toBeUndefined();
    expect(store.noteOwners()).toEqual([]);
    store.close();
  });

  it("saves a note as manual for someone without a row, clears it keeping the mode, and deletes it", () => {
    const store = openStore(":memory:");
    store.saveNote(ME, "Track Web.", at);
    expect(store.memberNote(ME)).toMatchObject({ mode: "manual", note: "Track Web." });
    expect(store.clearNote(ME)).toBe(true);
    expect(store.memberNote(ME)).toMatchObject({ mode: "manual", note: undefined });
    store.deleteMemberNote(ME);
    expect(store.clearNote(ME)).toBe(false);
    store.close();
  });

  it("purges notes of members who last chatted before the cutoff, a chat keeping them", () => {
    const store = openStore(":memory:");
    store.saveNote(ME, "Track Web.", at);
    store.saveNote("666666666666666666", "Track Mobile.", at);
    store.touchNote(ME, at + 10);
    expect(store.purgeNotes(at + 5)).toBe(1);
    expect(store.noteOwners()).toEqual([ME]);
    store.close();
  });
});

describe("community facts (#118)", () => {
  const at = Date.parse("2026-11-23T10:00:00Z");

  it("adds, updates, pins, touches and forgets a fact, with no author", () => {
    const store = openStore(":memory:");
    const id = store.addFact({ text: "Ngumpul tiap Jumat malam di #general.", topic: "kebiasaan", source: "member" }, at);
    const kept = store.fact(id);
    expect(kept).toMatchObject({ id, text: "Ngumpul tiap Jumat malam di #general.", topic: "kebiasaan", source: "member", createdAt: at, lastUsedAt: at, pinned: false, kind: "fact", keywords: [], siteId: undefined });
    // A ref of its own from the start, for the site (#129).
    expect(kept?.ref).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.updateFact(id, { text: "Ngumpul tiap Jumat malam.", topic: "kebiasaan", source: "staff" }, at + 1)).toBe(true);
    expect(store.pinFact(id, true)).toBe(true);
    store.touchFacts([id], at + 2);
    expect(store.fact(id)).toMatchObject({ text: "Ngumpul tiap Jumat malam.", source: "staff", lastUsedAt: at + 2, pinned: true });
    expect(store.forgetFact(id)).toBe(true);
    expect(store.facts()).toEqual([]);
    store.close();
  });

  it("purges unpinned facts unused since the cutoff, and drops the stalest unpinned member's one for room", () => {
    const store = openStore(":memory:");
    const old = store.addFact({ text: "Lama.", topic: "a", source: "member" }, at);
    const kept = store.addFact({ text: "Disematkan.", topic: "a", source: "staff" }, at);
    store.pinFact(kept, true);
    const fresh = store.addFact({ text: "Baru.", topic: "a", source: "member" }, at + 10);
    const staff = store.addFact({ text: "Dari pengurus.", topic: "a", source: "staff" }, at + 20);
    expect(store.purgeFacts(at + 5)).toBe(1);
    expect(store.fact(old)).toBeUndefined();
    expect(store.dropStalestFact()).toBe(true);
    expect(store.fact(fresh)).toBeUndefined();
    expect(store.dropStalestFact()).toBe(false);
    expect(store.facts().map((fact) => fact.id)).toEqual([kept, staff]);
    store.close();
  });
});

describe("chat marks", () => {
  it("counts, sets and forgets marks, which expire", () => {
    const store = openStore(":memory:");
    expect(store.mark("a", 0)).toBeUndefined();
    expect(store.addMark("a", 1, 100, 0)).toBe(1);
    expect(store.addMark("a", 2, 200, 50)).toBe(3);
    expect(store.mark("a", 150)).toBe(3);
    // Expired, a counter starts again.
    expect(store.addMark("a", 1, 400, 300)).toBe(1);
    store.setMark("b", 7, 100);
    expect(store.mark("b", 99)).toBe(7);
    expect(store.mark("b", 100)).toBeUndefined();
    expect(store.purgeMarks(100)).toBe(1);
    store.deleteMark("a");
    expect(store.mark("a", 0)).toBeUndefined();
    store.close();
  });
});

describe("memory teachers and rules (#127)", () => {
  const at = Date.parse("2026-11-23T10:00:00Z");

  it("adds, lists and removes the members allowed to teach", () => {
    const store = openStore(":memory:");
    expect(store.addTeacher("200000000000000001", "200000000000000009", at)).toBe(true);
    expect(store.addTeacher("200000000000000001", "200000000000000009", at + 1)).toBe(false);
    expect(store.isTeacher("200000000000000001")).toBe(true);
    expect(store.teachers()).toEqual([{ userId: "200000000000000001", addedBy: "200000000000000009", addedAt: at }]);
    expect(store.removeTeacher("200000000000000001")).toBe(true);
    expect(store.isTeacher("200000000000000001")).toBe(false);
    store.close();
  });

  it("keeps a rule's keywords and teacher, and never a fact's", () => {
    const store = openStore(":memory:");
    const rule = store.addFact({ text: "Ledek yang nyebut imphnen.", topic: "candaan", source: "staff", kind: "rule", keywords: ["imphnen", "malas ngoding"], taughtBy: "200000000000000001", taughtAs: "trusted" }, at);
    const fact = store.addFact({ text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member", keywords: ["jumat"], taughtBy: "200000000000000001" }, at);
    expect(store.fact(rule)).toMatchObject({ kind: "rule", keywords: ["imphnen", "malas ngoding"], taughtBy: "200000000000000001", taughtAs: "trusted" });
    expect(store.fact(fact)).toMatchObject({ kind: "fact", keywords: [], taughtBy: undefined, taughtAs: undefined });
    store.close();
  });
});
