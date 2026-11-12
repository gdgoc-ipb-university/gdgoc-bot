import { Client, GatewayIntentBits, Partials } from "discord.js";

/**
 * Guilds for slash commands and channels; GuildMessages and DirectMessages for mentions
 * and DMs (#6). No privileged intent: without MessageContent, Discord still sends the
 * text of messages that mention the bot, reply to it or are sent to it in a DM.
 */
export const INTENTS = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages];

export function createClient(): Client {
  return new Client({
    intents: INTENTS,
    // DM channels are not cached, so discord.js needs partial channels to emit DMs.
    partials: [Partials.Channel],
    // Nothing the bot sends pings @everyone, a role or a member unless it says so explicitly.
    allowedMentions: { parse: [] },
  });
}
