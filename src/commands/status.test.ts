import { MessageFlags, PermissionFlagsBits as P, PermissionsBitField, type ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { COLORS } from "../posts/render.ts";
import { EVERY_CHANNEL } from "../store/store.ts";
import { STATUS_TEXT, createStatus, formatUptime, statusEmbed, type BotStatus } from "./status.ts";

const STAFF = "200000000000000001";
const TASKS = "300000000000000001";
const CORE_TEAM = "400000000000000001";
/** Sabtu, 14 November 2026, 10.00 WIB. */
const AT = Date.UTC(2026, 10, 14, 3, 0);

const QUIET: BotStatus = {
  health: { uptimeSeconds: 30, gatewayPingMs: null },
  chat: undefined,
  announcements: false,
  reminders: false,
  pauses: [],
  errors: [],
};

const BUSY: BotStatus = {
  health: { uptimeSeconds: 2 * 86_400 + 3 * 3_600 + 59, gatewayPingMs: 42 },
  chat: {
    provider: "openrouter",
    day: "2026-11-14",
    requests: 12,
    limit: 40,
    quotaErrors: 1,
    restingUntil: AT + 60_000,
    lastModel: "baidu/ernie-5.5-flash-preview:free",
  },
  announcements: true,
  reminders: true,
  pauses: [
    { scope: EVERY_CHANNEL, pausedBy: STAFF, pausedAt: AT },
    { scope: TASKS, pausedBy: STAFF, pausedAt: AT + 60_000 },
  ],
  errors: [
    { at: AT + 120_000, msg: "could not post an announcement", errorClass: "DiscordAPIError[50013]" },
    { at: AT, msg: "could not read the site's changes", errorClass: undefined },
  ],
};

const values = (status: BotStatus) => statusEmbed(status).fields?.map((field) => field.value);

describe("statusEmbed", () => {
  it("shows the uptime and ping, the chat's day, the automatic posts, the pauses and the last errors", () => {
    const embed = statusEmbed(BUSY);
    expect(embed).toMatchObject({ title: "Status bot", color: COLORS.blue, footer: { text: "Waktu dalam WIB" } });
    expect(embed.fields?.map((field) => field.name)).toEqual(["Bot", "Chat", "Pengumuman dan pengingat", "Jeda", "Error terakhir"]);
    expect(values(BUSY)).toEqual([
      "Menyala 2 hari 3 jam · ping gateway 42 ms",
      [
        "OpenRouter · 12/40 permintaan hari ini",
        "1 kali kena batas kuota hari ini",
        "Istirahat sampai Sabtu, 14 November 2026, 10.01 WIB",
        "Model terakhir: `baidu/ernie-5.5-flash-preview:free`",
      ].join("\n"),
      "Pengumuman nyala, pengingat nyala",
      [
        `Semua channel sejak Sabtu, 14 November 2026, 10.00 WIB, oleh <@${STAFF}>`,
        `<#${TASKS}> sejak Sabtu, 14 November 2026, 10.01 WIB, oleh <@${STAFF}>`,
      ].join("\n"),
      [
        "Sabtu, 14 November 2026, 10.02 WIB · `could not post an announcement` (DiscordAPIError[50013])",
        "Sabtu, 14 November 2026, 10.00 WIB · `could not read the site's changes`",
      ].join("\n"),
    ]);
  });

  it("says what is off, and that nothing went wrong yet", () => {
    expect(values(QUIET)).toEqual([
      "Menyala kurang dari semenit · ping gateway belum terukur",
      "Mati",
      "Pengumuman mati, pengingat mati",
      "Tidak ada",
      "Tidak ada sejak bot menyala",
    ]);
    const fresh = { ...QUIET, chat: { ...BUSY.chat!, provider: "gemini" as const, requests: 0, quotaErrors: 0, restingUntil: undefined, lastModel: undefined } };
    expect(values(fresh)?.[1]).toBe("Gemini · 0/40 permintaan hari ini\nBelum ada jawaban sejak bot menyala");
  });

  it("says with Hermes which engine answered last, and why ExosAI did (#236)", () => {
    const hermes = (lastFallback: "busy" | "signin" | "quota" | "billing" | undefined) => values({ ...BUSY, chat: { ...BUSY.chat!, provider: "hermes", lastModel: lastFallback ? "deepseek-v4.1-flash:free" : "gemini-4-neon", lastFallback } })?.[1]?.split("\n");
    expect(hermes(undefined)?.slice(-2)).toEqual(["Model terakhir: `gemini-4-neon`", "Dijawab terakhir oleh Hermes"]);
    expect(hermes("busy")?.at(-1)).toBe("Dijawab terakhir oleh ExosAI, cadangan: Hermes sedang penuh");
    expect(hermes("billing")?.at(-1)).toBe("Dijawab terakhir oleh ExosAI, cadangan: saldo atau batas biaya model Hermes habis");
    // They happen on an API key as well as on a plan (#291).
    for (const reason of ["signin", "quota", "billing"] as const) expect(hermes(reason)?.at(-1)).not.toContain("paket");
    // Other providers don't say it.
    expect(values(BUSY)?.[1]).not.toContain("Dijawab terakhir");
  });

  it("counts today's images against the server's cap, only while images are on (#251)", () => {
    const withImages = values({ ...BUSY, chat: { ...BUSY.chat!, provider: "hermes", lastModel: "gemini-4-neon", images: { made: 3, limit: 40 } } })?.[1]?.split("\n");
    expect(withImages?.at(-1)).toBe("Gambar · 3/40 dibuat hari ini");
    expect(values({ ...BUSY, chat: { ...BUSY.chat!, provider: "hermes" } })?.[1]).not.toContain("Gambar");
  });

  it("counts today's web searches against the server's cap, only while search is on (#269)", () => {
    const both = values({ ...BUSY, chat: { ...BUSY.chat!, provider: "hermes", lastModel: "gemini-4-neon", images: { made: 3, limit: 40 }, searches: { made: 12, limit: 300 } } })?.[1]?.split("\n");
    expect(both?.slice(-2)).toEqual(["Gambar · 3/40 dibuat hari ini", "Pencarian web · 12/300 hari ini"]);
    expect(values({ ...BUSY, chat: { ...BUSY.chat!, provider: "hermes" } })?.[1]).not.toContain("Pencarian web");
  });

  it("counts the pauses past ten rather than list them", () => {
    const pauses = Array.from({ length: 13 }, (_, i) => ({ scope: `3000000000000000${String(10 + i)}`, pausedBy: STAFF, pausedAt: AT }));
    const lines = values({ ...QUIET, pauses })?.[3]?.split("\n");
    expect(lines).toHaveLength(11);
    expect(lines?.at(-1)).toBe("dan 3 lainnya");
  });
});

describe("formatUptime", () => {
  it.each([
    [0, "kurang dari semenit"],
    [59, "kurang dari semenit"],
    [60, "1 menit"],
    [3_600, "1 jam"],
    [3_600 + 15 * 60 + 30, "1 jam 15 menit"],
    [86_400, "1 hari"],
    [3 * 86_400 + 2 * 3_600 + 59 * 60, "3 hari 2 jam"],
  ])("%i seconds is %s", (seconds, text) => {
    expect(formatUptime(seconds)).toBe(text);
  });
});

describe("/status", () => {
  async function run(read: () => BotStatus, caller: { permissions?: bigint[]; roles?: string[] }) {
    const interaction = {
      memberPermissions: new PermissionsBitField(caller.permissions ?? []),
      member: { roles: caller.roles ?? [] },
      reply: vi.fn(async () => {}),
    };
    await createStatus({ read, staffRoleIds: [CORE_TEAM] }).execute(interaction as unknown as ChatInputCommandInteraction, {
      log: { debug() {}, info() {}, warn() {}, error() {}, child: () => ({}) as never },
    });
    return interaction.reply.mock.calls[0] as unknown as [object];
  }

  it("is a staff command for everyone, without options", () => {
    const { data } = createStatus({ read: () => QUIET });
    expect(data).toMatchObject({ name: "status", contexts: [0], options: [] });
    expect(data.default_member_permissions ?? null).toBeNull();
  });

  it("answers staff only them, reading the bot at each use", async () => {
    const read = vi.fn(() => BUSY);
    for (const caller of [{ roles: [CORE_TEAM] }, { permissions: [P.ManageGuild] }]) {
      expect(await run(read, caller)).toEqual([
        { embeds: [statusEmbed(BUSY)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } },
      ]);
    }
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("refuses anyone who isn't staff, reading nothing", async () => {
    const read = vi.fn(() => BUSY);
    expect(await run(read, { roles: ["400000000000000009"] })).toEqual([{ content: STATUS_TEXT.notStaff, flags: MessageFlags.Ephemeral }]);
    expect(STATUS_TEXT.notStaff).toBe("Maaf, /status khusus pengurus, ya.");
    expect(read).not.toHaveBeenCalled();
  });
});
