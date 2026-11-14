import { escapeMarkdown, type APIEmbed, type Client } from "discord.js";
import { cardPost, sendableChannel } from "../channels.ts";
import type { Logger } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import type { SiteApi, SiteTask } from "../site/api.ts";
import type { Reminder, Store } from "../store/store.ts";
import { formatDateTime } from "../wib.ts";

export const HOUR_MS = 3_600_000;
/** How late a reminder still goes out, such as after the bot was down at its time. */
export const GRACE_MS = HOUR_MS;

/** When and where reminders go, and whom the last one pings. */
export interface RemindTargets {
  /** Hours before each deadline, one reminder each. The shortest is the last, and only it pings. */
  beforeHours: readonly number[];
  /** For tasks whose cohort has no channel of its own; unset, those aren't reminded. */
  tasksChannelId: string | undefined;
  /** Pinged by the last reminder of a community task; unset, it pings no one. */
  pingRoleId: string | undefined;
}

export interface RemindOptions {
  client: Client<true>;
  siteApi: SiteApi;
  store: Store;
  config: RemindTargets;
  log: Logger;
  now?: () => number;
}

/**
 * Brings the schedule in line with the open tasks on the site. `/tasks` is the whole
 * list, so a task missing from it has closed or gone, and its pending reminders are
 * cancelled, as are those for a deadline that moved or was removed. A task without a
 * deadline gets none. A sent reminder stays sent, and a reminder whose time had passed
 * when its task or deadline appeared is never sent.
 * Throws a SiteApiError when the site fails, leaving the schedule as it was.
 */
export async function syncReminders({ siteApi, store, config, log, now = Date.now }: RemindOptions): Promise<void> {
  const { tasks } = await siteApi.tasks();
  // A cohort's own channel, once the site creates it (gdgoc-web#244), wins over the tasks channel.
  const cohortChannels = new Map<string, string>();
  if (tasks.some((task) => task.cohort !== null)) {
    for (const cohort of (await siteApi.cohorts()).cohorts) if (cohort.discordChannelId) cohortChannels.set(cohort.id, cohort.discordChannelId);
  }
  const open = new Map<string, { task: SiteTask; channelId: string }>();
  for (const task of tasks) {
    const channelId = (task.cohort && cohortChannels.get(task.cohort.id)) ?? config.tasksChannelId;
    if (channelId) open.set(task.id, { task, channelId });
  }
  const time = now();

  for (const reminder of store.pendingReminders()) {
    const task = open.get(reminder.taskId)?.task;
    if (task?.dueAt === reminder.dueAt && config.beforeHours.includes(reminder.hoursBefore)) continue;
    store.saveReminder({ ...reminder, state: "cancelled", changedAt: time });
    const reason = !task
      ? "the task is no longer open"
      : task.dueAt === null
        ? "the deadline was removed"
        : task.dueAt !== reminder.dueAt
          ? "the deadline moved"
          : "no longer configured";
    log.info("reminder cancelled", { taskId: reminder.taskId, hoursBefore: reminder.hoursBefore, reason });
  }

  const last = Math.min(...config.beforeHours);
  for (const { task, channelId } of open.values()) {
    const { dueAt } = task;
    if (dueAt === null) continue;
    for (const hoursBefore of config.beforeHours) {
      const shows = {
        title: task.title,
        url: task.url,
        cohortName: task.cohort?.name ?? null,
        channelId,
        // Cohort roles aren't in Discord yet (gdgoc-web#244), so a cohort task's reminder pings no one for now.
        pingRoleId: hoursBefore === last && task.cohort === null ? (config.pingRoleId ?? null) : null,
      };
      const known = store.reminder(task.id, hoursBefore, dueAt);
      if (known?.state === "sent" || known?.state === "skipped") continue;
      if (known?.state === "pending") {
        const changed = (Object.keys(shows) as (keyof typeof shows)[]).some((key) => known[key] !== shows[key]);
        if (changed) store.saveReminder({ ...known, ...shows });
        continue;
      }
      // New, or cancelled before and back: a deadline moved back, a task opened again.
      const sendAt = dueAt - hoursBefore * HOUR_MS;
      const state = sendAt > time ? "pending" : "skipped";
      store.saveReminder({ taskId: task.id, hoursBefore, dueAt, sendAt, state, ...shows, messageId: null, changedAt: time });
      log.debug(state === "pending" ? "reminder scheduled" : "reminder not scheduled: its time has passed", {
        taskId: task.id,
        hoursBefore,
        sendAt,
      });
    }
  }
}

/**
 * Sends the pending reminders whose time has come. One more than an hour late, such as
 * after the bot was down, or past its deadline, is skipped, and so is one whose channel
 * staff paused: sent after the pause, it would come late and mislead. A failed send stays
 * pending and is tried again at the next call, within that hour.
 */
export async function sendDueReminders({ client, store, config, log, now = Date.now }: RemindOptions): Promise<void> {
  const last = Math.min(...config.beforeHours);
  for (const reminder of store.pendingReminders()) {
    const time = now();
    if (reminder.sendAt > time) break;
    const at = { taskId: reminder.taskId, hoursBefore: reminder.hoursBefore, channelId: reminder.channelId };
    if (time - reminder.sendAt > GRACE_MS || reminder.dueAt <= time) {
      store.saveReminder({ ...reminder, state: "skipped", changedAt: time });
      log.info("reminder skipped: its time passed more than an hour ago", { ...at, sendAt: reminder.sendAt });
      continue;
    }
    if (store.isPaused(reminder.channelId)) {
      store.saveReminder({ ...reminder, state: "skipped", changedAt: time });
      log.info("reminder skipped: its channel is paused", { ...at, sendAt: reminder.sendAt });
      continue;
    }
    try {
      const channel = await sendableChannel(client, reminder.channelId);
      const card = reminderCard(reminder, time, reminder.hoursBefore === last);
      const message = await channel.send(cardPost(card, reminder.pingRoleId ?? undefined));
      store.saveReminder({ ...reminder, state: "sent", messageId: message.id, changedAt: time });
      log.info("reminder sent", { ...at, messageUrl: message.url });
    } catch (error) {
      log.error("could not send a reminder", { ...at, error });
    }
  }
}

/** Yellow, or red for the last one: the title linked to the task, its cohort, the deadline in WIB and the time left. */
export function reminderCard(reminder: Reminder, now: number, isLast: boolean): APIEmbed {
  const cohort = reminder.cohortName ? `${escapeMarkdown(reminder.cohortName)} · ` : "";
  return {
    author: { name: "Pengingat tenggat" },
    title: reminder.title.length > 256 ? `${reminder.title.slice(0, 255)}…` : reminder.title,
    url: reminder.url,
    color: isLast ? COLORS.red : COLORS.yellow,
    description: `${cohort}Tenggat ${formatDateTime(reminder.dueAt)}\nTinggal ${timeLeft(reminder.dueAt - now)} lagi.`,
  };
}

/** `24 jam`, `1 jam 30 menit`, `45 menit`, to the minute. */
export function timeLeft(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} menit`;
  return rest === 0 ? `${hours} jam` : `${hours} jam ${rest} menit`;
}
