import { DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { openStore } from "../store/store.ts";
import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";
import { SiteApiError } from "../site/api.ts";
import { REPORT_INTERVAL_MS, activityDays, channelReport, createSiteReports, memoryLogLine, sweepLeavers } from "./start.ts";

const GUILD = "222222222222222222";
const STAYED = "555555555555555555";
const LEFT = "666666666666666666";
const UNSURE = "777777777777777777";

describe("sweepLeavers (#100)", () => {
  it("deletes the notes of members Discord no longer knows in the server, and keeps the rest when it can't tell", async () => {
    const store = openStore(":memory:");
    for (const id of [STAYED, LEFT, UNSURE]) store.saveNote(id, "Track Web.", 0);
    // Teachers too (#127).
    for (const id of [STAYED, LEFT]) store.addTeacher(id, "200000000000000009", 0);
    const unknown = new DiscordAPIError({ code: RESTJSONErrorCodes.UnknownMember, message: "Unknown Member" }, RESTJSONErrorCodes.UnknownMember, 404, "GET", "/guilds/x/members/y", {});
    const fetch = vi.fn(async ({ user: id, force }: { user: string; force: boolean }) => {
      expect(force).toBe(true);
      if (id === LEFT) throw unknown;
      if (id === UNSURE) throw new Error("socket hang up");
      return {};
    });
    const client = { guilds: { cache: new Map([[GUILD, { members: { fetch } }]]) } } as never;
    const lines: string[] = [];
    expect(await sweepLeavers(client, GUILD, store, createLogger({ level: "info", write: (line) => void lines.push(line) }))).toBe(2);
    expect(store.noteOwners()).toEqual([STAYED, UNSURE]);
    expect(store.teachers().map((teacher) => teacher.userId)).toEqual([STAYED]);
    expect(lines.join("")).not.toContain(LEFT);
  });
});

describe("memoryLogLine (#118)", () => {
  it("says what changed and whether staff or a member gave it, never who", () => {
    expect(memoryLogLine({ action: "save", fact: { id: 3, text: "Ngumpul tiap `Jumat`.", topic: "kebiasaan", source: "member" } })).toBe(
      "Gogo menyimpan ingatan #3 [kebiasaan] (dari member): Ngumpul tiap 'Jumat'.",
    );
    // Staff's changes with /ingatan say which staff member.
    expect(memoryLogLine({ action: "forget", fact: { id: 4, text: "Maskot bebek.", topic: "maskot", source: "staff" } }, "200000000000000009")).toBe("<@200000000000000009> menghapus ingatan #4 [maskot] (dari pengurus): Maskot bebek.");
  });
});

describe("the website reports (#129)", () => {
  it("reports the public text channels, in order, with whether CHAT_CHANNEL_IDS lists each", () => {
    const everyone = { id: "1" };
    const channel = (id: string, name: string, type: ChannelType, position: number, visible = true) => ({
      id,
      name,
      type,
      topic: null,
      position,
      parent: { name: "Komunitas", position: 0 },
      isThread: () => false,
      permissionsFor: () => ({ has: (flag: bigint) => flag === PermissionFlagsBits.ViewChannel && visible }),
    });
    const guild = {
      roles: { everyone },
      channels: {
        cache: new Map(
          [channel("2", "ngobrol", ChannelType.GuildText, 1), channel("3", "info", ChannelType.GuildAnnouncement, 0), channel("4", "voice", ChannelType.GuildVoice, 2), channel("5", "pengurus", ChannelType.GuildText, 3, false)].map((each) => [each.id, each]),
        ),
      },
    } as unknown as Pick<Guild, "channels" | "roles">;
    expect(channelReport(guild, ["2"])).toEqual([
      { id: "3", name: "info", category: "Komunitas", position: 0, envChat: false },
      { id: "2", name: "ngobrol", category: "Komunitas", position: 1, envChat: true },
    ]);
  });

  it("sends today's and the seven days before's counts, today's with its limits, and forgets older days", () => {
    const store = openStore(":memory:");
    const now = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 2 });
    store.sync.countActivity("2026-11-20", "dm", { reactions: 1 });
    store.sync.countActivity("2026-11-10", "333", { answers: 9 });
    const limits = { answers: { used: 3, cap: 300 } };
    const days = activityDays(store, now, limits);
    expect(days.map((day) => day.day)).toEqual(["2026-11-24", "2026-11-20"]);
    expect(days[0]).toEqual({ day: "2026-11-24", channels: [{ channelId: "333", answers: 2, chimeIns: 0, reactions: 0, requests: 0, limited: 0, learned: 0, costMicroUsd: 0 }], limits });
    expect(days[1]).not.toHaveProperty("limits");
    expect(store.sync.activity(["2026-11-10"])).toEqual([]);
  });

  it("sends no counts of a channel @everyone can't view", () => {
    const store = openStore(":memory:");
    const now = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 2 });
    store.sync.countActivity("2026-11-24", "444", { answers: 1 });
    store.sync.countActivity("2026-11-24", "dm", { answers: 1 });
    const [today] = activityDays(store, now, undefined, (channelId) => channelId === "333");
    expect(today?.channels.map((each) => each.channelId)).toEqual(["333", "dm"]);
  });
});

describe("createSiteReports (#129)", () => {
  function setup() {
    const store = openStore(":memory:");
    let at = Date.parse("2026-11-24T10:00:00Z");
    store.sync.countActivity("2026-11-24", "333", { answers: 1 });
    const site = { channels: vi.fn(async () => ({ known: 1, storeId: "s", serverTime: 0 })), activity: vi.fn(async () => ({ days: 1, skipped: [], storeId: "s", serverTime: 0 })) };
    const lines: string[] = [];
    const reports = createSiteReports({
      site,
      store,
      log: createLogger({ write: (line) => void lines.push(line) }),
      channels: () => [{ id: "333", name: "ngobrol", category: null, position: 0, envChat: false }],
      limitsToday: () => undefined,
      isPublic: () => true,
      now: () => at,
    });
    return { site, reports, lines, later: (ms: number) => void (at += ms) };
  }

  it("logs a report that failed, sends the other, and tries it again next round", async () => {
    const { site, reports, lines, later } = setup();
    site.channels.mockRejectedValueOnce(new SiteApiError("server", "/bot/v1/gogo/channels", "answered 500", { status: 500 }));
    await expect(reports.send()).resolves.toBeUndefined();
    expect(site.activity).toHaveBeenCalledTimes(1);
    expect(lines.some((line) => line.includes("could not report to the site") && line.includes('"report":"channels"'))).toBe(true);
    later(60_000);
    await reports.send();
    expect(site.channels).toHaveBeenCalledTimes(2);
    // Sent, the channels wait for a change; the counts for 10 minutes.
    expect(site.activity).toHaveBeenCalledTimes(1);
    later(REPORT_INTERVAL_MS);
    await reports.send();
    expect([site.channels.mock.calls.length, site.activity.mock.calls.length]).toEqual([2, 2]);
    reports.channelsChanged();
    await reports.send();
    expect(site.channels).toHaveBeenCalledTimes(3);
  });
});
