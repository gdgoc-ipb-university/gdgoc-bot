import { describe, expect, it } from "vitest";
import { MESSAGE_LIMIT, PostError, readPost, renderPost, splitMessages } from "./render.ts";

const references = { channel: { general: "111111111111111111" }, role: { staff: "222222222222222222" } };

describe("renderPost", () => {
  it("turns placeholders into channel and role mentions", () => {
    expect(renderPost("# Hi\r\n\r\nSee {channel:general}, ask {role:staff}\n", references)).toEqual([
      "# Hi\n\nSee <#111111111111111111>, ask <@&222222222222222222>",
    ]);
  });

  it("refuses unknown keys and kinds instead of showing braces", () => {
    const render = () => renderPost("{channel:random} {role:staff} {chanel:general} {role:constructor}", references);
    expect(render).toThrow(PostError);
    expect(render).toThrow("unknown placeholders: {channel:random}, {chanel:general}, {role:constructor}");
  });
});

describe("splitMessages", () => {
  const section = (title: string, length: number) => `## ${title}\n${"x".repeat(length)}`;

  it("keeps a post that fits in one message", () => {
    expect(splitMessages(`${section("A", 900)}\n\n${section("B", 900)}`)).toHaveLength(1);
  });

  it("cuts a longer post before headings, keeping whole sections together", () => {
    const text = `# Title\nIntro\n\n${section("A", 900)}\n\n${section("B", 900)}\n${section("C", 900)}\n`;
    const messages = splitMessages(text);
    expect(messages.map((message) => message.split("\n")[0])).toEqual(["# Title", "## C"]);
    expect(messages[0]).toContain("## B");
    expect(messages.every((message) => message.length <= MESSAGE_LIMIT)).toBe(true);
    expect(messages.join("\n")).toBe(text.trim());
  });

  it("refuses a section too long for one message", () => {
    expect(() => splitMessages(`${section("A", 10)}\n${section("B", 30)}`, 20)).toThrow('the section from "## B" is over 20');
  });
});

describe("the post files", () => {
  it.each(["rules", "welcome"])("%s renders into one message with every placeholder resolved", async (name) => {
    const messages = await readPost(name);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    expect(messages[0]).not.toMatch(/\{(channel|role):/);
    expect(messages[0]).toMatch(/^# /);
  });

  it("welcome carries the Discord flag task's flag exactly, in a code span to copy", async () => {
    const [message, ...rest] = await readPost("welcome");
    expect(rest).toEqual([]);
    expect(message).toContain("`GDGoCIPB{welcome-to-our-discord-server}`");
  });
});
