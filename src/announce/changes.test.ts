import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageFlags, RESTJSONErrorCodes, type Client } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import { SiteApiError, type SiteChanges, type SiteEvent, type SiteTask } from "../site/api.ts";
import { EXAMPLE, SERVER_TIME, fakeSiteApi } from "../site/test-examples.ts";
import { EVERY_CHANNEL, openStore, type Store } from "../store/store.ts";
import { eventCard, taskCard } from "./cards.ts";
import { CHANGES_CURSOR, pollChanges, type AnnounceTargets } from "./changes.ts";
import { TIMELINE_BASELINE, TIMELINE_COOLDOWN_MS, TIMELINE_DUE, scheduleFingerprint, timelineKey, timelineMessage, timelinePostedKey } from "./timeline.ts";

const EVENTS = "300000000000000001";
const TASKS = "300000000000000002";
const COHORT = "300000000000000003";
const ROLE = "400000000000000001";
/** After the first poll's cursor, so published "since the last poll". */
const LATER = SERVER_TIME + 60_000;
const NO_PINGS = { parse: [] };

const task = (overrides: Partial<SiteTask> = {}): SiteTask => ({ ...EXAMPLE.task, cohort: null, publishedAt: LATER, updatedAt: LATER, ...overrides });
/** A real event, with a page or registration of its own; the examples' event is a milestone. */
const event = (overrides: Partial<SiteEvent> = {}): SiteEvent => ({ ...EXAMPLE.event, kind: "event", updatedAt: LATER, ...overrides });
const milestone = (overrides: Partial<SiteEvent> = {}): SiteEvent => ({ ...EXAMPLE.event, kind: "milestone", updatedAt: LATER, ...overrides });

function fakeChannel(id: string) {
  let sent = 0;
  return {
    id,
    isTextBased: () => true,
    isSendable: () => true,
    send: vi.fn<(options: unknown) => Promise<{ id: string; url: string }>>(async () => {
      sent++;
      return { id: `${id}-${sent}`, url: `https://discord.com/channels/1/${id}/${sent}` };
    }),
    messages: { edit: vi.fn<(messageId: string, options: unknown) => Promise<object>>(async () => ({})) },
  };
}

function setup(options: { config?: Partial<AnnounceTargets>; store?: Store } = {}) {
  const lines: string[] = [];
  const log = createLogger({ level: "debug", write: (line) => lines.push(line) });
  const channels = new Map([EVENTS, TASKS, COHORT].map((id) => [id, fakeChannel(id)]));
  const client = { channels: { fetch: vi.fn(async (id: string) => channels.get(id) ?? null) } };
  const siteApi = fakeSiteApi();
  const store = options.store ?? openStore(":memory:");
  const config = { eventsChannelId: EVENTS, tasksChannelId: TASKS, eventsPingRoleId: undefined, tasksPingRoleId: undefined, ...options.config };
  let polls = 0;
  let time = SERVER_TIME;

  /** One poll, with the site answering these changes; each poll's `next` is five minutes on. */
  const poll = (changes: Partial<SiteChanges> = {}) => {
    const next = SERVER_TIME - 10_000 + polls++ * 300_000;
    siteApi.changes.mockImplementationOnce(async (since) => ({ since, next, tasks: [], events: [], serverTime: next + 10_000, ...changes }));
    return pollChanges({ client: client as unknown as Client<true>, siteApi, store, config, log, now: () => time });
  };
  const pause = (scope: string) => store.pause({ scope, pausedBy: "200000000000000001", pausedAt: time });
  const channel = (id: string) => channels.get(id) ?? fakeChannel(id);
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const messages = (level: string) => entries().filter((entry) => entry.level === level).map((entry) => entry.msg);
  return { poll, pause, channel, siteApi, store, entries, messages, at: (ms: number) => (time = ms) };
}

/** Past the first poll, which only sets the cursor. */
async function started(options?: Parameters<typeof setup>[0]) {
  const bot = setup(options);
  await bot.poll();
  return bot;
}

