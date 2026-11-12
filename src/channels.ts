import type { APIEmbed, Client } from "discord.js";

/** Mentions in a post notify no one unless a ping role is set. */
export const NO_PINGS = { parse: [] as [] };

/** A post of one card, with the role on the first line when one is set, the only mention allowed. */
export function cardPost(card: APIEmbed, pingRoleId: string | undefined) {
  return pingRoleId
    ? { content: `<@&${pingRoleId}>`, embeds: [card], allowedMentions: { parse: [] as [], roles: [pingRoleId] } }
    : { embeds: [card], allowedMentions: NO_PINGS };
}

/** The channel, if the bot can post in it; otherwise an error saying so. */
export async function sendableChannel(client: Client<true>, channelId: string) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !channel.isSendable()) throw new Error("the bot can't post in this channel");
  return channel;
}
