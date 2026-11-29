import type { ChannelSetting } from "../site/sync.ts";

/**
 * Where and how the chat reads (#129): `CHAT_CHANNEL_IDS` and the defaults, until staff save
 * channel settings on the website; from then on the pulled settings decide, per channel:
 * whether Gogo reads it, may chime in there, how lively it is, and a pause. The settings only
 * ever open a channel @everyone can view now, never one made private since.
 *
 * A private channel with no setting from the site, which it never gets because only public
 * channels reach the site's list, stays with `CHAT_CHANNEL_IDS`: a staff test channel such as
 * #bot-testing keeps working as it did before the settings (#143, ADR 0017).
 */
export type Liveliness = "quiet" | "normal" | "lively";

export interface ChannelPolicy {
  /** Gogo reads the channel: it weighs messages there, answers those for it, and learns from them. */
  reads(channelId: string, now: number): boolean;
  /** Gogo may join in unasked there. */
  chimes(channelId: string, now: number): boolean;
  /**
   * Quiet: no chime-ins, short answers, no emoji in place of an answer nobody asked for.
   * Normal: as before the settings. Lively: chime-ins after half the cooldown, and an emoji
   * rather than silence when it may join in.
   */
  liveliness(channelId: string, now: number): Liveliness;
  /** Whether the website's settings decide, rather than `CHAT_CHANNEL_IDS`. */
  configured(): boolean;
}

/** Whether a setting's pause holds now: until `pausedUntil`, or until staff resume it when that's null. */
export const pausedNow = (setting: Pick<ChannelSetting, "paused" | "pausedUntil">, now: number) => setting.paused && (setting.pausedUntil === null || now < setting.pausedUntil);

/** `isPublic` says whether @everyone can view the channel now, from the server's current channel list. */
export function channelPolicy(
  channelIds: readonly string[],
  settings: () => ReadonlyMap<string, ChannelSetting> | undefined = () => undefined,
  isPublic: (channelId: string) => boolean = () => true,
): ChannelPolicy {
  const setting = (channelId: string) => settings()?.get(channelId);
  /** Whether `CHAT_CHANNEL_IDS` decides for this channel: before the settings, or for a private channel they never set. */
  const envDecides = (channelId: string) => {
    const configured = settings();
    return !configured || (!configured.has(channelId) && !isPublic(channelId));
  };
  const reads = (channelId: string, now: number) => {
    if (envDecides(channelId)) return channelIds.includes(channelId);
    const each = setting(channelId);
    return each !== undefined && each.reads && !pausedNow(each, now) && isPublic(channelId);
  };
  const liveliness = (channelId: string, now: number): Liveliness => (!envDecides(channelId) && reads(channelId, now) ? (setting(channelId)?.liveliness ?? "normal") : "normal");
  return {
    reads,
    chimes: (channelId, now) => {
      if (envDecides(channelId)) return true;
      return reads(channelId, now) && setting(channelId)?.chimes === true && liveliness(channelId, now) !== "quiet";
    },
    liveliness,
    configured: () => settings() !== undefined,
  };
}
