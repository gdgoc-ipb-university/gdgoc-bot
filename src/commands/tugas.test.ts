import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { createLogger } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import { SiteApiError, type SiteApiErrorKind, type SiteTask } from "../site/api.ts";
import { EXAMPLE, fakeSiteApi } from "../site/test-examples.ts";
import { STAFF_ONLY, siteErrorText } from "./member.ts";
import { memberInteraction } from "./test-interaction.ts";
import { TUGAS_TEXT, createTugas, type CallerCohort } from "./tugas.ts";

const SITE = "https://www.example.com";
const DASHBOARD = `${SITE}/dashboard/tugas`;
const NOW = Date.parse("2026-12-10T12:00:00+07:00");
const COHORT_LINE = `Tugas cohort ada di [dashboard](${DASHBOARD}).`;

/** A task due at 23:59 WIB on `day`; community unless `cohort` is given. */
function task(title: string, day: string, cohort: SiteTask["cohort"] = null): SiteTask {
  const slug = title.toLowerCase().replaceAll(" ", "-");
  const dueAt = Date.parse(`${day}T23:59:00+07:00`);
  return { ...EXAMPLE.task, id: slug, title, cohort, dueAt, dueAtIso: new Date(dueAt).toISOString(), url: `${DASHBOARD}/${slug}` };
}

const catalyst = (roles: string[]) => ({ id: "cohort-1", name: "GDGoC Catalyst 2026/27", roles });
// In the site's order, soonest deadline first.
const TASKS = [
  task("Wireframe", "2026-12-01", catalyst(["hipster"])),
  task("Esai refleksi", "2026-12-08"),
  task("Kuis Git", "2026-12-15"),
  task("Pitch deck", "2026-12-16", catalyst([])),
  task("API pertama", "2026-12-17", catalyst(["hacker"])),
  task("Proposal", "2026-12-18", { id: "cohort-2", name: "Cohort lain", roles: [] }),
];

function setup(options: { isPublic?: boolean; staff?: boolean; tasks?: SiteTask[]; error?: Error; cohorts?: CallerCohort[] } = {}) {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  const siteApi = fakeSiteApi({ tasks: options.tasks ?? TASKS, error: options.error });
  const cohorts = options.cohorts;
  const command = createTugas({
    siteUrl: SITE,
    isPublic: options.isPublic ?? true,
    siteApi,
    now: () => NOW,
    ...(cohorts && { cohortsOf: () => Promise.resolve(cohorts) }),
  });
  const interaction = memberInteraction({ commandName: "tugas", staff: options.staff ?? true });
  const run = () => command.execute(interaction, { log });
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { siteApi, interaction, run, entries };
}

/** The parts of the embed's text, between blank lines. */
function parts(interaction: ReturnType<typeof setup>["interaction"]): string[] {
  const options = interaction.editReply.mock.calls[0]?.[0] as { embeds: { description: string }[] };
  return (options.embeds[0]?.description ?? "").split("\n\n");
}

