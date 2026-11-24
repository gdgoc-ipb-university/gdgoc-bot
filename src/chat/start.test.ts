import { DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "../log.ts";
import { openStore } from "../store/store.ts";
import { memoryLogLine, sweepLeavers } from "./start.ts";

const GUILD = "222222222222222222";
const STAYED = "555555555555555555";
const LEFT = "666666666666666666";
const UNSURE = "777777777777777777";

describe("sweepLeavers (#100)", () => {
  it("deletes the notes of members Discord no longer knows in the server, and keeps the rest when it can't tell", async () => {
    const store = openStore(":memory:");
    for (const id of [STAYED, LEFT, UNSURE]) store.saveNote(id, "Track Web.", 0);
    // Teachers too (#127).
    for (const id of [STAYED, LEFT]) store.addTeacher(id, "200000000000000009", 0);
    const unknown = new DiscordAPIError({ code: RESTJSONErrorCodes.UnknownMember, message: "Unknown Member" }, RESTJSONErrorCodes.UnknownMember, 404, "GET", "/guilds/x/members/y", {});
    const fetch = vi.fn(async ({ user: id, force }: { user: string; force: boolean }) => {
      expect(force).toBe(true);
      if (id === LEFT) throw unknown;
      if (id === UNSURE) throw new Error("socket hang up");
      return {};
    });
    const client = { guilds: { cache: new Map([[GUILD, { members: { fetch } }]]) } } as never;
    const lines: string[] = [];
    expect(await sweepLeavers(client, GUILD, store, createLogger({ level: "info", write: (line) => void lines.push(line) }))).toBe(2);
    expect(store.noteOwners()).toEqual([STAYED, UNSURE]);
    expect(store.teachers().map((teacher) => teacher.userId)).toEqual([STAYED]);
    expect(lines.join("")).not.toContain(LEFT);
  });
});

describe("memoryLogLine (#118)", () => {
  it("says what changed and whether staff or a member gave it, never who", () => {
    expect(memoryLogLine({ action: "save", fact: { id: 3, text: "Ngumpul tiap `Jumat`.", topic: "kebiasaan", source: "member" } })).toBe(
      "Gogo menyimpan ingatan #3 [kebiasaan] (dari member): Ngumpul tiap 'Jumat'.",
    );
    // Staff's changes with /ingatan say which staff member.
    expect(memoryLogLine({ action: "forget", fact: { id: 4, text: "Maskot bebek.", topic: "maskot", source: "staff" } }, "200000000000000009")).toBe("<@200000000000000009> menghapus ingatan #4 [maskot] (dari pengurus): Maskot bebek.");
  });
});
