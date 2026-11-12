import { createHash } from "node:crypto";
import { escapeMarkdown, type APIEmbed } from "discord.js";
import { COLORS } from "../posts/render.ts";
import type { SiteEvent, SiteTask } from "../site/api.ts";
import { formatDateTime, formatDays } from "../wib.ts";

const title = (text: string) => (text.length > 256 ? `${text.slice(0, 255)}…` : text);

/** An event's card: blue, the title linked to its program's page, the program and its days in WIB. */
export function eventCard(event: SiteEvent, programName: string | undefined): APIEmbed {
  const lines = [`${escapeMarkdown(programName ?? event.program)} · ${formatDays(event.start, event.end)}`];
  if (event.note) lines.push(escapeMarkdown(event.note));
  return { title: title(event.title), url: event.url, color: COLORS.blue, description: lines.join("\n"), footer: { text: "Tanggal dalam WIB" } };
}

export const NO_DEADLINE = "Tanpa tenggat";

/** A task's card: green, the title linked to the task, its cohort and the deadline in WIB, or that it has none. */
export function taskCard(task: SiteTask): APIEmbed {
  const cohort = task.cohort ? `${escapeMarkdown(task.cohort.name)} · ` : "";
  const due = task.dueAt === null ? NO_DEADLINE : `Tenggat ${formatDateTime(task.dueAt)}`;
  return { title: title(task.title), url: task.url, color: COLORS.green, description: `${cohort}${due}` };
}

/** What a post is compared by: an update that leaves the card as it is isn't edited. */
export function cardSha256(card: APIEmbed): string {
  return createHash("sha256").update(JSON.stringify(card)).digest("hex");
}