describe("/tugas", () => {
  it("lists community tasks only for the caller, a late one marked, and points to the dashboard for cohort tasks", async () => {
    const { interaction, run } = setup();
    await run();
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.editReply).toHaveBeenCalledWith({
      embeds: [
        {
          title: "Tugas terbuka",
          color: COLORS.green,
          description: [
            `**[Esai refleksi](${DASHBOARD}/esai-refleksi)**\n**Terlambat**, tenggat Selasa, 8 Desember 2026, 23.59 WIB. Masih bisa dikumpulkan.`,
            `**[Kuis Git](${DASHBOARD}/kuis-git)**\nTenggat Selasa, 15 Desember 2026, 23.59 WIB`,
            COHORT_LINE,
          ].join("\n\n"),
        },
      ],
    });
  });

  it("says a task has no deadline, and never marks it late", async () => {
    const undated: SiteTask = { ...task("Join Discord", "2026-12-01"), dueAt: null, dueAtIso: null };
    const { interaction, run } = setup({ tasks: [TASKS[2] as SiteTask, undated] });
    await run();
    expect(parts(interaction)).toEqual([
      `**[Kuis Git](${DASHBOARD}/kuis-git)**\nTenggat Selasa, 15 Desember 2026, 23.59 WIB`,
      `**[Join Discord](${DASHBOARD}/join-discord)**\nTanpa tenggat`,
      COHORT_LINE,
    ]);
  });

  it("says when there are no tasks", async () => {
    const { interaction, run } = setup({ tasks: [TASKS[0] as SiteTask] });
    await run();
    expect(interaction.editReply).toHaveBeenCalledWith({
      content: `Belum ada tugas terbuka untuk komunitas. Tugas cohort ada di <${DASHBOARD}>.`,
    });
  });

  it("shows ten tasks and counts the rest", async () => {
    const tasks = Array.from({ length: 12 }, (_, i) => task(`Tugas ${i + 1}`, `2026-12-${String(11 + i)}`));
    const { interaction, run } = setup({ tasks });
    await run();
    const shown = parts(interaction);
    expect(shown).toHaveLength(12);
    expect(shown[9]).toContain("Tugas 10");
    expect(shown.slice(10)).toEqual([TUGAS_TEXT.more(2, `[dashboard](${DASHBOARD})`), COHORT_LINE]);
  });

  it("puts the caller's cohort tasks first once their cohort is known", async () => {
    const { interaction, run } = setup({ cohorts: [{ id: "cohort-1", roles: ["hipster"] }] });
    await run();
    expect(parts(interaction).map((part) => part.split("\n"))).toEqual([
      [`**[Wireframe](${DASHBOARD}/wireframe)**`, expect.stringMatching(/^GDGoC Catalyst 2026\/27 · \*\*Terlambat\*\*/)],
      [`**[Pitch deck](${DASHBOARD}/pitch-deck)**`, "GDGoC Catalyst 2026/27 · Tenggat Rabu, 16 Desember 2026, 23.59 WIB"],
      [expect.stringContaining("Esai refleksi"), expect.any(String)],
      [expect.stringContaining("Kuis Git"), expect.any(String)],
    ]);
  });

  it("says so when a caller with a cohort has no tasks", async () => {
    const { interaction, run } = setup({ tasks: [], cohorts: [{ id: "cohort-1", roles: ["hipster"] }] });
    await run();
    expect(interaction.editReply).toHaveBeenCalledWith({ content: TUGAS_TEXT.noneForCaller });
  });

  it("is only for staff while the switch is off", async () => {
    const { interaction, run, siteApi } = setup({ isPublic: false, staff: false });
    await run();
    expect(interaction.reply).toHaveBeenCalledWith({ content: STAFF_ONLY, flags: MessageFlags.Ephemeral });
    expect(siteApi.tasks).not.toHaveBeenCalled();
  });

  it.each<SiteApiErrorKind>(["rate_limited", "unavailable", "server", "timeout", "network", "unauthorized", "request", "invalid"])(
    "tells the caller when the site fails with %s",
    async (kind) => {
      const error = new SiteApiError(kind, "/bot/v1/tasks", "failed", { retryAfterMs: kind === "rate_limited" ? 2_500 : undefined });
      const { interaction, run, entries } = setup({ error });
      await run();
      expect(interaction.editReply).toHaveBeenCalledWith({ content: siteErrorText(error, "tugas") });
      expect(interaction.deleteReply).not.toHaveBeenCalled();
      expect(entries()).toEqual([expect.objectContaining({ msg: "could not read the site", kind })]);
    },
  );

  it("words the errors for tasks", () => {
    expect(siteErrorText(new SiteApiError("rate_limited", "/bot/v1/tasks", "x", { retryAfterMs: 2_500 }), "tugas")).toBe(
      "Situs sedang menerima banyak permintaan. Coba lagi dalam 3 detik.",
    );
    expect(siteErrorText(new SiteApiError("network", "/bot/v1/tasks", "x"), "tugas")).toBe(
      "Situs sedang tidak menjawab, jadi tugas belum bisa ditampilkan. Coba lagi sebentar lagi.",
    );
    expect(siteErrorText(new SiteApiError("unauthorized", "/bot/v1/tasks", "x"), "tugas")).toBe(
      "Aku belum bisa membaca tugas dari situs. Kabari pengurus, ya.",
    );
  });
});
