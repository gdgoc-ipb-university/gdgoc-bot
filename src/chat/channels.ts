import { readFile } from "node:fs/promises";
import { ChannelType, PermissionFlagsBits, type Guild, type GuildBasedChannel } from "discord.js";

/**
 * The chapter server's public channels, for the chat to point people to the right place
 * (#128): only those @everyone can view, never a staff or private one. Read from Discord's
 * cache, with a description from `content/channels.md` where a channel has no topic.
 */

export interface PublicChannel {
  id: string;
  name: string;
  type: "text" | "announcement" | "forum" | "voice" | "stage";
  category: string | undefined;
  /** Its topic, or else its description from `content/channels.md`. */
  about: string | undefined;
}

const TYPES: Partial<Record<ChannelType, PublicChannel["type"]>> = {
  [ChannelType.GuildText]: "text",
  [ChannelType.GuildAnnouncement]: "announcement",
  [ChannelType.GuildForum]: "forum",
  [ChannelType.GuildVoice]: "voice",
  [ChannelType.GuildStageVoice]: "stage",
};

export const CHANNEL_NOTES = new URL("../../content/channels.md", import.meta.url);

/** `content/channels.md`'s descriptions by channel name: lines of `- name: description`. */
export function parseChannelNotes(text: string): Record<string, string> {
  const notes: Record<string, string> = {};
  for (const [, name, about] of text.matchAll(/^- ([\p{L}\p{N}_-]+): (.+)$/gmu)) if (name && about) notes[name] = about.trim();
  return notes;
}

export async function readChannelNotes(file: URL = CHANNEL_NOTES): Promise<Record<string, string>> {
  return parseChannelNotes(await readFile(file, "utf8"));
}

/**
 * The guild's channels @everyone may view, in the order members see them: by category, then
 * position. Threads and categories are left out, and so is any channel whose overwrites (its
 * own or its category's) keep @everyone from viewing it.
 */
export function publicChannels(guild: Pick<Guild, "channels" | "roles">, notes: Readonly<Record<string, string>> = {}): PublicChannel[] {
  const everyone = guild.roles.everyone;
  const listed: { channel: GuildBasedChannel; entry: PublicChannel }[] = [];
  for (const channel of guild.channels.cache.values()) {
    const type = TYPES[channel.type];
    if (!type || channel.isThread()) continue;
    if (channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel) !== true) continue;
    const topic = "topic" in channel && typeof channel.topic === "string" ? channel.topic.replace(/\s+/g, " ").trim() : "";
    listed.push({ channel, entry: { id: channel.id, name: channel.name, type, category: channel.parent?.name, about: topic || notes[channel.name] } });
  }
  const position = (channel: GuildBasedChannel) => ("position" in channel && typeof channel.position === "number" ? channel.position : 0);
  return listed
    .sort((a, b) => position(a.channel.parent ?? a.channel) - position(b.channel.parent ?? b.channel) || position(a.channel) - position(b.channel))
    .map(({ entry }) => entry);
}

const TYPE_NAMES: Record<PublicChannel["type"], string> = { text: "teks", announcement: "pengumuman", forum: "forum", voice: "voice", stage: "stage" };

/** The list as the prompt reads it, fenced as data: one line per channel with its id, from which the model writes `<#id>`. */
export function formatChannels(channels: readonly PublicChannel[]): string {
  if (channels.length === 0) return "Daftar channel sedang tidak tersedia.";
  return channels.map(({ id, name, type, category, about }) => `- #${name}, id ${id} (${TYPE_NAMES[type]}${category ? `, kategori ${category}` : ""})${about ? `: ${about}` : ""}`).join("\n");
}
