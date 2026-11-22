import { describe, expect, it } from "vitest";
import { mayWrite, mergeNote, noteInstruction, publicNote } from "./notes.ts";
import { NOTE_LIMIT } from "./prompt.ts";

describe("noteInstruction (#100)", () => {
  it.each([
    ["gogo, ingat ya aku di track Web", "remember"],
    ["tolong inget aku pakai Next.js", "remember"],
    ["catat ya, timku Nusantara", "remember"],
    ["catet ya aku di track Mobile", "remember"],
    ["catetin dong timku Garuda", "remember"],
    ["simpan kalau aku suka jawaban singkat", "remember"],
    ["simpen ya, aku suka bahasa Inggris", "remember"],
    ["remember that I'm on the Web track", "remember"],
    ["Gogo, please remember I use Flutter", "remember"],
    // A request to remember said first wins over a "hapus" later in it.
    ["ingat ya, aku udah hapus project lama, sekarang bikin app Flutter", "remember"],
    ["lupakan soal tim ya", "forget"],
    ["lupain yang soal tim", "forget"],
    ["lupakanlah soal proyek lama", "forget"],
    ["hapusin soal tim", "forget"],
    ["hapus yang soal proyek", "forget"],
    ["forget my team", "forget"],
    ["lupakan semua tentangku", "forget-all"],
    ["hapus aja semuanya ya", "forget-all"],
    ["lupain aja semua", "forget-all"],
    ["lupakan catatanku semua", "forget-all"],
    ["gogo, ingat ya aku di track Web", "remember"],
    ["ingat ya, aku suka jawaban singkat ya?", "remember"],
    ["hapus semuanya ya", "forget-all"],
    ["forget everything", "forget-all"],
  ])("reads %j as %s", (text, instruction) => {
    expect(noteInstruction(text)).toBe(instruction);
  });

  it.each([
    "gogo, ingat nggak aku kemarin nanya apa?",
    "ingatkah kamu soal timku?",
    "masih ingat aku di track apa?",
    "apa kamu ingat aku?",
    "kamu inget apa aja tentang aku?",
    "gogo inget aku nggak?",
    "gimana cara simpan data ke Firestore?",
    "aku lagi bikin landing page pakai Next.js",
    "kapan final Tech League?",
    "ingat nggak aku kemarin nanya apa",
    "inget ga sih kapan DevFest",
    "gimana cara simpan data ke Firestore",
    "kamu inget apa aja tentang aku ya?",
    "cara simpan file di drive gimana ya?",
    "cara hapus akun gimana?",
    "masih inget timku apa",
    "apa kamu inget aku",
    "do you remember my team?",
  ])("reads %j as no instruction", (text) => {
    expect(noteInstruction(text)).toBeUndefined();
  });
});

it("matches the bot's name literally, whatever characters it has", () => {
  expect(noteInstruction("go.go ingat ya aku di track Web", "go.go")).toBe("remember");
  expect(() => noteInstruction("(gogo) ingat ya", "(gogo")).not.toThrow();
});

describe("mayWrite", () => {
  it("lets otomatis write freely, manual only on an instruction, and mati only on 'remember'", () => {
    expect([mayWrite("otomatis", undefined), mayWrite("manual", undefined), mayWrite("manual", "forget"), mayWrite("manual", "forget-all"), mayWrite("mati", "remember"), mayWrite("mati", "forget"), mayWrite("mati", undefined)]).toEqual([
      true,
      false,
      true,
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

  it("keeps them after what the model wrote in a channel", () => {
    expect(mergeNote("Track Web.\nTim Nusantara.", note, false)).toBe("Track Web.\nTim Nusantara.\n[DM] Lagi siapin beasiswa.");
  });

  it("keeps them when a channel rewrite empties the rest, and drops them only when told to forget everything", () => {
    const before = "Tim Nusantara.\n[DM] Lagi siapin beasiswa.";
    expect(mergeNote("", before, false)).toBe("[DM] Lagi siapin beasiswa.");
    expect(mergeNote("", before, false, true)).toBe("");
  });

  it("gives each side at least half the limit when both don't fit", () => {
    const told = Array.from({ length: 8 }, (_, i) => `[DM] Fakta rahasia nomor ${i} yang cukup panjang untuk mengisi.`).join("\n");
    const shown = Array.from({ length: 12 }, (_, i) => `Fakta umum nomor ${i} yang juga cukup panjang ya.`).join("\n");
    const merged = mergeNote(shown, `Track Web.\n${told}`, false);
    expect(merged.length).toBeLessThanOrEqual(NOTE_LIMIT);
    const lines = merged.split("\n");
    expect(lines.filter((line) => line.startsWith("[DM]")).join("\n").length).toBeGreaterThan(NOTE_LIMIT / 2 - 60);
    expect(lines.filter((line) => !line.startsWith("[DM]")).join("\n").length).toBeGreaterThan(NOTE_LIMIT / 2 - 60);
    // Few DM lines leave the rest of the room to the others.
    const one = mergeNote(shown, "[DM] Beasiswa.", false).split("\n");
    expect(one.at(-1)).toBe("[DM] Beasiswa.");
  });

  it("marks what's new in a DM as told there, and keeps the shared lines as they were", () => {
    expect(mergeNote("Track Web.\nLagi siapin beasiswa.\nSuka jawaban singkat.", "Track Web.", true)).toBe("Track Web.\n[DM] Lagi siapin beasiswa.\n[DM] Suka jawaban singkat.");
  });
});
