import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, StoreError, defaultStoreFile, openStore, type Announcement } from "./store.ts";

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

  it("keeps everything across a restart without applying migrations again", async () => {
    const file = await tempFile();
    const first = openStore(file);
    first.saveAnnouncement(POSTED);
    first.setCursor("changes", 42);
    first.close();

    const second = openStore(file);
    expect(second.announcement("task", "task-1")?.messageId).toBe(POSTED.messageId);
    expect(second.cursor("changes")).toBe(42);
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
