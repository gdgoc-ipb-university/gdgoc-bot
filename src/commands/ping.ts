import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { Command } from "./types.ts";

export const ping: Command = {
  data: new SlashCommandBuilder().setName("ping").setDescription("Cek bot aktif dan seberapa cepat ia menjawab").toJSON(),

  async execute(interaction) {
    // Only the caller sees it, so a quick check doesn't clutter the channel.
    const response = await interaction.reply({ content: "Pong!", flags: MessageFlags.Ephemeral, withResponse: true });
    const sentAt = response.resource?.message?.createdTimestamp;
    await interaction.editReply(
      formatPing({
        gatewayMs: interaction.client.ws.ping,
        roundTripMs: sentAt === undefined ? undefined : sentAt - interaction.createdTimestamp,
      }),
    );
  },
};

/** Both timestamps come from Discord's snowflakes, so the round trip has no clock skew. */
export function formatPing({ gatewayMs, roundTripMs }: { gatewayMs: number; roundTripMs: number | undefined }): string {
  const known = (ms: number | undefined): ms is number => ms !== undefined && Number.isFinite(ms) && ms >= 0;
  const gateway = known(gatewayMs) ? `${Math.round(gatewayMs)} ms` : "belum terukur";
  const roundTrip = known(roundTripMs) ? `${Math.round(roundTripMs)} ms` : "belum terukur";
  return `Pong! Gateway ${gateway}, bolak-balik ${roundTrip}.`;
}
