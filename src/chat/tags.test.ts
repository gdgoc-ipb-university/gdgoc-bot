import { describe, expect, it } from "vitest";
import { allowedLinks, cleanAnswer } from "./reply.ts";
import { createRoster, type RosterOptions } from "./tags.ts";
import { KNOWLEDGE } from "./test-chat.ts";

const LINKS = allowedLinks("https://www.example.com", KNOWLEDGE, undefined);

/** The text with `{id}` where a tag would go; each person's id is their place in `names`, from 1. */
function tags(names: readonly string[], text: string, options: Partial<RosterOptions> & { read?: readonly (readonly [string, string | undefined])[] } = {}): string {
  const roster = createRoster({ people: names.map((name, index) => ({ id: String(index + 1), name })), reserved: ["Gogo", "Aldio"], clean: (each) => cleanAnswer(each, LINKS), ...options });
  for (const [name, id] of options.read ?? []) roster.also(name, id);
  return roster.mark(text).replace(/[\uFDD0-\uFDEF]/gu, (slot) => `{${roster.at(slot)?.id ?? "?"}}`);
}

describe("createRoster", () => {
  it.each([
    ["the longest name first", ["Budi", "Budi Santoso"], "@Budi Santoso dan @Budi", "{2} dan {1}"],
    ["a numbered name apart from its first", ["Rina", "Rina (2)"], "@Rina (2), bukan @Rina.", "{2}, bukan {1}."],
    ["names with emoji and regex characters", ["🔥 Sari 🔥", "C++ [x]* (a|b)", "a.b$"], "@🔥 Sari 🔥 @C++ [x]* (a|b) @a.b$", "{1} {2} {3}"],
    ["whatever the case", ["Budi Santoso"], "halo @budi santoso!", "halo {1}!"],
    ["in bold, brackets and before punctuation", ["Budi"], "**@Budi** (@Budi) @Budi, @Budi? @Budi's", "**{1}** ({1}) {1}, {1}? {1}'s"],
  ])("finds %s", (_, names, text, tagged) => {
    expect(tags(names, text)).toBe(tagged);
  });

  it.each([
    "@gdgoc.ipb",
    "@gdgocipb",
    "@gdgoc_ipb",
    "@gdgoc-ipb",
    "@gdgoc/ipb",
    "@gdgoc@ipb",
    "@gdgoc (3)",
    "halo@gdgoc",
    "halo@gdgoc.com",
    "https://www.example.com/@gdgoc",
    "https://www.example.com/a,@gdgoc",
    "www.example.com/?q=(@gdgoc",
    "example.com/x,@gdgoc",
    "[lihat @gdgoc](https://www.example.com)",
    "`@gdgoc`",
    "`` a ` @gdgoc ``",
    "```\n@gdgoc\n```",
    "```py\n@gdgoc",
    "gdgoc",
  ])("leaves %j alone", (text) => {
    expect(tags(["gdgoc"], text)).toBe(text);
  });

  it.each([
    ["everyone", "@everyone"],
    ["Here", "@here"],
    ["everyone in", "@everyone in"],
    ["ｅveryone", "@ｅveryone"],
    ["seseorang", "@seseorang"],
    ["Gogo", "@Gogo"],
    ["gogo (2)", "@gogo (2)"],
    ["Aldio", "@Aldio"],
    ["ALDIO\u200b", "@ALDIO\u200b"],
    ["Orang 1", "@Orang 1"],
    ["Orang", "@Orang"],
    ["x https://evil.example/y", "@x https://evil.example/y"],
  ])("never tags someone shown as %j", (name, text) => {
    expect(tags([name], text)).toBe(text);
  });

  it("tags the creator under their own name, and no one else by it", () => {
    expect(tags(["Aldio", "Aldio (2)"], "@Aldio dan @Aldio (2)", { creatorId: "2" })).toBe("@Aldio dan {2}");
  });

  it("tags neither of two people whose names can't be told apart, nor someone shorter in their place", () => {
    expect(tags(["Rina (2)", "RINA (2)", "Rina"], "@Rina (2) @rina (2) @Rina")).toBe("@Rina (2) @rina (2) {3}");
    expect(tags(["Orang 1", "Orang"], "@Orang 1")).toBe("@Orang 1");
  });

  it("doesn't take someone outside the conversation for a shorter name in it", () => {
    expect(tags(["Budi"], "@Budi Santoso dan @Budi", { others: ["Budi Santoso", "Budi"] })).toBe("@Budi Santoso dan {1}");
  });

  it("drops a name that reading the channel showed for someone else, and keeps one shown for the same person", () => {
    expect(tags(["Rina", "Budi"], "@Rina @Budi @Budi Dua", { read: [["Rina", "9"], ["Budi", "2"], ["Budi Dua", "8"]] })).toBe("@Rina {2} @Budi Dua");
  });

  it("removes a stand-in the model wrote itself", () => {
    expect(tags(["Budi"], "a\uFDD0b @Budi")).toBe("ab {1}");
  });
});
