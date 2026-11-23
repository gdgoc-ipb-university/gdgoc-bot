import { describe, expect, it } from "vitest";
import { isEnglish } from "./language.ts";

describe("isEnglish (#126)", () => {
  it.each(["hi gogo", "<@111111111111111111> where are announcements posted?", "what is CSS and how do I start?", "thanks bro", "can you help me with this error", "btw what's the best way to learn React?"])("reads %j as English", (text) => {
    expect(isEnglish(text)).toBe(true);
  });

  it.each(["halo gogo", "kapan pendaftaran Tech League dibuka?", "gogo aku bosen banget nih", "btw kamu bisa bantu debug React nggak?", "ok", "", "pala batu kamu go", "aku mau belajar web development, mulai dari mana ya?"])("reads %j as Indonesian", (text) => {
    expect(isEnglish(text)).toBe(false);
  });
});
