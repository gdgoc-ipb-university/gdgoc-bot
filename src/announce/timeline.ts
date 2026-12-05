import { createHash } from "node:crypto";
import { escapeMarkdown, MessageFlags } from "discord.js";
import { NO_PINGS, sendableChannel } from "../channels.ts";
import type { SiteChanges, SiteEvent } from "../site/api.ts";
import type { PollOptions } from "./changes.ts";

/** At most one schedule message per program in this long. */
export const TIMELINE_COOLDOWN_MS = 24 * 3_600_000;

/** Set once the bot stored the schedules it first found, which it compares the later ones with. */
export const TIMELINE_BASELINE = "timeline-baseline";
/** When a schedule message the cooldown, a pause or a failure held back is to be tried; 0 for none. */
export const TIMELINE_DUE = "timeline-due";
/** A program's schedule as last announced, or as first found. */
export const timelineKey = (program: string) => `timeline:${program}`;
/** When the program's last schedule message went out. */
export const timelinePostedKey = (program: string) => `timeline-posted:${program}`;

/**
 * A program's schedule as the bot compares it: the days of its milestones, whatever their names, as a 48-bit number
 * the store's cursors can hold. A renamed step or a new note leaves it as it is; a step added, moved or removed doesn't.
 */
export function scheduleFingerprint(milestones: readonly SiteEvent[]): number {
  const days = milestones.map((milestone) => `${milestone.start}/${milestone.end}`).toSorted();
  return createHash("sha256").update(JSON.stringify(days)).digest().readUIntBE(0, 6);
}

/** The message: one line, the program's name and the page with its full schedule. */
export function timelineMessage(programName: string, scheduleUrl: string | null): string {
  const changed = `Jadwal **${escapeMarkdown(programName)}** diperbarui.`;
  return scheduleUrl ? `${changed} Cek tanggal terbarunya di ${scheduleUrl}` : changed;
}

/**
 * Says once that a program's schedule changed, rather than posting its milestones one by one (#199). It looks only
 * when `/changes` brings a milestone, or when a message held back is due: it then reads every event and compares
 * each program's fingerprint with the one stored. A program whose days differ gets one message in the events
 * channel, at most once in `TIMELINE_COOLDOWN_MS`; a change inside that wait goes out when it ends, if the days still
 * differ then. A paused channel waits the same way. A milestone starting or ending isn't in `/changes`, so it posts
 * nothing. The first look stores what it finds and posts nothing. Site errors propagate, so the poll keeps its cursor.
 */
export async function announceTimelines(options: PollOptions, changes: SiteChanges): Promise<void> {
  const { siteApi, store, config, log, now = Date.now } = options;
  const channelId = config.eventsChannelId;
  if (!channelId) return;
  const baseline = store.cursor(TIMELINE_BASELINE) !== undefined;
  const changed = changes.events.some((event) => event.kind === "milestone" && event.updatedAt !== null);
  const due = store.cursor(TIMELINE_DUE) ?? 0;
  if (baseline && !changed && (due === 0 || due > now())) return;

  const schedules = new Map<string, SiteEvent[]>();
  for (const event of (await siteApi.events()).events) {
    if (event.kind === "milestone") schedules.set(event.program, [...(schedules.get(event.program) ?? []), event]);
  }
  if (!baseline) {
    for (const [program, milestones] of schedules) store.setCursor(timelineKey(program), scheduleFingerprint(milestones));
    store.setCursor(TIMELINE_BASELINE, now());
    log.info("schedules noted, nothing announced", { programs: [...schedules.keys()] });
    return;
  }

  let nextDue = Infinity;
  for (const [program, milestones] of schedules) {
    const fingerprint = scheduleFingerprint(milestones);
    if (store.cursor(timelineKey(program)) === fingerprint) continue;
    const readyAt = (store.cursor(timelinePostedKey(program)) ?? 0) + TIMELINE_COOLDOWN_MS;
    if (now() < readyAt) {
      nextDue = Math.min(nextDue, readyAt);
      log.info("schedule change waits for the cooldown", { program, until: readyAt });
    } else if (store.isPaused(channelId)) {
      nextDue = Math.min(nextDue, now());
    } else if (await post(options, channelId, program)) {
      store.setCursor(timelineKey(program), fingerprint);
      store.setCursor(timelinePostedKey(program), now());
    } else {
      nextDue = Math.min(nextDue, now());
    }
  }
  store.setCursor(TIMELINE_DUE, Number.isFinite(nextDue) ? nextDue : 0);
}

/** Posts one program's message, without a link preview or a ping. False when it should be tried again. */
async function post({ client, siteApi, log }: PollOptions, channelId: string, program: string): Promise<boolean> {
  const listed = (await siteApi.programs()).programs.find((candidate) => candidate.id === program);
  try {
    const channel = await sendableChannel(client, channelId);
    const content = timelineMessage(listed?.name ?? program, listed ? (listed.scheduleUrl ?? listed.url) : null);
    const message = await channel.send({ content, flags: MessageFlags.SuppressEmbeds, allowedMentions: NO_PINGS });
    log.info("schedule change announced", { program, channelId, messageUrl: message.url });
    return true;
  } catch (error) {
    log.error("could not announce a schedule change", { program, channelId, error });
    return false;
  }
}
