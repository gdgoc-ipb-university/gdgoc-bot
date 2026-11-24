import { describe, expect, it } from "vitest";
import { isEnglish } from "./language.ts";

describe("isEnglish (#126)", () => {
  it.each([
    "hey gogo, how are you?",
    "<@111111111111111111> where are announcements posted?",
    "what is CSS and how do I start?",
    "can you help me with this error",
    "btw what's the best way to learn React?",
    "yo gogo i'm so bored lol, entertain me",
    "is it free though?",
  ])("reads %j as English", (text) => {
    expect(isEnglish(text)).toBe(true);
  });

  it.each([
    "halo gogo",
    "kapan pendaftaran Tech League dibuka?",
    "gogo aku bosen banget nih",
    "btw kamu bisa bantu debug React nggak?",
    "ok",
    "",
    "pala batu kamu go",
    "aku mau belajar web development, mulai dari mana ya?",
    // From the review: loanwords and pasted logs in Indonesian chat.
    "selamat pagi guys",
    "mantap bro",
    "ok bro",
    "guys help dong",
    "hi kak",
    "oke thanks",
    "hi gogo",
    "npm install-nya error, gimana nih?\nnpm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree\nnpm ERR! Could not resolve dependency: peer react@\"^17\" from the root project",
    "error: you need to resolve your current index first. gimana nih",
    "kenapa ya `const x = this.value || that.value` error terus? cek https://example.com/the/docs/for/this",
  ])("reads %j as not English", (text) => {
    expect(isEnglish(text)).toBe(false);
  });
});
