import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  escapeMarkdown,
  type ChatInputCommandInteraction,
} from "discord.js";
import type { Logger } from "../log.ts";
import { SiteApiError, type SiteApi } from "../site/api.ts";

/** What every member command (/event, /tugas, /profil) is built with. */
export interface MemberCommandOptions {
  /** The site's origin, for links. */
  siteUrl: string;
  /**
   * MEMBER_COMMANDS_PUBLIC. Off while the bot reads the site's staging deployment: the
   * commands are for Manage Server only, and answer only the caller.
   */
  isPublic: boolean;
}

/** For the commands that read the site's bot API. */
export interface SiteCommandOptions extends MemberCommandOptions {
  siteApi: SiteApi;
  now?: () => number;
}

export const STAFF_ONLY = "Perintah ini masih khusus pengurus selama bot memakai data uji coba situs.";

/** A server command that, while not public, Discord shows only to Manage Server by default. */
export function memberCommand(name: string, description: string, isPublic: boolean): SlashCommandBuilder {
  const builder = new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
  return isPublic ? builder : builder.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
}

/**
 * While not public, Manage Server is checked again (Administrator includes it): a server
 * admin can open a command to more roles in Discord's settings, and the switch decides.
 */
export function mayUse(interaction: ChatInputCommandInteraction, isPublic: boolean): boolean {
  return isPublic || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) === true;
}

/** Whether the caller has the role, from the member Discord sent with the command. */
export function hasRole(interaction: ChatInputCommandInteraction, roleId: string): boolean {
  const roles = interaction.member?.roles;
  if (!roles) return false;
  return Array.isArray(roles) ? roles.includes(roleId) : roles.cache.has(roleId);
}

/** `[text](url)` with the text's Markdown escaped, so a title can't break the link or the bold around it. */
export function maskedLink(text: string, url: string): string {
  const label = escapeMarkdown(text.length > 200 ? `${text.slice(0, 199)}…` : text).replace(/[[\]]/g, "\\$&");
  return `[${label}](${url.replace(/\)/g, "%29")})`;
}

/** What the caller reads when the site's API fails; `what` is what they asked for. */
export function siteErrorText(error: SiteApiError, what: string): string {
  switch (error.kind) {
    case "rate_limited": {
      const seconds = error.retryAfterMs ? Math.ceil(error.retryAfterMs / 1000) : 0;
      return `Situs sedang menerima banyak permintaan. Coba lagi ${seconds ? `dalam ${seconds} detik` : "sebentar lagi"}.`;
    }
    case "unauthorized":
    case "request":
    case "invalid":
      return `Aku belum bisa membaca ${what} dari situs. Kabari pengurus, ya.`;
    default:
      return `Situs sedang tidak menjawab, jadi ${what} belum bisa ditampilkan. Coba lagi sebentar lagi.`;
  }
}

/**
 * Tells only the caller that the site failed, and logs why: a warning when it may pass
 * by itself, an error when someone has to fix the key or the site. A deferred reply the
 * whole channel would see is taken back first. Anything but a SiteApiError is thrown on.
 */
export async function answerSiteError(
  interaction: ChatInputCommandInteraction,
  error: unknown,
  what: string,
  log: Logger,
): Promise<void> {
  if (!(error instanceof SiteApiError)) throw error;
  const passes = error.kind !== "unauthorized" && error.kind !== "request" && error.kind !== "invalid";
  log[passes ? "warn" : "error"]("could not read the site", { kind: error.kind, status: error.status, error });
  const content = siteErrorText(error, what);
  if (interaction.ephemeral) {
    await interaction.editReply({ content });
  } else {
    await interaction.deleteReply();
    await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
  }
}
