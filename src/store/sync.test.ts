import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { applyEdit, rememberFact } from "../chat/facts.ts";
import { MIGRATIONS, openStore, toSiteFact } from "./store.ts";
import { OUTBOX_LIMIT } from "./sync.ts";

const AT = Date.parse("2026-11-24T10:00:00Z");
const BOT = "100000000000000001";
const STAFF = { kind: "staff" as const, discordId: "200000000000000009" };

describe("the sync's store (#129)", () => {
  it("gives the facts kept before the migration a ref each", () => {
    const db = new DatabaseSync(":memory:");
    for (const migration of MIGRATIONS.slice(0, 7)) db.exec(migration);
    db.exec("INSERT INTO community_facts (text, topic, source, created_at, last_used_at) VALUES ('Satu.', 'a', 'member', 0, 0), ('Dua.', 'a', 'member', 0, 0)");
    db.exec(MIGRATIONS[7] ?? "");
    const refs = (db.prepare("SELECT ref FROM community_facts").all() as { ref: string }[]).map((row) => row.ref);
    expect(refs).toHaveLength(2);
    for (const ref of refs) expect(ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(refs).size).toBe(2);
  });

  it("queues nothing until syncing starts, nor a change without who made it", () => {
    const store = openStore(":memory:");
    store.addFact({ text: "Satu.", topic: "a", source: "member" }, AT, STAFF);
    store.sync.startSyncing();
    store.addFact({ text: "Dua.", topic: "a", source: "member" }, AT);
    expect(store.sync.outboxSize()).toBe(0);
  });

  it("queues creates, updates, pins, deletes and touches, in order, in the site's shape", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    const id = store.addFact({ text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member" }, AT, { kind: "chat", discordId: null });
    const ref = store.fact(id)?.ref;
    store.updateFact(id, { text: "Ngumpul tiap Sabtu.", topic: "kebiasaan", source: "staff" }, AT + 1, STAFF);
    store.pinFact(id, true, STAFF);
    store.touchFacts([id], AT + 2);
    store.forgetFact(id, STAFF);
    const changes = store.sync.outbox("fact", 10).map((queued) => queued.change);
    expect(changes.map((change) => change.op)).toEqual(["create", "update", "update", "touch", "delete"]);
    expect(changes[0]).toEqual({
      op: "create",
      ref,
      siteId: null,
      fact: { kind: "fact", text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member", teacherId: null, triggers: [], pinned: false, createdAt: AT, lastUsedAt: AT },
      by: { kind: "chat", discordId: null },
    });
    expect(changes[2]).toMatchObject({ fact: { source: "staff", pinned: true }, by: STAFF });
    expect(changes[3]).toEqual({ op: "touch", ref, siteId: null, lastUsedAt: AT + 2 });
    // Not on the site yet: the bot's own create is the base.
    expect(changes[1]).toMatchObject({ op: "update", baseVersion: null });
    expect(changes[4]).toEqual({ op: "delete", ref, siteId: null, baseVersion: null, reason: "removed", by: STAFF });
    store.sync.dropOutbox(store.sync.outbox("fact", 2).map((queued) => queued.id));
    expect(store.sync.outboxSize()).toBe(3);
  });

  it("queues expiry and making room as Gogo's, with the site's version", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    const old = store.addFact({ text: "Lama.", topic: "a", source: "member" }, AT);
    store.setFactSite(old, "k1", 7);
    store.addFact({ text: "Baru.", topic: "a", source: "member" }, AT + 10);
    expect(store.purgeFacts(AT + 5)).toBe(1);
    expect(store.dropStalestFact()).toBe(true);
    const changes = store.sync.outbox("fact", 10).map((queued) => queued.change);
    expect(changes).toEqual([
      { op: "delete", ref: expect.any(String) as string, siteId: "k1", baseVersion: 7, reason: "expired", by: { kind: "gogo", discordId: null } },
      { op: "delete", ref: expect.any(String) as string, siteId: null, baseVersion: null, reason: "full", by: { kind: "gogo", discordId: null } },
    ]);
  });

  it("names a rule's teacher as the site does, and the chat for a member's fact", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    applyEdit(store, { action: "save", text: "Ngumpul tiap Jumat.", topic: "kebiasaan" }, { botId: BOT, now: AT });
    applyEdit(
      store,
      { action: "save", kind: "rule", text: "Kalau ada yang nyebut imphnen, ledek dia sebagai member IMPHNEN.", topic: "candaan", keywords: ["imphnen"] },
      { botId: BOT, now: AT, teacher: { id: "300000000000000001", as: "trusted" } },
    );
    rememberFact(store, { text: "Maskot server ini bebek.", topic: "maskot", source: "staff" }, BOT, AT, { by: STAFF });
    const [fact, rule, staff] = store.sync.outbox("fact", 10).map((queued) => queued.change);
    expect(fact).toMatchObject({ op: "create", fact: { source: "member", teacherId: null }, by: { kind: "chat", discordId: null } });
    expect(rule).toMatchObject({ op: "create", fact: { kind: "rule", source: "trusted", teacherId: "300000000000000001", triggers: ["imphnen"] }, by: { kind: "teacher", discordId: "300000000000000001" } });
    expect(staff).toMatchObject({ fact: { source: "staff" }, by: STAFF });
  });

  it("queues teachers allowed and removed, a leaver as Gogo's, with the site's version of each", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    store.putSiteTeacher("300000000000000002", null, AT, 4);
    store.addTeacher("300000000000000001", "200000000000000009", AT, "Raka");
    store.removeTeacher("300000000000000002", null, "left");
    expect(store.sync.outbox("teacher", 10).map((queued) => queued.change)).toEqual([
      { op: "allow", discordId: "300000000000000001", name: "Raka", by: "200000000000000009", baseVersion: 0 },
      { op: "remove", discordId: "300000000000000002", by: null, reason: "left", baseVersion: 4 },
    ]);
  });

  it("keeps one change per teacher waiting, on the version the first was made on", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    store.putSiteTeacher("300000000000000001", null, AT, 3);
    // Removed, then allowed again, before a push: one allow, on version 3.
    store.removeTeacher("300000000000000001", "200000000000000009");
    store.addTeacher("300000000000000001", "200000000000000009", AT, "Raka");
    // Allowed, then removed: one remove, never an allow that brings them back.
    store.addTeacher("300000000000000002", "200000000000000009", AT);
    store.removeTeacher("300000000000000002", "200000000000000009");
    expect(store.sync.outbox("teacher", 10).map((queued) => queued.change)).toEqual([
      { op: "allow", discordId: "300000000000000001", name: "Raka", by: "200000000000000009", baseVersion: 3 },
      { op: "remove", discordId: "300000000000000002", by: "200000000000000009", baseVersion: 0 },
    ]);
    // One in flight stays as it was; a change meanwhile waits after it.
    store.removeTeacher("300000000000000001", "200000000000000009");
    expect(store.sync.outbox("teacher", 10).map((queued) => queued.change.op)).toEqual(["allow", "remove", "remove"]);
  });

  it("remembers a removed teacher's version for the next allow", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    store.putSiteTeacher("300000000000000001", null, AT, 3);
    store.removeSiteTeacher("300000000000000001", 8);
    store.addTeacher("300000000000000001", "200000000000000009", AT);
    expect(store.sync.outbox("teacher", 10)[0]?.change).toMatchObject({ op: "allow", baseVersion: 8 });
    // A version never goes back.
    store.sync.setTeacherVersion("300000000000000001", 5);
    expect(store.sync.teacherVersion("300000000000000001")).toBe(8);
  });

  it("takes an update's and a delete's base version when queued, so a newer page edit wins", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    const id = store.putSiteFact({ kind: "fact", text: "Dari halaman.", topic: "a", source: "member", pinned: false, createdAt: AT, lastUsedAt: AT, siteId: "k1", siteVersion: 3, ref: null });
    store.updateFact(id, { text: "Diubah chat.", topic: "a", source: "member" }, AT, { kind: "chat", discordId: null });
    // Staff's newer edit arrives before the push.
    store.putSiteFact({ kind: "fact", text: "Diubah pengurus.", topic: "a", source: "member", pinned: false, createdAt: AT, lastUsedAt: AT, siteId: "k1", siteVersion: 9, ref: null });
    store.forgetFact(id, STAFF);
    expect(store.sync.outbox("fact", 10).map((queued) => queued.change)).toEqual([
      expect.objectContaining({ op: "update", siteId: "k1", baseVersion: 3 }),
      expect.objectContaining({ op: "delete", siteId: "k1", baseVersion: 9 }),
    ]);
  });

  it("keeps one touch per fact waiting, the latest, and caps the outbox", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    const one = store.addFact({ text: "Satu.", topic: "a", source: "member" }, AT, STAFF);
    const two = store.addFact({ text: "Dua.", topic: "a", source: "member" }, AT, STAFF);
    for (let minute = 1; minute <= 50; minute++) store.touchFacts([one, two], AT + minute);
    store.touchFacts([one], AT + 10);
    expect(store.sync.outbox("fact", 10).map(({ change }) => (change.op === "touch" ? change.lastUsedAt : change.op))).toEqual(["create", "create", AT + 50, AT + 50]);
    // The touch read for a push is in flight: a later one waits after it.
    store.touchFacts([one], AT + 60);
    expect(store.sync.outboxSize()).toBe(5);
    store.sync.dropOutbox([]);
    store.touchFacts([one], AT + 70);
    expect(store.sync.outboxSize()).toBe(5);
    for (let each = 0; each < OUTBOX_LIMIT; each++) store.sync.queueTeacher({ op: "allow", discordId: String(400000000000000000n + BigInt(each)), name: null, by: BOT, baseVersion: 0 });
    expect(store.sync.outboxSize()).toBe(OUTBOX_LIMIT);
    expect(store.sync.overflowed()).toBe(5);
    expect(store.sync.overflowed()).toBe(0);
    expect(store.sync.outbox("fact", 10)).toEqual([]);
  });

  it("keeps the site's facts and teachers without queuing them back, and resets to the site's set", () => {
    const store = openStore(":memory:");
    store.sync.startSyncing();
    const site = { kind: "fact" as const, text: "Dari halaman.", topic: "a", source: "staff" as const, pinned: true, createdAt: AT, lastUsedAt: AT };
    const fromPage = store.putSiteFact({ ...site, siteId: "k1", siteVersion: 3, ref: null });
    expect(store.fact(fromPage)).toMatchObject({ siteId: "k1", siteVersion: 3, pinned: true, source: "staff" });
    expect(store.putSiteFact({ ...site, text: "Diubah di halaman.", siteId: "k1", siteVersion: 4, ref: null })).toBe(fromPage);
    const local = store.addFact({ text: "Belum terkirim.", topic: "a", source: "member" }, AT);
    const ref = store.fact(local)?.ref ?? "";
    expect(store.putSiteFact({ ...site, siteId: "k2", siteVersion: 5, ref })).toBe(local);
    store.putSiteTeacher("300000000000000001", "200000000000000009", AT, 2);
    expect(store.sync.outboxSize()).toBe(0);
    const unpushed = store.addFact({ text: "Masih lokal.", topic: "a", source: "member" }, AT);
    expect(store.keepSiteFacts(new Set(["k2"]))).toBe(1);
    expect(store.facts().map((fact) => fact.id).sort()).toEqual([local, unpushed].sort());
    expect(store.removeSiteFact({ ref })).toBe(true);
    expect(store.keepSiteTeachers(new Set())).toBe(1);
    expect(store.teachers()).toEqual([]);
  });

  it("maps a rule's trust to the site's source", () => {
    const store = openStore(":memory:");
    const id = store.addFact({ text: "Ledek imphnen.", topic: "candaan", source: "member", kind: "rule", keywords: ["imphnen"], taughtAs: "staff" }, AT);
    const rule = store.fact(id);
    expect(rule && toSiteFact(rule)).toMatchObject({ kind: "rule", source: "staff", teacherId: null, triggers: ["imphnen"] });
  });

  it("adds up a day's counts per channel, and forgets old days", () => {
    const store = openStore(":memory:");
    store.sync.countActivity("2026-11-24", "333", { answers: 1, requests: 2, costMicroUsd: 120.4 });
    store.sync.countActivity("2026-11-24", "333", { requests: 1, learned: 1 });
    store.sync.countActivity("2026-11-24", "dm", { answers: 1 });
    store.sync.countActivity("2026-11-10", "333", { answers: 9 });
    expect(store.sync.activity(["2026-11-24"])).toEqual([
      { day: "2026-11-24", channelId: "333", answers: 1, chimeIns: 0, reactions: 0, requests: 3, limited: 0, learned: 1, costMicroUsd: 120 },
      { day: "2026-11-24", channelId: "dm", answers: 1, chimeIns: 0, reactions: 0, requests: 0, limited: 0, learned: 0, costMicroUsd: 0 },
    ]);
    expect(store.sync.purgeActivity("2026-11-17")).toBe(1);
    store.sync.setSyncState("version", "12");
    expect(store.sync.syncState("version")).toBe("12");
  });
});
