import { ChannelType, PermissionFlagsBits, type Guild } from "discord.js";
import { describe, expect, it } from "vitest";
import { formatChannels, parseChannelNotes, publicChannels, readChannelNotes } from "./channels.ts";

const EVERYONE = { id: "222222222222222222" };

/** A guild channel as discord.js caches it, with whether @everyone may view it. */
function channel(id: string, name: string, type: ChannelType, options: { visible?: boolean; topic?: string | null; parent?: { name: string; position: number }; position?: number; thread?: boolean } = {}) {
  return {
    id,
    name,
    type,
    topic: options.topic ?? null,
    position: options.position ?? 0,
    parent: options.parent ?? null,
    isThread: () => options.thread ?? false,
    permissionsFor: (role: unknown) => {
      expect(role).toBe(EVERYONE);
      return { has: (flag: bigint) => flag === PermissionFlagsBits.ViewChannel && (options.visible ?? true) };
    },
  };
}

function guild(channels: ReturnType<typeof channel>[]) {
  return { roles: { everyone: EVERYONE }, channels: { cache: new Map(channels.map((each) => [each.id, each])) } } as unknown as Pick<Guild, "channels" | "roles">;
}

describe("publicChannels (#128)", () => {
  const info = { name: "INFO", position: 0 };
  const chat = { name: "NGOBROL", position: 1 };

  it("lists only what @everyone can view, in the order members see it, with a topic or a description", () => {
    const list = publicChannels(
      guild([
        channel("3", "general", ChannelType.GuildText, { parent: chat, position: 0 }),
        channel("1", "announcements", ChannelType.GuildAnnouncement, { parent: info, position: 1, topic: "Kabar resmi" }),
        channel("2", "rules", ChannelType.GuildText, { parent: info, position: 0 }),
        channel("4", "core-team", ChannelType.GuildText, { parent: chat, position: 1, visible: false }),
        channel("5", "event-stage", ChannelType.GuildStageVoice, { parent: chat, position: 2 }),
        channel("6", "INFO", ChannelType.GuildCategory),
        channel("7", "a-thread", ChannelType.PublicThread, { thread: true }),
      ]),
      { rules: "peraturan server", general: "ngobrol santai", "core-team": "rahasia" },
    );
    expect(list).toEqual([
      { id: "2", name: "rules", type: "text", category: "INFO", about: "peraturan server" },
      { id: "1", name: "announcements", type: "announcement", category: "INFO", about: "Kabar resmi" },
      { id: "3", name: "general", type: "text", category: "NGOBROL", about: "ngobrol santai" },
      { id: "5", name: "event-stage", type: "stage", category: "NGOBROL", about: undefined },
    ]);
    expect(JSON.stringify(list)).not.toMatch(/core-team|rahasia/);
  });

  it("formats the list with ids for the prompt", () => {
    expect(formatChannels([{ id: "2", name: "rules", type: "text", category: "INFO", about: "peraturan server" }])).toBe("- #rules, id 2 (teks, kategori INFO): peraturan server");
    expect(formatChannels([])).toBe("Daftar channel sedang tidak tersedia.");
  });

  it("reads the descriptions in content/channels.md, which name no staff channel", async () => {
    expect(parseChannelNotes("<!-- x -->\n- general: ngobrol santai\nnot a line\n- info-lomba: info lomba")).toEqual({ general: "ngobrol santai", "info-lomba": "info lomba" });
    const notes = await readChannelNotes();
    expect(notes.perkenalan).toContain("memperkenalkan diri");
    expect(notes.announcements).toContain("kabar terbaru");
    expect(Object.keys(notes).join(" ")).not.toMatch(/core|staff|pengurus|admin/i);
  });
});