describe("pollChanges", () => {
  it("starts from now: the first poll only sets the cursor", async () => {
    const { poll, channel, store, siteApi } = setup();
    await poll({ tasks: [task()], events: [event()] });
    expect(siteApi.changes).toHaveBeenCalledWith(SERVER_TIME);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME - 10_000);
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
  });

  it("posts a new event in the events channel, and moves the cursor on", async () => {
    const { poll, channel, store, siteApi } = await started();
    await poll({ events: [event()] });
    expect(siteApi.changes).toHaveBeenLastCalledWith(SERVER_TIME - 10_000);
    expect(channel(EVENTS).send).toHaveBeenCalledWith({
      embeds: [
        {
          title: "Final daring",
          url: EXAMPLE.event.url,
          color: COLORS.blue,
          description: "Tech League · Minggu, 17 Januari 2027\nMinggu, tiga cabang bersamaan.",
          footer: { text: "Tanggal dalam WIB" },
        },
      ],
      allowedMentions: NO_PINGS,
    });
    expect(store.announcement("event", EXAMPLE.event.id)).toMatchObject({ channelId: EVENTS, messageId: `${EVENTS}-1`, updatedAt: LATER });
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 290_000);
  });

  it("posts a new task in the tasks channel", async () => {
    const { poll, channel } = await started();
    await poll({ tasks: [task()] });
    expect(channel(TASKS).send).toHaveBeenCalledWith({
      embeds: [
        {
          title: "Wireframe halaman utama",
          url: EXAMPLE.task.url,
          color: COLORS.green,
          description: "Tenggat Selasa, 1 Desember 2026, 23.59 WIB",
        },
      ],
      allowedMentions: NO_PINGS,
    });
  });

  it("posts a cohort task in its cohort's channel, or in the tasks channel when it has none", async () => {
    const { poll, channel, siteApi } = await started();
    siteApi.cohorts.mockResolvedValue({ cohorts: [{ ...EXAMPLE.cohort, discordChannelId: COHORT }], serverTime: SERVER_TIME });
    const own = task({ id: "own", cohort: { id: EXAMPLE.cohort.id, name: "GDGoC Catalyst 2026/27", roles: [] } });
    const other = task({ id: "other", cohort: { id: "cohort-2", name: "Cohort lain", roles: [] } });
    await poll({ tasks: [own, other] });
    expect(channel(COHORT).send).toHaveBeenCalledWith(expect.objectContaining({ embeds: [taskCard(own)] }));
    expect(channel(TASKS).send).toHaveBeenCalledWith(expect.objectContaining({ embeds: [taskCard(other)] }));
    expect(taskCard(own).description).toBe("GDGoC Catalyst 2026/27 · Tenggat Selasa, 1 Desember 2026, 23.59 WIB");
  });

  it("edits its post when the card changes, and not when it doesn't", async () => {
    const { poll, channel, store } = await started();
    await poll({ tasks: [task()] });
    const renamed = task({ title: "Wireframe dan prototipe", dueAt: EXAMPLE.task.dueAt + 86_400_000, updatedAt: LATER + 1 });
    await poll({ tasks: [renamed] });
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
    expect(channel(TASKS).messages.edit).toHaveBeenCalledWith(`${TASKS}-1`, { embeds: [taskCard(renamed)], allowedMentions: NO_PINGS });
    expect(taskCard(renamed).description).toBe("Tenggat Rabu, 2 Desember 2026, 23.59 WIB");

    // A change the card doesn't show, such as a new reviewer.
    await poll({ tasks: [{ ...renamed, updatedAt: LATER + 2 }] });
    expect(channel(TASKS).messages.edit).toHaveBeenCalledTimes(1);
    expect(store.announcement("task", EXAMPLE.task.id)?.updatedAt).toBe(LATER + 2);
  });

  it("says a task has no deadline, editing its post when the deadline is removed", async () => {
    const { poll, channel } = await started();
    await poll({ tasks: [task()] });
    const undated = task({ dueAt: null, dueAtIso: null, updatedAt: LATER + 1 });
    await poll({ tasks: [undated] });
    expect(channel(TASKS).messages.edit).toHaveBeenCalledWith(`${TASKS}-1`, { embeds: [taskCard(undated)], allowedMentions: NO_PINGS });
    expect(taskCard(undated).description).toBe("Tanpa tenggat");
    const cohort = { id: EXAMPLE.cohort.id, name: "GDGoC Catalyst 2026/27", roles: [] };
    expect(taskCard({ ...undated, cohort }).description).toBe("GDGoC Catalyst 2026/27 · Tanpa tenggat");
  });

  it("doesn't post a task that only changed, having been published before", async () => {
    const { poll, channel } = await started();
    await poll({ tasks: [task({ publishedAt: SERVER_TIME - 3_600_000 }), task({ id: "old", publishedAt: null })] });
    expect(channel(TASKS).send).not.toHaveBeenCalled();
  });

  it("never posts or edits a milestone as a card, also one it posted before (#199)", async () => {
    const { poll, channel, store } = await started();
    store.saveAnnouncement({ kind: "event", itemId: "tech-league/batas-pitch-deck", channelId: EVENTS, messageId: "old", updatedAt: LATER, cardSha256: "", postedAt: LATER });
    await poll({ events: [milestone(), milestone({ id: "tech-league/batas-pitch-deck", start: "2027-01-15", end: "2027-01-15", updatedAt: LATER + 1 })] });
    expect(channel(EVENTS).messages.edit).not.toHaveBeenCalled();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    expect(store.announcement("event", EXAMPLE.event.id)).toBeUndefined();
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 290_000);
  });

  it("doesn't post an event that is already over", async () => {
    const { poll, channel } = await started();
    await poll({ events: [event({ endsAt: SERVER_TIME })] });
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
  });

  it("posts once when the overlap between polls brings an item again", async () => {
    const { poll, channel } = await started();
    await poll({ tasks: [task()], events: [event()] });
    await poll({ tasks: [task()], events: [event()] });
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
    expect(channel(EVENTS).send).toHaveBeenCalledTimes(1);
    expect(channel(TASKS).messages.edit).not.toHaveBeenCalled();
  });

  it("doesn't post again after a restart", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "announce-")), "store.db");
    const before = await started({ store: openStore(file) });
    await before.poll({ tasks: [task()] });
    before.store.close();

    const after = setup({ store: openStore(file) });
    await after.poll({ tasks: [task()] });
    // The cursor was kept, so this isn't a first poll, and the task is known.
    expect(after.siteApi.changes).toHaveBeenCalledWith(SERVER_TIME + 290_000);
    expect(after.channel(TASKS).send).not.toHaveBeenCalled();
    after.store.close();
  });

  it("leaves out a kind of post while its channel is unset", async () => {
    const { poll, channel, siteApi, store } = await started({ config: { eventsChannelId: undefined, tasksChannelId: undefined } });
    siteApi.cohorts.mockResolvedValue({ cohorts: [{ ...EXAMPLE.cohort, discordChannelId: COHORT }], serverTime: SERVER_TIME });
    const cohortTask = task({ id: "cohort", cohort: { id: EXAMPLE.cohort.id, name: "GDGoC Catalyst 2026/27", roles: [] } });
    await poll({ events: [event()], tasks: [task(), cohortTask] });
    expect(siteApi.programs).not.toHaveBeenCalled();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    // A cohort with its own channel doesn't need the tasks channel.
    expect(channel(COHORT).send).toHaveBeenCalledTimes(1);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 290_000);
  });

  it("pings the role on a new post only", async () => {
    const { poll, channel } = await started({ config: { tasksPingRoleId: ROLE } });
    await poll({ tasks: [task()] });
    expect(channel(TASKS).send).toHaveBeenCalledWith({
      content: `<@&${ROLE}>`,
      embeds: [taskCard(task())],
      allowedMentions: { parse: [], roles: [ROLE] },
    });
    await poll({ tasks: [task({ title: "Baru", updatedAt: LATER + 1 })] });
    expect(channel(TASKS).messages.edit).toHaveBeenCalledWith(`${TASKS}-1`, expect.objectContaining({ allowedMentions: NO_PINGS }));
    expect(channel(TASKS).messages.edit.mock.calls[0]?.[1]).not.toHaveProperty("content");
  });

  it.each([
    ["the changes", "changes" as const],
    ["the programs", "programs" as const],
    ["the cohorts", "cohorts" as const],
  ])("logs a site failure reading %s, keeps the cursor and passes on Retry-After", async (_, endpoint) => {
    const { poll, siteApi, store, messages, channel } = await started();
    const busy = new SiteApiError("rate_limited", `/bot/v1/${endpoint}`, "answered 429", { status: 429, retryAfterMs: 30_000 });
    // Queued before the poll's own answer, so the poll gets the failure.
    siteApi[endpoint].mockRejectedValueOnce(busy);
    const cohortTask = task({ cohort: { id: EXAMPLE.cohort.id, name: "GDGoC Catalyst 2026/27", roles: [] } });
    expect(await poll({ events: [event()], tasks: [cohortTask] })).toEqual({ retryAfterMs: 30_000 });
    expect(messages("warn")).toEqual(["could not read the site's changes"]);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME - 10_000);
    expect(channel(TASKS).send).not.toHaveBeenCalled();
  });

  it("holds a new post while its channel is paused, and posts it once the pause ends", async () => {
    const { poll, pause, channel, store, messages } = await started();
    pause(TASKS);
    await poll({ tasks: [task()], events: [event()] });
    expect(channel(EVENTS).send).toHaveBeenCalledOnce();
    expect(channel(TASKS).send).not.toHaveBeenCalled();
    expect(messages("info")).toContain("announcement held: its channel is paused");
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 290_000);
    await poll();
    expect(channel(TASKS).send).not.toHaveBeenCalled();

    store.endPauses(TASKS);
    await poll();
    expect(channel(TASKS).send).toHaveBeenCalledWith({ embeds: [taskCard(task())], allowedMentions: NO_PINGS });
    expect(store.announcement("task", EXAMPLE.task.id)).toMatchObject({ channelId: TASKS, messageId: `${TASKS}-1`, updatedAt: LATER });
    expect(store.heldPosts()).toEqual([]);
    await poll({ tasks: [task()] });
    expect(channel(TASKS).send).toHaveBeenCalledOnce();
  });

  it("holds new posts everywhere while every channel is paused, editing earlier posts meanwhile", async () => {
    const { poll, pause, channel, store } = await started();
    await poll({ tasks: [task()] });
    pause(EVERY_CHANNEL);
    await poll({ tasks: [task({ title: "Baru", updatedAt: LATER + 1 })], events: [event()] });
    expect(channel(TASKS).messages.edit).toHaveBeenCalledOnce();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    expect(store.heldPosts().map((post) => post.kind)).toEqual(["event"]);
  });

  it("posts the latest version of what it held, with its ping", async () => {
    const { poll, pause, channel, store } = await started({ config: { tasksPingRoleId: ROLE } });
    pause(TASKS);
    await poll({ tasks: [task()] });
    // Changed while held: no longer published since the last poll, but held, so it comes along.
    await poll({ tasks: [task({ title: "Baru", updatedAt: LATER + 1 })] });
    store.endPauses();
    await poll();
    const card = taskCard(task({ title: "Baru" }));
    expect(channel(TASKS).send).toHaveBeenCalledExactlyOnceWith({ content: `<@&${ROLE}>`, embeds: [card], allowedMentions: { parse: [], roles: [ROLE] } });
    expect(store.announcement("task", EXAMPLE.task.id)?.updatedAt).toBe(LATER + 1);
  });

  it("drops a held event that is over when the pause ends", async () => {
    const { poll, pause, channel, store, messages, at } = await started();
    pause(EVENTS);
    await poll({ events: [event()] });
    store.endPauses(EVENTS);
    at(EXAMPLE.event.endsAt);
    await poll();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    expect(store.heldPosts()).toEqual([]);
    expect(messages("info")).toContain("held announcement dropped: the event is over");
  });

  it("keeps a held post that fails, and tries it again at the next poll", async () => {
    const { poll, pause, channel, store } = await started();
    pause(TASKS);
    await poll({ tasks: [task()] });
    store.endPauses();
    channel(TASKS).send.mockRejectedValueOnce(Object.assign(new Error("Missing Permissions"), { code: 50013 }));
    await poll();
    expect(store.heldPosts()).toHaveLength(1);
    await poll();
    expect(channel(TASKS).send).toHaveBeenCalledTimes(2);
    expect(store.heldPosts()).toEqual([]);
  });

  it("logs a refused key as an error", async () => {
    const { poll, siteApi, messages } = await started();
    siteApi.programs.mockRejectedValueOnce(new SiteApiError("unauthorized", "/bot/v1/programs", "answered 401", { status: 401 }));
    expect(await poll({ events: [event()] })).toEqual({});
    expect(messages("error")).toEqual(["could not read the site's changes"]);
  });

  it("tries a failed post again at the next poll, posting it once", async () => {
    const { poll, channel, store, messages } = await started();
    channel(TASKS).send.mockRejectedValueOnce(Object.assign(new Error("Missing Permissions"), { code: 50013 }));
    await poll({ tasks: [task()], events: [event()] });
    expect(messages("error")).toEqual(["could not post an announcement"]);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME - 10_000);

    // The site answers from the same cursor again; the event already went out.
    await poll({ tasks: [task()], events: [event()] });
    expect(channel(TASKS).send).toHaveBeenCalledTimes(2);
    expect(channel(EVENTS).send).toHaveBeenCalledTimes(1);
    expect(store.announcement("task", EXAMPLE.task.id)?.messageId).toBe(`${TASKS}-1`);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 590_000);
  });

  it("leaves a post deleted in Discord alone", async () => {
    const { poll, channel, store, messages } = await started();
    await poll({ tasks: [task()] });
    channel(TASKS).messages.edit.mockRejectedValueOnce(Object.assign(new Error("Unknown Message"), { code: RESTJSONErrorCodes.UnknownMessage }));
    await poll({ tasks: [task({ title: "Baru", updatedAt: LATER + 1 })] });
    expect(messages("warn")).toEqual(["announcement deleted in discord, so not edited"]);
    expect(channel(TASKS).send).toHaveBeenCalledTimes(1);
    expect(store.cursor(CHANGES_CURSOR)).toBe(SERVER_TIME + 590_000);
  });

  it("never throws", async () => {
    const { poll, store, messages } = await started();
    store.close();
    expect(await poll({ tasks: [task()] })).toEqual({});
    expect(messages("error")).toEqual(["could not announce the site's changes"]);
  });

  it("names an event's program by its id when the site doesn't list it", () => {
    expect(eventCard(event(), undefined).description).toMatch(/^tech-league · /);
  });
});

