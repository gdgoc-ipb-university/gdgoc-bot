import { describe, expect, it } from "vitest";
import { roastWish } from "./roast.ts";

describe("roastWish (#127 review)", () => {
  it.each(["gogo jangan ledek aku ya", "stop ngatain gue dong", "berhenti roasting aku", "udahan ngeledekin aku", "stop roasting me gogo", "don't tease me pls"])("hears %j as off", (text) => {
    expect(roastWish(text)).toBe("off");
  });
  it.each(["boleh ledek aku lagi kok", "gapapa roasting aku lagi", "you can roast me again"])("hears %j as on", (text) => {
    expect(roastWish(text)).toBe("on");
  });
  it.each(["jangan ledek dia", "gogo ledekin aku dong", "aku suka roasting", "stop dulu"])("hears nothing in %j", (text) => {
    expect(roastWish(text)).toBeUndefined();
  });
});
