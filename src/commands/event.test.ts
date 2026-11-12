import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import { SiteApiError, type SiteApiErrorKind, type SiteEvent } from "../site/api.ts";
import { EXAMPLE, fakeSiteApi } from "../site/test-examples.ts";
import { EVENT_TEXT, createEvent } from "./event.ts";
import { STAFF_ONLY } from "./member.ts";
import { memberInteraction } from "./test-interaction.ts";

const SITE = "https://www.example.com";
const LEAGUE = "https://league.example.com/";
const NOW = Date.parse("2026-12-10T12:00:00+07:00");

/** An event over WIB days, as the site sends it. */
function event(title: string, start: string, end: string, program = "tech-league", url = LEAGUE): SiteEvent {
  const startsAt = Date.parse(`${start}T00:00:00+07:00`);
  const endsAt = Date.parse(`${end}T00:00:00+07:00`) + 86_400_000;
  return { ...EXAMPLE.event, id: `${program}/${title}`, program, title, start, end, startsAt, endsAt, url };
}

const EVENTS = [
  event("Final daring", "2027-01-17", "2027-01-17"),
  event("Kickoff", "2026-12-01", "2026-12-01", "catalyst"),
  event("*Seleksi* [tahap 1]", "2026-12-20", "2026-12-22", "study-jam", `${SITE}/program/study-jam`),
  event("Pendaftaran", "2026-12-07", "2027-01-06"),
  event("Demo day", "2027-02-01", "2027-02-01"),
];

function setup(options: { isPublic?: boolean; staff?: boolean; events?: SiteEvent[]; error?: Error } = {}) {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const siteApi = fakeSiteApi({ events: options.events ?? EVENTS, error: options.error });
  const command = createEvent({ siteUrl: SITE, isPublic: options.isPublic ?? true, siteApi, now: () => NOW });
  const interaction = memberInteraction({ commandName: "event", staff: options.staff ?? true });
  const run = () => command.execute(interaction, { log });
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { siteApi, interaction, run, entries };
}

describe("/event", () => {
  it("shows the next three events that haven't ended to the whole channel, with dates in WIB", async () => {
    const { interaction, run, siteApi } = setup();
    await run();
    expect(interaction.deferReply).toHaveBeenCalledWith({});
    expect(siteApi.events).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledWith({
      embeds: [
        {
          title: "Event berikutnya",
          color: COLORS.blue,
          description: [
            `**[Pendaftaran](${LEAGUE})**\nTech League · 7 Desember 2026 – 6 Januari 2027 · sedang berlangsung`,
            // A program missing from /programs shows its id; Markdown in a title stays text.
            `**[\\*Seleksi\\* \\[tahap 1\\]](${SITE}/program/study-jam)**\nstudy-jam · 20–22 Desember 2026`,
            `**[Final daring](${LEAGUE})**\nTech League · Minggu, 17 Januari 2027`,
          ].join("\n\n"),
          footer: { text: "Tanggal dalam WIB" },
        },
      ],
    });
  });

  it("says when nothing is scheduled", async () => {
    const { interaction, run } = setup({ events: [event("Kickoff", "2026-12-01", "2026-12-01")] });
    await run();
    expect(interaction.editReply).toHaveBeenCalledWith({ content: EVENT_TEXT.none(`${SITE}/program`) });
    expect(EVENT_TEXT.none(`${SITE}/program`)).toBe(`Belum ada event terjadwal. Lihat program GDGoC IPB di <${SITE}/program>.`);
  });

  it("answers only staff, and only the caller, while the switch is off", async () => {
    const staff = setup({ isPublic: false });
    await staff.run();
    expect(staff.interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(staff.interaction.editReply).toHaveBeenCalledWith({ embeds: [expect.objectContaining({ title: "Event berikutnya" })] });

    const member = setup({ isPublic: false, staff: false });
    await member.run();
    expect(member.interaction.reply).toHaveBeenCalledWith({ content: STAFF_ONLY, flags: MessageFlags.Ephemeral });
    expect(member.interaction.deferReply).not.toHaveBeenCalled();
    expect(member.siteApi.events).not.toHaveBeenCalled();
  });

  it.each<[SiteApiErrorKind, number | undefined, string, "warn" | "error"]>([
    ["rate_limited", 7_000, "Situs sedang menerima banyak permintaan. Coba lagi dalam 7 detik.", "warn"],
    ["rate_limited", undefined, "Situs sedang menerima banyak permintaan. Coba lagi sebentar lagi.", "warn"],
    ["unavailable", undefined, "Situs sedang tidak menjawab, jadi event belum bisa ditampilkan. Coba lagi sebentar lagi.", "warn"],
    ["server", undefined, "Situs sedang tidak menjawab, jadi event belum bisa ditampilkan. Coba lagi sebentar lagi.", "warn"],
    ["timeout", undefined, "Situs sedang tidak menjawab, jadi event belum bisa ditampilkan. Coba lagi sebentar lagi.", "warn"],
    ["network", undefined, "Situs sedang tidak menjawab, jadi event belum bisa ditampilkan. Coba lagi sebentar lagi.", "warn"],
    ["unauthorized", undefined, "Aku belum bisa membaca event dari situs. Kabari pengurus, ya.", "error"],
    ["request", undefined, "Aku belum bisa membaca event dari situs. Kabari pengurus, ya.", "error"],
    ["invalid", undefined, "Aku belum bisa membaca event dari situs. Kabari pengurus, ya.", "error"],
  ])("tells only the caller when the site fails with %s", async (kind, retryAfterMs, text, level) => {
    const error = new SiteApiError(kind, "/bot/v1/events", "failed", { retryAfterMs });
    const { interaction, run, entries } = setup({ error });
    await run();
    // The reply deferred for the whole channel is taken back, so the error shows only to the caller.
    expect(interaction.deleteReply).toHaveBeenCalledTimes(1);
    expect(interaction.followUp).toHaveBeenCalledWith({ content: text, flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).not.toHaveBeenCalled();
    expect(entries()).toEqual([expect.objectContaining({ level, msg: "could not read the site", kind })]);
  });

  it("edits its private reply when the site fails while the switch is off", async () => {
    const { interaction, run } = setup({ isPublic: false, error: new SiteApiError("timeout", "/bot/v1/events", "failed") });
    await run();
    expect(interaction.deleteReply).not.toHaveBeenCalled();
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: "Situs sedang tidak menjawab, jadi event belum bisa ditampilkan. Coba lagi sebentar lagi.",
    });
  });

  it("throws anything else on, for the interaction handler to answer", async () => {
    const { run } = setup({ error: new TypeError("bug") });
    await expect(run()).rejects.toThrow("bug");
  });
});
