import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction, type Client } from "discord.js";
import { NO_PINGS, sendableChannel } from "../channels.ts";
import type { LogFields, Logger } from "../log.ts";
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

/** One thing staff did, for the bot's log and the staff log channel. */
export interface StaffAction {
  /** The log event, such as `announcement sent`. */
  msg: string;
  /** Ids and links only, never what anyone wrote. */
  fields: LogFields;
  /** Who did what, and where, as the staff log channel reads it; its mentions ping no one. */
  line: string;
}

/**
 * Records what staff do: each action goes to the bot's log, and with `STAFF_LOG_CHANNEL_ID`
 * set also to that channel. A failure there is only logged, since the action is done.
 */
export function createStaffLog(channelId: string | undefined) {
  return async (client: Client<true>, log: Logger, action: StaffAction): Promise<void> => {
    log.info(action.msg, action.fields);
    if (!channelId) return;
    try {
      const channel = await sendableChannel(client, channelId);
      await channel.send({ content: action.line, allowedMentions: NO_PINGS });
    } catch (error) {
      log.error("could not post to the staff log channel", { channelId, error });
    }
  };
}

export type StaffLog = ReturnType<typeof createStaffLog>;
