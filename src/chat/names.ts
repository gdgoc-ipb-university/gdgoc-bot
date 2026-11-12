import type { GuildMember, Message, User } from "discord.js";
import { setTimeout as sleep } from "node:timers/promises";
import { cleanQuestion } from "./prompt.ts";

/** A name labels a message; longer ones are cut. */
export const NAME_LIMIT = 32;
/** How long a request waits for Discord to name the speakers it hasn't cached. */
export const NAME_LOOKUP_MS = 2_000;

/** The name someone shows in the server, never their username: the nickname, else the global display name. */
export function displayName(member: Pick<GuildMember, "nickname"> | null | undefined, user: Pick<User, "globalName">): string | undefined {
  return member?.nickname ?? user.globalName ?? undefined;
}

/**
 * Names for the people in a history and the one asking, as the model may see them (ADR 0007):
 * each display name, masked like a message and cut short, or `Orang N` without one. Two
 * alike get a number. Speakers the cache doesn't know are fetched, within a time limit.
 */
export async function nameSpeakers(message: Message, speakers: readonly string[]): Promise<(id: string) => string> {
  const order = [...new Set([...speakers, message.author.id])];
  const found = new Map<string, string | undefined>([[message.author.id, displayName(message.member, message.author)]]);
  const { guild } = message;
  const missing = order.filter((id) => !found.has(id));
  if (guild && missing.length > 0) {
    const lookups = missing.map(async (id) => {
      const member = guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => undefined));
      found.set(id, member && displayName(member, member.user));
    });
    await Promise.race([Promise.all(lookups), sleep(NAME_LOOKUP_MS, undefined, { ref: false })]);
  }

  const names = new Map<string, string>();
  const taken = new Map<string, number>();
  let unnamed = 0;
  for (const id of order) {
    const name = cleanName(found.get(id) ?? "", message.client.user.id) || `Orang ${++unnamed}`;
    const seen = (taken.get(name.toLowerCase()) ?? 0) + 1;
    taken.set(name.toLowerCase(), seen);
    names.set(id, seen > 1 ? `${name} (${seen})` : name);
  }
  return (id) => names.get(id) ?? "Orang";
}

function cleanName(name: string, botId: string): string {
  return cleanQuestion(name.replace(/\s+/g, " "), botId).slice(0, NAME_LIMIT).trim();
}
