import { MessageFlags, type APIEmbed } from "discord.js";
import type { ChatReport } from "../chat/chat.ts";
import type { FallbackReason } from "../chat/hermes.ts";
import type { ChatProvider } from "../config.ts";
import type { Health } from "../health.ts";
import type { ErrorEvent } from "../log.ts";
import { COLORS } from "../posts/render.ts";
import { EVERY_CHANNEL, type Pause } from "../store/store.ts";
import { formatDateTime } from "../wib.ts";
import { isStaff, notStaff, staffCommand } from "./staff.ts";
import type { Command } from "./types.ts";

const NAME = "status";
/** Past this many, the pauses are counted rather than listed, so the field stays under Discord's 1,024 characters. */
const MAX_PAUSES = 10;

/** What /status reads of the running bot, at each use. */
export interface BotStatus {
  health: Pick<Health, "uptimeSeconds" | "gatewayPingMs">;
  /** Unset while the chat is off. */
  chat: (ChatReport & { provider: ChatProvider }) | undefined;
  announcements: boolean;
  reminders: boolean;
  pauses: readonly Pause[];
  /** The newest first. */
  errors: readonly ErrorEvent[];
}

const PROVIDERS: Record<ChatProvider, string> = { anthropic: "Anthropic", chatgpt: "ChatGPT", openrouter: "OpenRouter", gemini: "Gemini", exosai: "ExosAI", hermes: "Hermes" };
const onOff = (on: boolean) => (on ? "nyala" : "mati");
const FALLBACKS: Record<FallbackReason, string> = {
  busy: "Hermes sedang penuh",
  unreachable: "Hermes tidak bisa dihubungi",
  rejected: "Hermes menolak HERMES_API_KEY",
  signin: "API key atau login model Hermes ditolak",
  plan: "paket model Hermes berakhir",
  billing: "saldo atau batas biaya model Hermes habis",
  quota: "model Hermes kena batas pemakaian",
  timeout: "Hermes terlalu lama",
  failed: "Hermes gagal menjawab",
};

export const STATUS_TEXT = {
  description: "Kondisi bot: uptime, chat, pengumuman, jeda, dan error terakhir",
  notStaff: notStaff(NAME),
  title: "Status bot",
  footer: "Waktu dalam WIB",
  bot: "Bot",
  up: (uptime: string, pingMs: number | null) => `Menyala ${uptime} · ping gateway ${pingMs === null ? "belum terukur" : `${pingMs} ms`}`,
  chat: "Chat",
  chatOff: "Mati",
  usage: (provider: ChatProvider, requests: number, limit: number) => `${PROVIDERS[provider]} · ${requests}/${limit} permintaan hari ini`,
  quotaErrors: (count: number) => `${count} kali kena batas kuota hari ini`,
  resting: (until: number) => `Istirahat sampai ${formatDateTime(until)}`,
  lastModel: (model: string | undefined) =>
    model ? `Model terakhir: \`${model.replace(/`/g, "")}\`` : "Belum ada jawaban sejak bot menyala",
  /** With Hermes (#236): which engine gave the last answer, and why ExosAI did. */
  lastEngine: (fallback: FallbackReason | undefined) => (fallback ? `Dijawab terakhir oleh ExosAI, cadangan: ${FALLBACKS[fallback]}` : "Dijawab terakhir oleh Hermes"),
  /** With images on (#251): the server's images today against its cap. */
  images: (made: number, limit: number) => `Gambar · ${made}/${limit} dibuat hari ini`,
  /** With web search on (#269): the server's searches today against its cap. */
  searches: (made: number, limit: number) => `Pencarian web · ${made}/${limit} hari ini`,
  automatic: "Pengumuman dan pengingat",
  automaticState: (announcements: boolean, reminders: boolean) => `Pengumuman ${onOff(announcements)}, pengingat ${onOff(reminders)}`,
  paused: "Jeda",
  noPauses: "Tidak ada",
  pause: ({ scope, pausedAt, pausedBy }: Pause) =>
    `${scope === EVERY_CHANNEL ? "Semua channel" : `<#${scope}>`} sejak ${formatDateTime(pausedAt)}, oleh <@${pausedBy}>`,
  morePauses: (count: number) => `dan ${count} lainnya`,
  errors: "Error terakhir",
  noErrors: "Tidak ada sejak bot menyala",
  error: ({ at, msg, errorClass }: ErrorEvent) => `${formatDateTime(at)} · \`${msg}\`${errorClass ? ` (${errorClass})` : ""}`,
};

/** `3 hari 2 jam`, `2 jam 15 menit`, `5 menit`: the two largest units, to the minute. */
export function formatUptime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} hari ${hours} jam` : `${days} hari`;
  if (hours > 0) return rest > 0 ? `${hours} jam ${rest} menit` : `${hours} jam`;
  return rest > 0 ? `${rest} menit` : "kurang dari semenit";
}

export function statusEmbed(status: BotStatus): APIEmbed {
  const { health, chat, pauses, errors } = status;
  const chatLines = chat
    ? [
        STATUS_TEXT.usage(chat.provider, chat.requests, chat.limit),
        ...(chat.quotaErrors > 0 ? [STATUS_TEXT.quotaErrors(chat.quotaErrors)] : []),
        ...(chat.restingUntil !== undefined ? [STATUS_TEXT.resting(chat.restingUntil)] : []),
        STATUS_TEXT.lastModel(chat.lastModel),
        ...(chat.provider === "hermes" && chat.lastModel !== undefined ? [STATUS_TEXT.lastEngine(chat.lastFallback)] : []),
        ...(chat.images ? [STATUS_TEXT.images(chat.images.made, chat.images.limit)] : []),
        ...(chat.searches ? [STATUS_TEXT.searches(chat.searches.made, chat.searches.limit)] : []),
      ]
    : [STATUS_TEXT.chatOff];
  const pauseLines = pauses.slice(0, MAX_PAUSES).map(STATUS_TEXT.pause);
  if (pauses.length > MAX_PAUSES) pauseLines.push(STATUS_TEXT.morePauses(pauses.length - MAX_PAUSES));
  return {
    title: STATUS_TEXT.title,
    color: COLORS.blue,
    fields: [
      { name: STATUS_TEXT.bot, value: STATUS_TEXT.up(formatUptime(health.uptimeSeconds), health.gatewayPingMs) },
      { name: STATUS_TEXT.chat, value: chatLines.join("\n") },
      { name: STATUS_TEXT.automatic, value: STATUS_TEXT.automaticState(status.announcements, status.reminders) },
      { name: STATUS_TEXT.paused, value: pauseLines.join("\n") || STATUS_TEXT.noPauses },
      { name: STATUS_TEXT.errors, value: errors.map(STATUS_TEXT.error).join("\n") || STATUS_TEXT.noErrors },
    ],
    footer: { text: STATUS_TEXT.footer },
  };
}

export interface StatusOptions {
  read: () => BotStatus;
  staffRoleIds?: readonly string[];
}

/**
 * `/status`: how the bot is doing, only for the staff member who asks. It only reads, so it
 * isn't posted to the staff log; the bot's log has it as every command.
 */
export function createStatus({ read, staffRoleIds = [] }: StatusOptions): Command {
  return {
    data: staffCommand(NAME, STATUS_TEXT.description).toJSON(),

    async execute(interaction) {
      if (!isStaff(interaction, staffRoleIds)) {
        await interaction.reply({ content: STATUS_TEXT.notStaff, flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({ embeds: [statusEmbed(read())], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    },
  };
}
