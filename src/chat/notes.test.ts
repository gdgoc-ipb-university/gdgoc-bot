import { describe, expect, it } from "vitest";
import { mayWrite, mergeNote, noteInstruction, publicNote } from "./notes.ts";
import { NOTE_LIMIT } from "./prompt.ts";

describe("noteInstruction (#100)", () => {
  it.each([
    ["gogo, ingat ya aku di track Web", "remember"],
    ["tolong inget aku pakai Next.js", "remember"],
    ["catat ya, timku Nusantara", "remember"],
    ["simpan kalau aku suka jawaban singkat", "remember"],
    ["lupakan soal tim ya", "forget"],
    ["hapus yang soal proyek", "forget"],
    ["gogo, ingat nggak aku kemarin nanya apa?", undefined],
    ["ingatkah kamu soal timku?", undefined],
    ["masih ingat aku di track apa?", undefined],
    ["apa kamu ingat aku?", undefined],
    ["aku lagi bikin landing page pakai Next.js", undefined],
  ])("reads %j as %s", (text, instruction) => {
    expect(noteInstruction(text)).toBe(instruction);
  });
});

describe("mayWrite", () => {
  it("lets otomatis write freely, manual only on an instruction, and mati only on 'remember'", () => {
    expect([mayWrite("otomatis", undefined), mayWrite("manual", undefined), mayWrite("manual", "forget"), mayWrite("mati", "remember"), mayWrite("mati", "forget"), mayWrite("mati", undefined)]).toEqual([
      true,
      false,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("DM lines", () => {
  const note = "Track Web.\n[DM] Lagi siapin beasiswa.";

  it("leaves them out of what a public channel sees", () => {
    expect(publicNote(note)).toBe("Track Web.");
    expect(publicNote("[DM] Rahasia.")).toBeUndefined();
  });

  it("keeps them after what the model wrote in a channel, as many as fit", () => {
    expect(mergeNote("Track Web.\nTim Nusantara.", note, false)).toBe("Track Web.\nTim Nusantara.\n[DM] Lagi siapin beasiswa.");
    const full = "a".repeat(NOTE_LIMIT - 5);
    expect(mergeNote(full, note, false)).toBe(full);
    expect(mergeNote("", note, false)).toBe("");
  });

  it("marks what's new in a DM as told there, and keeps the shared lines as they were", () => {
    expect(mergeNote("Track Web.\nLagi siapin beasiswa.\nSuka jawaban singkat.", "Track Web.", true)).toBe("Track Web.\n[DM] Lagi siapin beasiswa.\n[DM] Suka jawaban singkat.");
  });
});
