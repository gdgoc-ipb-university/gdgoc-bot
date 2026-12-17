import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REACTIONS } from "./prompt.ts";
import { IMAGE_PROMPT_LIMIT, IMAGE_TOOL, MEMORY_TOOL, READ_TOOL, REACT_TOOL, SEARCH_QUERY_LIMIT, SITE_TOOL, THREAD_TOOL, TOOL_SPECS, generateImageInput, gogoToolSchemas, malformed, reactInput, readInput, searchInput, sendInput, siteInput, threadInput } from "./tools.ts";

describe("the tools' schemas", () => {
  it("are strict: closed objects whose required fields they all know", () => {
    for (const tool of TOOL_SPECS) {
      expect(tool.input_schema.additionalProperties).toBe(false);
      for (const field of tool.input_schema.required) expect(tool.input_schema.properties).toHaveProperty(field);
      expect(tool.description).not.toMatch(/\d{8,}/);
    }
  });

  it("ask a memory change for its kind and text, its kind first: a strict call may leave out the rest (#155)", () => {
    expect(MEMORY_TOOL.input_schema.required).toEqual(["action", "kind", "text"]);
    expect(Object.keys(MEMORY_TOOL.input_schema.properties).slice(0, 3)).toEqual(["action", "kind", "text"]);
  });

  it("offer only the bot's reactions", () => {
    expect(REACT_TOOL.input_schema.properties.emoji).toMatchObject({ enum: [...REACTIONS] });
  });

  it("are the ones the gogo-tools Hermes plugin declares (#235); node scripts/gogo-tools-schemas.ts rewrites them", () => {
    const declared: unknown = JSON.parse(readFileSync(new URL("../../hermes/gogo-tools/tools.json", import.meta.url), "utf8"));
    expect(declared).toEqual(gogoToolSchemas());
  });
});

describe("sendInput", () => {
  it("reads the content and the message it replies to", () => {
    expect(sendInput({ content: "Halo!" })).toEqual({ content: "Halo!" });
    expect(sendInput({ content: "Halo!", reply_to: " m3 " })).toEqual({ content: "Halo!", replyTo: "m3" });
    expect(sendInput({ content: "Halo!", reply_to: "" })).toEqual({ content: "Halo!" });
    expect(sendInput({ content: "Halo!", reply_to: null })).toEqual({ content: "Halo!" });
  });

  it("says what is wrong with malformed input", () => {
    expect(sendInput("Halo")).toBe("input harus objek");
    expect(sendInput({})).toMatch(/content/);
    expect(sendInput({ content: "  " })).toMatch(/content/);
    expect(sendInput({ content: "Halo", reply_to: 3 })).toMatch(/reply_to/);
  });
});

describe("reactInput", () => {
  it("reads one of the bot's reactions and the message it goes on", () => {
    expect(reactInput({ emoji: "👍" })).toEqual({ emoji: "👍" });
    expect(reactInput({ emoji: "🙏", message_id: "m2" })).toEqual({ emoji: "🙏", messageId: "m2" });
  });

  it("refuses any other emoji", () => {
    expect(reactInput({ emoji: "🤡" })).toMatch(/emoji harus salah satu dari/);
    expect(reactInput({ emoji: "👍", message_id: 2 })).toMatch(/message_id/);
    expect(reactInput(null)).toBe("input harus objek");
  });
});

describe("readInput (#156)", () => {
  it("reads how many messages, 20 when unset, kept within 1 and 20", () => {
    expect(readInput({})).toEqual({ limit: 20 });
    expect(readInput({ limit: null })).toEqual({ limit: 20 });
    expect(readInput({ limit: 5 })).toEqual({ limit: 5 });
    expect(readInput({ limit: 0 })).toEqual({ limit: 1 });
    expect(readInput({ limit: 500 })).toEqual({ limit: 20 });
    expect(readInput({ limit: "5" })).toMatch(/limit/);
    expect(readInput(null)).toBe("input harus objek");
  });

  it("takes no channel: only the turn's own can be read", () => {
    expect(Object.keys(READ_TOOL.input_schema.properties)).toEqual(["limit"]);
  });
});

