import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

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
