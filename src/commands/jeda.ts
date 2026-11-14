import { ChannelType, MessageFlags, type SlashCommandChannelOption } from "discord.js";
import { EVERY_CHANNEL, type Pause, type Store } from "../store/store.ts";
import { createStaffLog, isStaff, notStaff, staffCommand, type StaffLog } from "./staff.ts";
import type { Command } from "./types.ts";

const NAME = "jeda";

/** A pause's scope as staff read it. */
const where = (scope: string) => (scope === EVERY_CHANNEL ? "semua channel" : `<#${scope}>`);

export const JEDA_TEXT = {
  description: "Jeda atau lanjutkan pengumuman dan pengingat otomatis",
  start: "Jeda pengumuman dan pengingat otomatis di satu channel atau semua channel",
  end: "Akhiri jeda; pengumuman yang tertahan langsung dikirim",
  channel: "Channel-nya. Kosongkan untuk semua channel",
  notStaff: notStaff(NAME),
  off: "Pengumuman dan pengingat otomatis sedang mati, jadi tidak ada yang bisa dijeda.",
  started: (scope: string) =>
    `Pengumuman dan pengingat di ${where(scope)} dijeda. Postingan baru ditahan sampai jeda selesai, dan pengingat yang jatuh tempo selama jeda tidak dikirim.`,
  alreadyPaused: (scope: string) => `${scope === EVERY_CHANNEL ? "Semua channel" : `<#${scope}>`} sudah dijeda.`,
  ended: (scope: string, held: number) =>
    `Jeda di ${where(scope)} selesai.${held > 0 ? ` ${held} pengumuman yang tertahan dikirim sebentar lagi.` : ""}`,
  notPaused: (scope: string) => (scope === EVERY_CHANNEL ? "Tidak ada yang sedang dijeda." : `<#${scope}> tidak sedang dijeda.`),
  coveredByAll: (channelId: string) =>
    `<#${channelId}> ikut dijeda karena semua channel sedang dijeda. Jalankan /jeda selesai tanpa channel untuk mengakhirinya.`,
  stillPaused: "Tapi semua channel masih dijeda. Jalankan /jeda selesai tanpa channel untuk mengakhirinya.",
  paused: (pauses: readonly Pause[]) =>
    pauses.length === 0 ? "Sekarang tidak ada yang dijeda." : `Sekarang dijeda: ${pauses.map((pause) => where(pause.scope)).join(", ")}.`,
  staffLogStarted: (userId: string, scope: string) => `<@${userId}> menjeda pengumuman dan pengingat di ${where(scope)}`,
  staffLogEnded: (userId: string, scope: string) => `<@${userId}> mengakhiri jeda pengumuman dan pengingat di ${where(scope)}`,
};

export interface JedaOptions {
  /** The store, while announcements are on; without it there is nothing to pause. */
  store: Store | undefined;
  /** Polls the site now, so posts held for a pause that ended go out. */
  wake?: () => void;
  staffLog?: StaffLog;
  staffRoleIds?: readonly string[];
  now?: () => number;
}

const channelOption = (option: SlashCommandChannelOption) =>
  option.setName("channel").setDescription(JEDA_TEXT.channel).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);

/**
 * `/jeda mulai` and `/jeda selesai`: staff pause the automatic announcements and reminders
 * in a channel, or in every channel without one, and end the pause. The pauses live in the
 * store, so they outlast a restart. Each answer, only for the caller, says what is paused now.
 */
export function createJeda({ store, wake = () => {}, staffLog = createStaffLog(undefined), staffRoleIds = [], now = Date.now }: JedaOptions): Command {
  return {
    data: staffCommand(NAME, JEDA_TEXT.description)
      .addSubcommand((sub) => sub.setName("mulai").setDescription(JEDA_TEXT.start).addChannelOption(channelOption))
      .addSubcommand((sub) => sub.setName("selesai").setDescription(JEDA_TEXT.end).addChannelOption(channelOption))
      .toJSON(),

    async execute(interaction, { log }) {
      if (!isStaff(interaction, staffRoleIds)) {
        await interaction.reply({ content: JEDA_TEXT.notStaff, flags: MessageFlags.Ephemeral });
        return;
      }
      // The staff log is posted before the answer, which can take longer than the 3 seconds
      // Discord waits for one. Deferred first, so a deferral that comes too late changes nothing.
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const answer = async (content: string) => {
        await interaction.editReply({ content, allowedMentions: { parse: [] } });
      };
      if (!store) return answer(JEDA_TEXT.off);

      const userId = interaction.user.id;
      const scope = interaction.options.getChannel("channel")?.id ?? EVERY_CHANNEL;
      const record = (msg: string, line: string, fields: Record<string, unknown> = {}) =>
        staffLog(interaction.client, log, { msg, fields: { userId, scope, ...fields }, line });

      if (interaction.options.getSubcommand() === "mulai") {
        if (!store.pause({ scope, pausedBy: userId, pausedAt: now() })) {
          return answer(`${JEDA_TEXT.alreadyPaused(scope)}\n${JEDA_TEXT.paused(store.pauses())}`);
        }
        await record("announcements paused", JEDA_TEXT.staffLogStarted(userId, scope));
        return answer(`${JEDA_TEXT.started(scope)}\n${JEDA_TEXT.paused(store.pauses())}`);
      }

      // Without a channel, every pause ends, each channel's own too.
      const ended = store.endPauses(scope === EVERY_CHANNEL ? undefined : scope);
      // A channel can still be paused by the pause of every channel.
      const covered = scope !== EVERY_CHANNEL && store.isPaused(scope);
      if (ended === 0) return answer(covered ? JEDA_TEXT.coveredByAll(scope) : `${JEDA_TEXT.notPaused(scope)}\n${JEDA_TEXT.paused(store.pauses())}`);
      const held = store.heldPosts().filter((post) => !store.isPaused(post.channelId)).length;
      if (held > 0) wake();
      await record("announcements resumed", JEDA_TEXT.staffLogEnded(userId, scope), { ended, held });
      return answer(`${JEDA_TEXT.ended(scope, held)}\n${covered ? JEDA_TEXT.stillPaused : JEDA_TEXT.paused(store.pauses())}`);
    },
  };
}