describe("schedule changes (#199)", () => {
  const HOUR = 3_600_000;
  const steps = [
    milestone({ id: "tech-league/seleksi-preliminary", title: "Seleksi preliminary", start: "2027-01-07", end: "2027-01-10", updatedAt: null }),
    milestone({ updatedAt: null }),
  ];
  const moved = (day: string, updatedAt = LATER) => milestone({ start: day, end: day, updatedAt });
  const message = (name: string, url: string) => ({
    content: `Jadwal **${name}** diperbarui. Cek tanggal terbarunya di ${url}`,
    flags: MessageFlags.SuppressEmbeds,
    allowedMentions: NO_PINGS,
  });
  const TECH_LEAGUE = message("Tech League", "https://league.example.com/jadwal");

  /** Past the poll that notes the schedules as they are, at SERVER_TIME. */
  async function noted(events: SiteEvent[] = steps) {
    const bot = await started();
    bot.siteApi.events.mockResolvedValue({ events, serverTime: SERVER_TIME });
    await bot.poll();
    const schedule = (now: SiteEvent[]) => bot.siteApi.events.mockResolvedValue({ events: now, serverTime: SERVER_TIME });
    return { ...bot, schedule };
  }

  it("notes the schedules at its first poll after the release and posts nothing, cards posted before or not", async () => {
    const { poll, channel, store, siteApi, messages } = await started();
    // The seven cards of 5 December 2026: deleted in Discord, kept in the store.
    store.saveAnnouncement({ kind: "event", itemId: "tech-league/batas-pitch-deck", channelId: EVENTS, messageId: "deleted", updatedAt: LATER, cardSha256: "", postedAt: LATER });
    siteApi.events.mockResolvedValue({ events: steps, serverTime: SERVER_TIME });
    await poll();
    await poll();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    expect(store.cursor(TIMELINE_BASELINE)).toBe(SERVER_TIME);
    expect(store.cursor(timelineKey("tech-league"))).toBe(scheduleFingerprint(steps));
    expect(messages("info")).toContain("schedules noted, nothing announced");
    // Nothing changed after that, so the events aren't read again.
    expect(siteApi.events).toHaveBeenCalledOnce();
  });

  it("says once that a program's schedule changed when steps are added or moved", async () => {
    const { poll, channel, schedule } = await noted();
    const added = milestone({ id: "tech-league/batas-pitch-deck", title: "Batas pitch deck", start: "2027-01-16", end: "2027-01-16" });
    const later = moved("2027-01-24");
    schedule([steps[0]!, later, added]);
    await poll({ events: [later, added] });
    expect(channel(EVENTS).send).toHaveBeenCalledExactlyOnceWith(TECH_LEAGUE);
  });

  it("says nothing when a step is renamed or its note changes, or when it starts or ends", async () => {
    const { poll, channel, schedule, at } = await noted();
    const renamed = milestone({ ...steps[0], id: "tech-league/seleksi-awal", title: "Seleksi awal", note: "Baru.", updatedAt: LATER });
    schedule([renamed, steps[1]!]);
    await poll({ events: [renamed] });
    at(EXAMPLE.event.endsAt + HOUR);
    await poll();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
  });

  it("says it at most once a day, and a change inside that wait when the day ends", async () => {
    const { poll, channel, schedule, store, messages, at } = await noted();
    schedule([steps[0]!, moved("2027-01-24")]);
    await poll({ events: [moved("2027-01-24")] });
    at(SERVER_TIME + HOUR);
    schedule([steps[0]!, moved("2027-01-31", LATER + 1)]);
    await poll({ events: [moved("2027-01-31", LATER + 1)] });
    expect(channel(EVENTS).send).toHaveBeenCalledOnce();
    expect(messages("info")).toContain("schedule change waits for the cooldown");
    expect(store.cursor(TIMELINE_DUE)).toBe(SERVER_TIME + TIMELINE_COOLDOWN_MS);
    at(SERVER_TIME + TIMELINE_COOLDOWN_MS - 1);
    await poll();
    expect(channel(EVENTS).send).toHaveBeenCalledOnce();
    at(SERVER_TIME + TIMELINE_COOLDOWN_MS);
    await poll();
    expect(channel(EVENTS).send).toHaveBeenCalledTimes(2);
    expect(store.cursor(TIMELINE_DUE)).toBe(0);
  });

  it("says nothing when the dates went back to what it said inside the wait", async () => {
    const { poll, channel, schedule, at } = await noted();
    schedule([steps[0]!, moved("2027-01-24")]);
    await poll({ events: [moved("2027-01-24")] });
    at(SERVER_TIME + HOUR);
    schedule([steps[0]!, moved("2027-01-31", LATER + 1)]);
    await poll({ events: [moved("2027-01-31", LATER + 1)] });
    schedule([steps[0]!, moved("2027-01-24", LATER + 2)]);
    await poll({ events: [moved("2027-01-24", LATER + 2)] });
    at(SERVER_TIME + TIMELINE_COOLDOWN_MS);
    await poll();
    expect(channel(EVENTS).send).toHaveBeenCalledOnce();
  });

  it("waits while the events channel is paused, and says it when the pause ends", async () => {
    const { poll, pause, channel, schedule, store } = await noted();
    pause(EVENTS);
    schedule([steps[0]!, moved("2027-01-24")]);
    await poll({ events: [moved("2027-01-24")] });
    await poll();
    expect(channel(EVENTS).send).not.toHaveBeenCalled();
    store.endPauses(EVENTS);
    await poll();
    expect(channel(EVENTS).send).toHaveBeenCalledExactlyOnceWith(TECH_LEAGUE);
  });

  it("tries a message Discord refused again at the next poll", async () => {
    const { poll, channel, schedule, store, messages } = await noted();
    channel(EVENTS).send.mockRejectedValueOnce(new Error("Missing Access"));
    schedule([steps[0]!, moved("2027-01-24")]);
    await poll({ events: [moved("2027-01-24")] });
    expect(messages("error")).toEqual(["could not announce a schedule change"]);
    expect(store.cursor(timelinePostedKey("tech-league"))).toBeUndefined();
    await poll();
    expect(channel(EVENTS).send).toHaveBeenCalledTimes(2);
    expect(store.cursor(timelinePostedKey("tech-league"))).toBe(SERVER_TIME);
  });

  it("says it once per program, linking each program's page when the site gives no schedule page", async () => {
    const catalyst = milestone({ id: "catalyst/pengumuman-peserta", program: "catalyst", start: "2026-11-29", end: "2026-11-29", updatedAt: null });
    const { poll, channel, schedule, siteApi } = await noted([...steps, catalyst]);
    const program = { ...EXAMPLE.program, id: "catalyst", name: "GDGoC Catalyst", url: "https://www.example.com/program/catalyst", scheduleUrl: null };
    siteApi.programs.mockResolvedValue({ programs: [EXAMPLE.program, program], serverTime: SERVER_TIME });
    const catalystMoved = { ...catalyst, start: "2026-12-06", end: "2026-12-06", updatedAt: LATER };
    schedule([steps[0]!, moved("2027-01-24"), catalystMoved]);
    await poll({ events: [moved("2027-01-24"), catalystMoved] });
    expect(channel(EVENTS).send.mock.calls).toEqual([[TECH_LEAGUE], [message("GDGoC Catalyst", "https://www.example.com/program/catalyst")]]);
  });

  it("keeps cards for real events, with no schedule message", async () => {
    const { poll, channel, siteApi } = await noted();
    await poll({ events: [event()] });
    expect(channel(EVENTS).send).toHaveBeenCalledExactlyOnceWith({ embeds: [eventCard(event(), "Tech League")], allowedMentions: NO_PINGS });
    expect(siteApi.events).toHaveBeenCalledOnce();
  });

  it("compares a schedule by its days only", () => {
    const fingerprint = scheduleFingerprint(steps);
    expect(scheduleFingerprint(steps.toReversed())).toBe(fingerprint);
    expect(scheduleFingerprint([{ ...steps[0]!, id: "tech-league/lain", title: "Lain", note: "Catatan" }, steps[1]!])).toBe(fingerprint);
    expect(scheduleFingerprint([steps[0]!, moved("2027-01-18")])).not.toBe(fingerprint);
    expect(scheduleFingerprint([...steps, moved("2027-01-17")])).not.toBe(fingerprint);
    expect(Number.isSafeInteger(fingerprint)).toBe(true);
  });

  it("names a program by its id and links nothing when the site doesn't list it", () => {
    expect(timelineMessage("tech_league", null)).toBe("Jadwal **tech\\_league** diperbarui.");
  });
});
