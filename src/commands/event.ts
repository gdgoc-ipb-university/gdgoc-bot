import { MessageFlags, type APIEmbed } from "discord.js";
import { COLORS } from "../posts/render.ts";
import type { SiteEvent } from "../site/api.ts";
import { formatDays } from "../wib.ts";
import { STAFF_ONLY, answerSiteError, mayUse, maskedLink, memberCommand, type SiteCommandOptions } from "./member.ts";
import type { Command } from "./types.ts";

export const EVENT_COUNT = 3;

export const EVENT_TEXT = {
  description: "Tiga event berikutnya dari situs GDGoC IPB",
  title: "Event berikutnya",
  ongoing: "sedang berlangsung",
  footer: "Tanggal dalam WIB",
  none: (programUrl: string) => `Belum ada event terjadwal. Lihat program GDGoC IPB di <${programUrl}>.`,
  what: "event",
};

/** The events that haven't ended, the earliest first, so one already running leads. */
export function upcomingEvents(events: readonly SiteEvent[], now: number, count = EVENT_COUNT): SiteEvent[] {
  return events
    .filter((event) => event.endsAt > now)
    .toSorted((a, b) => a.startsAt - b.startsAt || a.endsAt - b.endsAt)
    .slice(0, count);
}

export function eventEmbed(events: readonly SiteEvent[], programNames: ReadonlyMap<string, string>, now: number): APIEmbed {
  const lines = events.map((event) => {
    const when = formatDays(event.start, event.end) + (event.startsAt <= now ? ` · ${EVENT_TEXT.ongoing}` : "");
    return `**${maskedLink(event.title, event.url)}**\n${programNames.get(event.program) ?? event.program} · ${when}`;
  });
  return { title: EVENT_TEXT.title, color: COLORS.blue, description: lines.join("\n\n"), footer: { text: EVENT_TEXT.footer } };
}

/**
 * `/event`: the next three events, for the whole channel once the member commands are
 * public. When the site fails, only the caller hears it.
 */
export function createEvent({ siteUrl, isPublic, siteApi, now = Date.now }: SiteCommandOptions): Command {
  return {
    data: memberCommand("event", EVENT_TEXT.description, isPublic).toJSON(),

    async execute(interaction, { log }) {
      if (!mayUse(interaction, isPublic)) {
        await interaction.reply({ content: STAFF_ONLY, flags: MessageFlags.Ephemeral });
        return;
      }
      // The site may take longer than the 3 seconds Discord waits for an answer.
      await interaction.deferReply(isPublic ? {} : { flags: MessageFlags.Ephemeral });
      let events: readonly SiteEvent[];
      let programNames: Map<string, string>;
      try {
        const [eventList, programList] = await Promise.all([siteApi.events(), siteApi.programs()]);
        events = upcomingEvents(eventList.events, now());
        programNames = new Map(programList.programs.map((program) => [program.id, program.name]));
      } catch (error) {
        await answerSiteError(interaction, error, EVENT_TEXT.what, log);
        return;
      }
      if (events.length === 0) await interaction.editReply({ content: EVENT_TEXT.none(`${siteUrl}/program`) });
      else await interaction.editReply({ embeds: [eventEmbed(events, programNames, now())] });
    },
  };
}
