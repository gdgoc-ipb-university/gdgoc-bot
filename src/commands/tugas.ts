import { MessageFlags, escapeMarkdown, type APIEmbed, type ChatInputCommandInteraction } from "discord.js";
import { NO_DEADLINE } from "../announce/cards.ts";
import { COLORS } from "../posts/render.ts";
import type { SiteTask } from "../site/api.ts";
import { formatDateTime } from "../wib.ts";
import { STAFF_ONLY, answerSiteError, mayUse, maskedLink, memberCommand, type SiteCommandOptions } from "./member.ts";
import type { Command } from "./types.ts";

export const MAX_TASKS = 10;

export const TUGAS_TEXT = {
  description: "Tugas yang masih terbuka dan tenggatnya, hanya untukmu",
  title: "Tugas terbuka",
  due: (when: string) => `Tenggat ${when}`,
  late: (when: string) => `**Terlambat**, tenggat ${when}. Masih bisa dikumpulkan.`,
  /** A task without a deadline is never late; it stays open until staff close it. */
  noDeadline: NO_DEADLINE,
  more: (count: number, link: string) => `Dan ${count} tugas lain di ${link}.`,
  cohort: (link: string) => `Tugas cohort ada di ${link}.`,
  noneForCommunity: "Belum ada tugas terbuka untuk komunitas.",
  noneForCaller: "Belum ada tugas terbuka untukmu.",
  what: "tugas",
};

/** A cohort the caller is in, with their role keys in it. */
export interface CallerCohort {
  id: string;
  roles: readonly string[];
}

/**
 * The caller's cohorts. Cohort roles don't exist in Discord yet (gdgoc-web#244), so by
 * default there are none: /tugas lists community tasks and points to the dashboard.
 */
export type CohortsOf = (interaction: ChatInputCommandInteraction) => Promise<readonly CallerCohort[]>;

/**
 * The caller's cohort tasks first, then community tasks, each in the site's order,
 * soonest deadline first. A cohort task is the caller's when it is for one of their
 * roles in that cohort, or for every role. Other cohorts' tasks are left out.
 */
export function tasksFor(tasks: readonly SiteTask[], cohorts: readonly CallerCohort[]): SiteTask[] {
  const isCallers = ({ cohort }: SiteTask) =>
    cohort !== null &&
    cohorts.some((mine) => mine.id === cohort.id && (cohort.roles.length === 0 || cohort.roles.some((role) => mine.roles.includes(role))));
  return [...tasks.filter(isCallers), ...tasks.filter((task) => task.cohort === null)];
}

/** Up to MAX_TASKS tasks, a late one marked rather than hidden, then `notes`. */
export function tasksEmbed(tasks: readonly SiteTask[], now: number, notes: readonly string[]): APIEmbed {
  const lines = tasks.slice(0, MAX_TASKS).map((task) => {
    const due =
      task.dueAt === null
        ? TUGAS_TEXT.noDeadline
        : task.dueAt < now
          ? TUGAS_TEXT.late(formatDateTime(task.dueAt))
          : TUGAS_TEXT.due(formatDateTime(task.dueAt));
    const cohort = task.cohort ? `${escapeMarkdown(task.cohort.name)} · ` : "";
    return `**${maskedLink(task.title, task.url)}**\n${cohort}${due}`;
  });
  return { title: TUGAS_TEXT.title, color: COLORS.green, description: [...lines, ...notes].join("\n\n") };
}

/** `/tugas`: open tasks with their deadline, only for the caller. */
export function createTugas(options: SiteCommandOptions & { cohortsOf?: CohortsOf }): Command {
  const { siteUrl, isPublic, siteApi, now = Date.now, cohortsOf = () => Promise.resolve([]) } = options;
  const dashboard = `${siteUrl}/dashboard/tugas`;

  return {
    data: memberCommand("tugas", TUGAS_TEXT.description, isPublic).toJSON(),

    async execute(interaction, { log }) {
      if (!mayUse(interaction, isPublic)) {
        await interaction.reply({ content: STAFF_ONLY, flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      let tasks: readonly SiteTask[];
      try {
        ({ tasks } = await siteApi.tasks());
      } catch (error) {
        await answerSiteError(interaction, error, TUGAS_TEXT.what, log);
        return;
      }

      const cohorts = await cohortsOf(interaction);
      const list = tasksFor(tasks, cohorts);
      if (list.length === 0) {
        const none = cohorts.length > 0 ? [TUGAS_TEXT.noneForCaller] : [TUGAS_TEXT.noneForCommunity, TUGAS_TEXT.cohort(`<${dashboard}>`)];
        await interaction.editReply({ content: none.join(" ") });
        return;
      }
      const link = `[dashboard](${dashboard})`;
      const notes = [
        ...(list.length > MAX_TASKS ? [TUGAS_TEXT.more(list.length - MAX_TASKS, link)] : []),
        ...(cohorts.length === 0 ? [TUGAS_TEXT.cohort(link)] : []),
      ];
      await interaction.editReply({ embeds: [tasksEmbed(list, now(), notes)] });
    },
  };
}