describe("threadInput (#156)", () => {
  it("reads the thread's name, and takes no channel or message", () => {
    expect(threadInput({ name: " Setup Next.js " })).toEqual({ name: "Setup Next.js" });
    expect(threadInput({ name: "  " })).toMatch(/name/);
    expect(threadInput({})).toMatch(/name/);
    expect(Object.keys(THREAD_TOOL.input_schema.properties)).toEqual(["name"]);
  });
});

describe("siteInput (#158)", () => {
  it("reads one of the topics, and takes nothing else", () => {
    expect(siteInput({ topic: "events" })).toEqual({ topic: "events" });
    expect(siteInput({ topic: "tech_league" })).toEqual({ topic: "tech_league" });
    expect(siteInput({ topic: "tasks" })).toBe("topic harus salah satu dari events, programs, tech_league");
    expect(siteInput({})).toMatch(/topic/);
    expect(siteInput("events")).toBe("input harus objek");
    expect(Object.keys(SITE_TOOL.input_schema.properties)).toEqual(["topic", "category"]);
    expect(SITE_TOOL.input_schema.required).toEqual(["topic"]);
  });

  it("takes a category with tech_league only, by its track (#207)", () => {
    expect(siteInput({ topic: "tech_league", category: "uiux" })).toEqual({ topic: "tech_league", category: "uiux" });
    expect(siteInput({ topic: "tech_league", category: "" })).toEqual({ topic: "tech_league" });
    expect(siteInput({ topic: "tech_league", category: null })).toEqual({ topic: "tech_league" });
    expect(siteInput({ topic: "events", category: "business" })).toEqual({ topic: "events" });
    expect(siteInput({ topic: "tech_league", category: "ui-ux-design" })).toBe("category harus salah satu dari software, uiux, business");
  });
});

describe("malformed", () => {
  it("is an error that asks the model to call again", () => {
    const result = malformed("send_message", "content harus teks");
    expect(result.error).toBe(true);
    expect(result.content).toMatch(/^Input send_message tidak valid: content harus teks\. Panggil lagi/);
  });
});

describe("searchInput (#159)", () => {
  it("takes the query, its spaces collapsed, and refuses an empty or long one", () => {
    expect(searchInput({ query: "  jadwal   ngoding  " })).toEqual({ query: "jadwal ngoding" });
    expect(searchInput({ query: "" })).toBe("query harus teks yang tidak kosong");
    expect(searchInput({ query: 3 })).toBe("query harus teks yang tidak kosong");
    expect(searchInput("jadwal")).toBe("input harus objek");
    expect(searchInput({ query: "x".repeat(SEARCH_QUERY_LIMIT + 1) })).toBe(`query paling panjang ${SEARCH_QUERY_LIMIT} karakter`);
  });
});

describe("generateImageInput (#251)", () => {
  it("takes the prompt, a known shape, square by default, and whether to edit the asker's image", () => {
    expect(generateImageInput({ prompt: "  a cat reading  " })).toEqual({ prompt: "a cat reading", aspect: "square", useImage: false });
    expect(generateImageInput({ prompt: "a cat", aspect: "landscape", use_image: true })).toEqual({ prompt: "a cat", aspect: "landscape", useImage: true });
    expect(generateImageInput({ prompt: " " })).toBe("prompt harus teks");
    expect(generateImageInput({ prompt: "x".repeat(IMAGE_PROMPT_LIMIT + 1) })).toBe(`prompt paling panjang ${IMAGE_PROMPT_LIMIT} karakter`);
    expect(generateImageInput({ prompt: "a cat", aspect: "wide" })).toBe("aspect harus salah satu dari square, landscape, portrait");
    expect(generateImageInput({ prompt: "a cat", use_image: "yes" })).toBe("use_image harus true atau false");
    expect(generateImageInput("a cat")).toBe("input harus objek");
  });

  it("is declared for Hermes only, not sent to the other providers", () => {
    expect(TOOL_SPECS).not.toContain(IMAGE_TOOL);
    expect(gogoToolSchemas().map((schema) => schema.name)).toContain(IMAGE_TOOL.name);
  });
});
