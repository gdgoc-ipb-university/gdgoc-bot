import { MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import { openStore } from "../store/store.ts";
import { MEMORI_TEXT, createMemori } from "./memori.ts";
import { memberInteraction } from "./test-interaction.ts";

const ME = "555555555555555555";
const AT = Date.parse("2026-11-23T10:00:00Z");

function run(sub: string, options: { staff?: boolean; isPublic?: boolean; notes?: ReturnType<typeof openStore> | null; canKeep?: boolean } = {}) {
  const store = options.notes === undefined ? openStore(":memory:") : options.notes;
  const command = createMemori({ siteUrl: "https://www.example.com", isPublic: options.isPublic ?? true, notes: store ?? undefined, canKeep: options.canKeep, now: () => AT });
  const interaction = memberInteraction({ staff: options.staff, commandName: "memori" });
  Object.assign(interaction, { user: { id: ME }, options: { getSubcommand: () => sub } });
  return { store, interaction, done: command.execute(interaction, { log: undefined as never }) };
}

const replied = (interaction: ReturnType<typeof memberInteraction>) => (interaction.reply.mock.calls[0] as unknown as [{ content: string; flags: number }])[0];

describe("/memori", () => {
  it("turns memory on, with what it keeps, how to see or stop it, and the line for minors, only for the caller", async () => {
    const { store, interaction, done } = run("otomatis");
    await done;
    expect(store?.memberNote(ME)).toMatchObject({ mode: "otomatis", note: undefined });
    const { content, flags } = replied(interaction);
    expect(flags).toBe(MessageFlags.Ephemeral);
    expect(content).toBe(MEMORI_TEXT.turnedAuto);
    expect(content).toContain("/memori lihat");
    expect(content).toContain("Kalau kamu di bawah 18 tahun, minta izin orang tua dulu ya.");
  });

  it("shows the note exactly as stored, and deletes it keeping the mode", async () => {
    const store = openStore(":memory:");
    store.saveNote(ME, "Track Web. Tim `Nusantara`.", AT);
    const shown = run("lihat", { notes: store });
    await shown.done;
    expect(replied(shown.interaction).content).toBe("Mode memorimu manual. Catatan Gogo tentangmu:\n```\nTrack Web. Tim 'Nusantara'.\n```");
    const cleared = run("hapus", { notes: store });
    await cleared.done;
    expect(replied(cleared.interaction).content).toBe(MEMORI_TEXT.cleared("manual"));
    expect(store.memberNote(ME)).toMatchObject({ mode: "manual", note: undefined });
    const again = run("hapus", { notes: store });
    await again.done;
    expect(replied(again.interaction).content).toBe(MEMORI_TEXT.nothingToClear);
  });

  it("turns memory off and deletes the note", async () => {
    const store = openStore(":memory:");
    store.saveNote(ME, "Track Web.", AT);
    const { interaction, done } = run("mati", { notes: store });
    await done;
    expect(store.memberNote(ME)).toBeUndefined();
    expect(replied(interaction).content).toBe(MEMORI_TEXT.turnedOff(true));
    const shown = run("lihat", { notes: store });
    await shown.done;
    expect(replied(shown.interaction).content).toBe(MEMORI_TEXT.none);
  });

  it("still shows, deletes and turns off a note when the chat no longer writes them, but won't turn memory on", async () => {
    const store = openStore(":memory:");
    store.saveNote(ME, "Track Web.", AT);
    const on = run("otomatis", { notes: store, canKeep: false });
    await on.done;
    expect(replied(on.interaction).content).toBe(MEMORI_TEXT.unavailable);
    const shown = run("lihat", { notes: store, canKeep: false });
    await shown.done;
    expect(replied(shown.interaction).content).toContain("Track Web.");
    const off = run("mati", { notes: store, canKeep: false });
    await off.done;
    expect(store.memberNote(ME)).toBeUndefined();
  });

  it("says memory is unavailable without the chat's notes, and stays staff-only while member commands are", async () => {
    const off = run("manual", { notes: null });
    await off.done;
    expect(replied(off.interaction).content).toBe(MEMORI_TEXT.unavailable);
    const closed = run("manual", { isPublic: false });
    await closed.done;
    expect(closed.store?.memberNote(ME)).toBeUndefined();
  });
});
