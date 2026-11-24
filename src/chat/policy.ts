import type { ChannelSetting } from "../site/sync.ts";

/**
 * Where and how the chat reads (#129): `CHAT_CHANNEL_IDS` and the defaults, until staff save
 * channel settings on the website; from then on the pulled settings decide, per channel:
 * whether Gogo reads it, may chime in there, how lively it is, and a pause.
 */
export type Liveliness = "quiet" | "normal" | "lively";

export interface ChannelPolicy {
  /** Gogo reads the channel: it weighs messages there, answers those for it, and learns from them. */
  reads(channelId: string, now: number): boolean;
  /** Gogo may join in unasked there. */
  chimes(channelId: string, now: number): boolean;
  /**
   * Quiet: no chime-ins, short answers, no emoji in place of an answer nobody asked for.
   * Normal: as before the settings. Lively: chime-ins after half the cooldown.
   */
  liveliness(channelId: string, now: number): Liveliness;
  /** Whether the website's settings decide, rather than `CHAT_CHANNEL_IDS`. */
  configured(): boolean;
}

/** Whether a setting's pause holds now: until `pausedUntil`, or until staff resume it when that's null. */
export const pausedNow = (setting: Pick<ChannelSetting, "paused" | "pausedUntil">, now: number) => setting.paused && (setting.pausedUntil === null || now < setting.pausedUntil);

export function channelPolicy(channelIds: readonly string[], settings: () => ReadonlyMap<string, ChannelSetting> | undefined = () => undefined): ChannelPolicy {
  const setting = (channelId: string) => settings()?.get(channelId);
  const reads = (channelId: string, now: number) => {
    const configured = settings();
    if (!configured) return channelIds.includes(channelId);
    const each = configured.get(channelId);
    return each !== undefined && each.reads && !pausedNow(each, now);
  };
  const liveliness = (channelId: string, now: number): Liveliness => (settings() && reads(channelId, now) ? (setting(channelId)?.liveliness ?? "normal") : "normal");
  return {
    reads,
    chimes: (channelId, now) => {
      if (!settings()) return true;
      return reads(channelId, now) && setting(channelId)?.chimes === true && liveliness(channelId, now) !== "quiet";
    },
    liveliness,
    configured: () => settings() !== undefined,
  };
}
