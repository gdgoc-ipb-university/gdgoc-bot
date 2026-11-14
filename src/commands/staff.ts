import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { hasRole } from "./member.ts";

/** Who asked, as Discord sent it with the command, button or form. */
type Caller = Pick<ChatInputCommandInteraction, "memberPermissions" | "member">;

/** What only staff may use, said to anyone else and only to them. */
export const notStaff = (command: string) => `Maaf, /${command} khusus pengurus, ya.`;

/**
 * A server command Discord shows to everyone: who is staff is a setting, which Discord's
 * default permissions can't follow, so the bot checks it at every use.
 */
export function staffCommand(name: string, description: string): SlashCommandBuilder {
  return new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
}

/**
 * Staff: anyone with Manage Server (Administrator includes it), or with one of the staff
 * roles (`STAFF_ROLE_IDS`, the Core Team role in the chapter server).
 */
export function isStaff(caller: Caller, staffRoleIds: readonly string[]): boolean {
  if (caller.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  return staffRoleIds.some((roleId) => hasRole(caller, roleId));
}
