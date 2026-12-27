import { ApplicationFlags, Client, GatewayIntentBits, Partials, Routes, type REST } from "discord.js";
import type { Logger } from "./log.ts";

/**
 * Guilds for slash commands and channels; GuildMessages and DirectMessages for mentions
 * and DMs (#6); the typing intents, not privileged, so the chat waits while someone is still
 * writing (#92). Without MessageContent, which the chat adds when it may read its channels,
 * Discord still sends the text of messages that mention the bot, reply to it or are sent
 * to it in a DM.
 */
export const INTENTS = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.DirectMessages,
  GatewayIntentBits.GuildMessageTyping,
  GatewayIntentBits.DirectMessageTyping,
];

/** The privileged intent for reading every message in the chat channels (ADR 0007). */
const MESSAGE_CONTENT = ApplicationFlags.GatewayMessageContent | ApplicationFlags.GatewayMessageContentLimited;

/**
 * Whether the Developer Portal lets the bot read message content. Discord refuses a
 * connection that asks for the intent without it, so the bot asks only when this says yes.
 */
export async function messageContentAllowed(rest: Pick<REST, "get">, log: Logger): Promise<boolean> {
  try {
    const app = (await rest.get(Routes.currentApplication())) as { flags?: number };
    if (((app.flags ?? 0) & MESSAGE_CONTENT) !== 0) return true;
    log.warn("the Message Content intent is off in the Discord Developer Portal, so the chat reads only messages for it");
  } catch (error) {
    log.warn("could not read the application's intents, so the chat reads only messages for it", { error });
  }
  return false;
}

export function createClient(options: { messageContent?: boolean; dmInbox?: boolean } = {}): Client {
  return new Client({
    // Reactions in DMs, not privileged, only for the DM inbox (gdgoc-web#945); those in servers are never asked for.
    intents: [...INTENTS, ...(options.messageContent ? [GatewayIntentBits.MessageContent] : []), ...(options.dmInbox ? [GatewayIntentBits.DirectMessageReactions] : [])],
    // DM channels are not cached, so discord.js needs partial channels to emit DMs. With partial messages it also tells of
    // edits and deletes of messages it no longer holds, which the DM inbox follows (gdgoc-web#929).
    partials: options.dmInbox ? [Partials.Channel, Partials.Message] : [Partials.Channel],
    // Nothing the bot sends pings @everyone, a role or a member unless it says so explicitly.
    allowedMentions: { parse: [] },
  });
}
