import { createHash } from "node:crypto";
import { escapeMarkdown, type APIEmbed } from "discord.js";
import { COLORS } from "../posts/render.ts";
import type { SiteEvent, SiteTask } from "../site/api.ts";
import { formatDateTime, formatDays } from "../wib.ts";

/** Mentions in a post notify no one unless a ping role is set. */
export const NO_PINGS = { parse: [] as [] };

const title = (text: string) => (text.length > 256 ? `${text.slice(0, 255)}…` : text);

/** An event's card: blue, the title linked to its program's page, the program and its days in WIB. */
export function eventCard(event: SiteEvent, programName: string | undefined): APIEmbed {
  const lines = [`${escapeMarkdown(programName ?? event.program)} · ${formatDays(event.start, event.end)}`];
  if (event.note) lines.push(escapeMarkdown(event.note));
  return { title: title(event.title), url: event.url, color: COLORS.blue, description: lines.join("\n"), footer: { text: "Tanggal dalam WIB" } };
}

/** A task's card: green, the title linked to the task, its cohort and the deadline in WIB. */
export function taskCard(task: SiteTask): APIEmbed {
  const cohort = task.cohort ? `${escapeMarkdown(task.cohort.name)} · ` : "";
  return { title: title(task.title), url: task.url, color: COLORS.green, description: `${cohort}Tenggat ${formatDateTime(task.dueAt)}` };
}

/** What a post is compared by: an update that leaves the card as it is isn't edited. */
export function cardSha256(card: APIEmbed): string {
  return createHash("sha256").update(JSON.stringify(card)).digest("hex");
}

/** A new post: the card, and the role on the first line when one is set, the only mention allowed. */
export function newPost(card: APIEmbed, pingRoleId: string | undefined) {
  return pingRoleId
    ? { content: `<@&${pingRoleId}>`, embeds: [card], allowedMentions: { parse: [] as [], roles: [pingRoleId] } }
    : { embeds: [card], allowedMentions: NO_PINGS };
}
