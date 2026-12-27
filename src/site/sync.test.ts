import { describe, expect, it, vi } from "vitest";
import { applyEdit } from "../chat/facts.ts";
import { createLogger } from "../log.ts";
import { openStore } from "../store/store.ts";
import { SiteApiError } from "./api.ts";
import { OUTBOX_LIMIT } from "../store/sync.ts";
import { SYNC_INTERVAL_MS, SYNC_STATE, createSyncLoop } from "./sync.ts";
import { fakeGogoSite } from "./test-gogo.ts";

const AT = Date.parse("2026-11-24T10:00:00Z");
const BOT = "100000000000000001";
const STAFF = { kind: "staff" as const, discordId: "200000000000000009" };
const learn = (store: ReturnType<typeof openStore>, text: string) => applyEdit(store, { action: "save", text, topic: "kebiasaan" }, { botId: BOT, now: AT });

function setup() {
  const store = openStore(":memory:");
  const fake = fakeGogoSite();
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
  const loop = createSyncLoop({ store, site: fake.site, log, now: () => AT, teacherName: (id) => (id === "300000000000000001" ? "Raka" : null) });
  store.sync.startSyncing();
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { store, fake, loop, entries };
}

describe("the website sync loop (#129)", () => {
  it("imports every fact and teacher once, with refs and names, then pulls", async () => {
    const { store, fake, loop } = setup();
    const id = store.addFact({ text: "Maskot server ini bebek.", topic: "maskot", source: "staff" }, AT);
    store.pinFact(id, true);
    store.addTeacher("300000000000000001", "200000000000000009", AT);
    expect(await loop.round()).toBe(true);
    const imported = fake.calls.find((call) => call.endpoint === "import")?.body as { facts: { ref: string }[]; teachers: { name: string | null }[] };
    expect(imported.facts).toEqual([{ ref: store.fact(id)?.ref, fact: expect.objectContaining({ source: "staff", pinned: true }) as unknown }]);
    expect(imported.teachers).toEqual([{ discordId: "300000000000000001", name: "Raka", allowedAt: AT, by: "200000000000000009" }]);
    expect(store.fact(id)?.siteId).toBe([...fake.facts.keys()][0]);
    expect(store.sync.syncState(SYNC_STATE.imported)).toBe("true");
    // The queued allow pushes too, and changes nothing.
    await loop.round();
    expect(fake.calls.filter((call) => call.endpoint === "import")).toHaveLength(1);
    expect(fake.facts.size).toBe(1);
  });

  it("takes an import done before, its answer lost, and matches the facts by ref", async () => {
    const { store, fake, loop } = setup();
    const id = store.addFact({ text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member" }, AT);
    await fake.site.import({ facts: [{ ref: store.fact(id)?.ref ?? "", fact: { kind: "fact", text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member", teacherId: null, triggers: [], pinned: false, createdAt: AT, lastUsedAt: AT } }], teachers: [] });
    expect(await loop.round()).toBe(true);
    expect(store.fact(id)?.siteId).toBe([...fake.facts.keys()][0]);
    expect(store.facts()).toHaveLength(1);
  });

  it("keeps a fact learned while the site is down, and sends it once it's back, once", async () => {
    const { store, fake, loop, entries } = setup();
    await loop.round();
    fake.goDown();
    learn(store, "Ngumpul tiap Jumat malam di voice.");
    expect(await loop.round()).toBe(false);
    expect(store.sync.outboxSize()).toBe(1);
    expect(entries().some((entry) => entry.msg === "site sync could not reach the site")).toBe(true);
    fake.comeBack();
    expect(await loop.round()).toBe(true);
    await loop.round();
    expect([...fake.facts.values()]).toEqual([expect.objectContaining({ text: "Ngumpul tiap Jumat malam di voice.", source: "member" })]);
    expect(store.sync.outboxSize()).toBe(0);
    expect(store.facts()[0]?.siteId).toBe([...fake.facts.keys()][0]);
  });

  it("brings staff's edits and deletes on the page to Gogo, and a fact added there", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    const [siteId] = [...fake.facts.keys()];
    fake.page.edit(siteId ?? "", { text: "Ngumpul tiap Sabtu.", source: "staff" });
    const added = fake.page.add({ kind: "rule", text: "Kalau ada yang nyebut imphnen, ledek dia.", topic: "candaan", source: "staff", teacherId: null, triggers: ["imphnen"], pinned: true, createdAt: AT, lastUsedAt: AT });
    await loop.round();
    expect(store.factBySiteId(siteId ?? "")).toMatchObject({ text: "Ngumpul tiap Sabtu.", source: "staff" });
    expect(store.factBySiteId(added.id)).toMatchObject({ kind: "rule", source: "member", taughtAs: "staff", taughtBy: undefined, keywords: ["imphnen"], pinned: true });
    fake.page.delete(siteId ?? "");
    await loop.round();
    expect(store.factBySiteId(siteId ?? "")).toBeUndefined();
    // Pulling its own changes back queues nothing.
    expect(store.sync.outboxSize()).toBe(0);
  });

  it("lets staff's newer edit win over a stale local change", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    const local = store.facts()[0];
    const [siteId] = [...fake.facts.keys()];
    fake.page.edit(siteId ?? "", { text: "Ngumpul tiap Minggu." });
    applyEdit(store, { action: "update", id: local?.id ?? 0, text: "Ngumpul tiap Senin." }, { botId: BOT, now: AT });
    await loop.round();
    expect(store.factBySiteId(siteId ?? "")?.text).toBe("Ngumpul tiap Minggu.");
  });

  it("drops locally what the site refuses to create, and puts back what it refuses to change", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    // A chat can't keep staff's fact.
    store.addFact({ text: "Dari pengurus.", topic: "a", source: "staff" }, AT, { kind: "chat", discordId: null });
    await loop.round();
    expect(store.facts()).toEqual([]);
    const page = fake.page.add({ kind: "fact", text: "Dari halaman.", topic: "a", source: "staff", teacherId: null, triggers: [], pinned: false, createdAt: AT, lastUsedAt: AT });
    await loop.round();
    const local = store.factBySiteId(page.id);
    store.updateFact(local?.id ?? 0, { text: "Diubah chat.", topic: "a", source: "staff" }, AT, { kind: "chat", discordId: null });
    await loop.round();
    expect(store.factBySiteId(page.id)?.text).toBe("Dari halaman.");
  });

  it("allows and removes teachers both ways, and the page's change wins", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    store.addTeacher("300000000000000001", "200000000000000009", AT, "Raka");
    await loop.round();
    expect(fake.teachers.get("300000000000000001")).toMatchObject({ name: "Raka" });
    expect(store.teachers()).toEqual([expect.objectContaining({ userId: "300000000000000001", siteVersion: expect.any(Number) as number })]);
    fake.page.allow("300000000000000002");
    fake.page.remove("300000000000000001");
    await loop.round();
    expect(store.teachers().map((teacher) => teacher.userId)).toEqual(["300000000000000002"]);
    // A leaver the sweep removed, which an owner meanwhile re-allowed on the page: the page wins.
    store.removeTeacher("300000000000000002", null, "left");
    fake.page.allow("300000000000000002");
    await loop.round();
    expect(store.isTeacher("300000000000000002")).toBe(true);
  });

  it("keeps Gogo's memory when the site's store changed, and imports it into a new one", async () => {
    const { store, fake, loop, entries } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    store.addTeacher("300000000000000001", "200000000000000009", AT, "Raka");
    await loop.round();
    fake.restore({ empty: true });
    learn(store, "Ngumpul tiap Sabtu juga.");
    expect(await loop.round()).toBe(true);
    expect(entries().some((entry) => entry.msg === "site sync found another store on the site, and imports Gogo's memory again")).toBe(true);
    expect(store.facts().map((fact) => fact.text)).toEqual(["Ngumpul tiap Jumat.", "Ngumpul tiap Sabtu juga."]);
    expect([...fake.facts.values()].map((fact) => fact.text).sort()).toEqual(["Ngumpul tiap Jumat.", "Ngumpul tiap Sabtu juga."]);
    expect(store.facts().every((fact) => fact.siteId !== undefined && fake.facts.has(fact.siteId))).toBe(true);
    expect(fake.teachers.has("300000000000000001")).toBe(true);
    expect(store.sync.syncState(SYNC_STATE.storeId)).toBe("store-2");
    expect(fake.calls.filter((call) => call.endpoint === "import")).toHaveLength(2);
  });

  it("keeps Gogo's memory when the site is a restored backup, and sends what the backup lacks", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    learn(store, "Ngumpul tiap Sabtu juga.");
    // The backup was made before the second fact reached it.
    fake.restore();
    expect(await loop.round()).toBe(true);
    expect(store.facts().map((fact) => fact.text)).toEqual(["Ngumpul tiap Jumat.", "Ngumpul tiap Sabtu juga."]);
    expect([...fake.facts.values()].map((fact) => fact.text)).toEqual(["Ngumpul tiap Jumat.", "Ngumpul tiap Sabtu juga."]);
    expect(store.sync.outboxSize()).toBe(0);
  });

  it("checks the store before taking a push's results", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    const before = store.facts()[0];
    fake.restore({ empty: true });
    fake.page.add({ kind: "fact", text: "Lain.", topic: "a", source: "staff", teacherId: null, triggers: [], pinned: false, createdAt: AT, lastUsedAt: AT });
    applyEdit(store, { action: "update", id: before?.id ?? 0, text: "Ngumpul tiap Senin." }, { botId: BOT, now: AT });
    await loop.round();
    // The update named the old store's id, which here is another fact: it went in by import, not as an update.
    expect([...fake.facts.values()].map((fact) => fact.text).sort()).toEqual(["Lain.", "Ngumpul tiap Senin."]);
  });

  it("pushes a new teacher's allow before their first rule", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    store.addTeacher("300000000000000001", "200000000000000009", AT, "Raka");
    applyEdit(
      store,
      { action: "save", kind: "rule", text: "Kalau ada yang nyebut imphnen, ledek dia.", topic: "candaan", keywords: ["imphnen"] },
      { botId: BOT, now: AT, teacher: { id: "300000000000000001", as: "trusted" } },
    );
    await loop.round();
    expect(fake.calls.filter((call) => call.endpoint === "teachers" || call.endpoint === "facts").map((call) => call.endpoint)).toEqual(["teachers", "facts"]);
    expect([...fake.facts.values()]).toEqual([expect.objectContaining({ kind: "rule", source: "trusted", teacherId: "300000000000000001" })]);
    expect(store.facts()).toHaveLength(1);
  });

  it("never brings back a teacher allowed and removed before a push, and keeps one re-allowed", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    store.addTeacher("300000000000000001", "200000000000000009", AT);
    store.removeTeacher("300000000000000001", "200000000000000009");
    await loop.round();
    expect(store.isTeacher("300000000000000001")).toBe(false);
    expect(fake.teachers.has("300000000000000001")).toBe(false);
    // Removed on the page, then allowed again here.
    store.addTeacher("300000000000000002", "200000000000000009", AT);
    await loop.round();
    fake.page.remove("300000000000000002");
    await loop.round();
    expect(store.isTeacher("300000000000000002")).toBe(false);
    store.addTeacher("300000000000000002", "200000000000000009", AT);
    await loop.round();
    expect(store.isTeacher("300000000000000002")).toBe(true);
    expect(fake.teachers.has("300000000000000002")).toBe(true);
    // Allowed while the allow before it was in flight, then removed: the remove lands on the allow's version.
    fake.before("teachers", () => store.removeTeacher("300000000000000002", "200000000000000009"));
    store.removeTeacher("300000000000000002", "200000000000000009");
    store.addTeacher("300000000000000002", "200000000000000009", AT);
    await loop.round();
    expect(store.isTeacher("300000000000000002")).toBe(false);
    expect(fake.teachers.has("300000000000000002")).toBe(false);
  });

  it("never brings back a fact forgotten while its create's answer was lost", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    learn(store, "Ngumpul tiap Jumat.");
    fake.loseAnswer("facts");
    expect(await loop.round()).toBe(false);
    expect(fake.facts.size).toBe(1);
    store.forgetFact(store.facts()[0]?.id ?? 0, STAFF);
    await loop.round();
    await loop.round();
    expect(fake.facts.size).toBe(0);
    expect(store.facts()).toEqual([]);
    // Forgotten after its create went in a push before.
    learn(store, "Ngumpul tiap Sabtu.");
    fake.before("changes", () => store.forgetFact(store.facts()[0]?.id ?? 0, STAFF));
    await loop.round();
    await loop.round();
    expect(fake.facts.size).toBe(0);
    expect(store.facts()).toEqual([]);
  });

  it("lets staff's edit win over a chat edit made before it, even when pulled first", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    const local = store.facts()[0];
    const [siteId] = [...fake.facts.keys()];
    // The chat edits while the pull runs, which brings staff's newer edit.
    fake.before("changes", () => {
      applyEdit(store, { action: "update", id: local?.id ?? 0, text: "Ngumpul tiap Senin." }, { botId: BOT, now: AT });
      fake.page.edit(siteId ?? "", { text: "Ngumpul tiap Minggu." });
    });
    await loop.round();
    await loop.round();
    expect(fake.facts.get(siteId ?? "")?.text).toBe("Ngumpul tiap Minggu.");
    expect(store.factBySiteId(siteId ?? "")?.text).toBe("Ngumpul tiap Minggu.");
  });

  it("lands the chat's own edits one after another, even one made while the other was in flight", async () => {
    const { store, fake, loop } = setup();
    learn(store, "Ngumpul tiap Jumat.");
    await loop.round();
    const local = store.facts()[0];
    applyEdit(store, { action: "update", id: local?.id ?? 0, text: "Ngumpul tiap Sabtu." }, { botId: BOT, now: AT });
    fake.before("facts", () => applyEdit(store, { action: "update", id: local?.id ?? 0, text: "Ngumpul tiap Minggu." }, { botId: BOT, now: AT }));
    await loop.round();
    await loop.round();
    expect([...fake.facts.values()].map((fact) => fact.text)).toEqual(["Ngumpul tiap Minggu."]);
    expect(store.facts()[0]?.text).toBe("Ngumpul tiap Minggu.");
  });

  it("keeps the outbox on a malformed answer, and the next push lands once", async () => {
    const { store, fake, loop, entries } = setup();
    await loop.round();
    learn(store, "Ngumpul tiap Jumat.");
    fake.malformAnswer("facts");
    expect(await loop.round()).toBe(false);
    expect(store.sync.outboxSize()).toBe(1);
    expect(entries().some((entry) => entry.msg === "site sync needs someone to look" && entry.kind === "invalid")).toBe(true);
    expect(await loop.round()).toBe(true);
    expect(fake.facts.size).toBe(1);
    expect(store.facts()[0]?.siteId).toBe([...fake.facts.keys()][0]);
  });

  it("sends facts and teachers kept while the sync was off, as who may add them, and counts staff's", async () => {
    const { store, fake, loop, entries } = setup();
    await loop.round();
    // Kept without queuing, as with the sync off.
    store.addFact({ text: "Ngumpul tiap Jumat.", topic: "kebiasaan", source: "member" }, AT);
    store.addFact({ text: "Maskot bebek.", topic: "maskot", source: "staff" }, AT);
    const teacher = "300000000000000001";
    store.putSiteTeacher(teacher, null, AT, 1);
    store.addFact({ text: "Ledek yang nyebut imphnen.", topic: "candaan", source: "member", kind: "rule", keywords: ["imphnen"], taughtBy: teacher, taughtAs: "trusted" }, AT);
    fake.page.allow(teacher);
    const lines: string[] = [];
    const restarted = createSyncLoop({ store, site: fake.site, log: createLogger({ level: "debug", write: (line) => lines.push(line) }), now: () => AT });
    await restarted.round();
    expect([...fake.facts.values()].map((fact) => [fact.text, fact.source]).sort()).toEqual([
      ["Ledek yang nyebut imphnen.", "trusted"],
      ["Ngumpul tiap Jumat.", "member"],
    ]);
    expect(entries().some((entry) => entry.msg === "site sync can't send staff's facts kept while it was off; add them again on the page")).toBe(false);
    expect(store.facts().filter((fact) => fact.siteId === undefined).map((fact) => fact.text)).toEqual(["Maskot bebek."]);
    expect(store.sync.outboxSize()).toBe(0);
    // Only on start: another round sends nothing again.
    await restarted.round();
    expect(fake.calls.filter((call) => call.endpoint === "facts")).toHaveLength(1);
    expect(lines.filter((line) => line.includes("site sync can't send staff's facts kept while it was off"))).toHaveLength(1);
  });

  it("drops the oldest changes past the outbox's limit, warns once, and sends the facts again", async () => {
    const { store, fake, loop, entries } = setup();
    await loop.round();
    fake.goDown();
    learn(store, "Ngumpul tiap Jumat.");
    for (let each = 0; each < OUTBOX_LIMIT; each++) store.sync.queueFact({ op: "touch", ref: `ref-${each}`, siteId: null, lastUsedAt: AT });
    await loop.round();
    await loop.round();
    expect(entries().filter((entry) => entry.msg === "site sync outbox was full, and dropped the oldest changes")).toHaveLength(1);
    fake.comeBack();
    expect(await loop.round()).toBe(true);
    expect([...fake.facts.values()].map((fact) => fact.text)).toEqual(["Ngumpul tiap Jumat."]);
    expect(store.sync.outboxSize()).toBe(0);
  });

  it("keeps the pulled channel settings only while staff configured them", async () => {
    const { store, fake, loop } = setup();
    await loop.round();
    expect(loop.channels()).toBeUndefined();
    fake.page.channel({ id: "333", reads: true, chimes: false, liveliness: "quiet", paused: false, pausedUntil: null });
    await loop.round();
    expect(loop.channels()?.get("333")).toMatchObject({ reads: true, chimes: false, liveliness: "quiet" });
    // A restart while the site is down keeps them.
    const again = createSyncLoop({ store, site: fake.site, log: createLogger({ write: () => undefined }) });
    expect(again.channels()?.get("333")).toMatchObject({ reads: true });
    fake.page.resetChannels();
    await loop.round();
    expect(loop.channels()).toBeUndefined();
  });

  it("logs a failure that needs a person once, and backs off", async () => {
    const { fake, loop, entries } = setup();
    fake.goDown(new SiteApiError("unauthorized", "/bot/v1/gogo/import", "answered 401", { status: 401 }));
    await loop.round();
    await loop.round();
    expect(entries().filter((entry) => entry.msg === "site sync needs someone to look")).toHaveLength(1);
    expect(JSON.stringify(entries())).not.toContain("Bearer");
    fake.comeBack();
    expect(await loop.round()).toBe(true);
    expect(entries().some((entry) => entry.msg === "site sync works again")).toBe(true);
    expect(SYNC_INTERVAL_MS).toBe(60_000);
  });

  it("stops only once the round in flight has settled, keeping its change and logging no failure (#302)", async () => {
    const { store, fake, loop, entries } = setup();
    await loop.round();
    learn(store, "Ngumpul tiap Jumat.");
    const { promise, reject } = Promise.withResolvers<never>();
    const push = vi.spyOn(fake.site, "pushFacts").mockReturnValueOnce(promise);
    const round = loop.round();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    const ended = vi.fn();
    const stopping = Promise.resolve(loop.stop()).then(ended);
    await new Promise(setImmediate);
    expect(ended).not.toHaveBeenCalled();
    reject(new SiteApiError("stopped", "/bot/v1/gogo/facts", "was given up on"));
    await stopping;
    expect(store.sync.outboxSize()).toBe(1);
    // As the bot does next.
    store.close();
    expect(await round).toBe(false);
    expect(entries().filter(({ level }) => level === "warn" || level === "error")).toEqual([]);
  });

  it("sends nothing of members' notes, and never who told a learned fact", async () => {
    const { store, fake, loop } = setup();
    store.saveNote("400000000000000001", "Track Web, lagi bikin portofolio.", AT);
    learn(store, "Ngumpul tiap Jumat.");
    store.addFact({ text: "Maskot bebek.", topic: "maskot", source: "staff" }, AT, STAFF);
    await loop.round();
    const sent = JSON.stringify(fake.calls);
    expect(sent).not.toContain("portofolio");
    expect(sent).not.toContain("400000000000000001");
    expect(sent).toContain('"kind":"chat","discordId":null');
  });
});
