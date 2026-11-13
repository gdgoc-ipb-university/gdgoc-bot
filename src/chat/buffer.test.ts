import { describe, expect, it } from "vitest";
import { createBuffer, type Seen } from "./buffer.ts";

const seen = (id: string, at: number, text = `pesan ${id}`): Seen => ({ id, author: "a", self: false, at, replyTo: undefined, text });

describe("createBuffer", () => {
  it("keeps each conversation's last messages in order, once each", () => {
    const buffer = createBuffer(3);
    for (const [id, at] of [["1", 10], ["3", 30], ["2", 20], ["4", 40]] as const) buffer.add("c", seen(id, at));
    buffer.add("c", seen("4", 40, "pesan 4, lagi"));
    buffer.add("d", seen("9", 5));
    expect(buffer.recent("c", 0).map((message) => [message.id, message.text])).toEqual([["2", "pesan 2"], ["3", "pesan 3"], ["4", "pesan 4, lagi"]]);
    expect(buffer.recent("c", 30).map((message) => message.id)).toEqual(["3", "4"]);
    expect(buffer.recent("d", 0)).toHaveLength(1);
    expect(buffer.recent("e", 0)).toEqual([]);
  });

  it("takes edits, forgets deleted messages and one emptied by an edit, and purges old ones", () => {
    const buffer = createBuffer();
    for (const [id, at] of [["1", 10], ["2", 20], ["3", 30], ["4", 40]] as const) buffer.add("c", seen(id, at));
    buffer.edit("c", "2", "diubah");
    buffer.edit("c", "3", "");
    buffer.edit("c", "8", "tidak ada");
    buffer.forget("c", ["1"]);
    expect(buffer.recent("c", 0).map((message) => message.text)).toEqual(["diubah", "pesan 4"]);
    expect(buffer.purge(30)).toBe(1);
    expect(buffer.recent("c", 0).map((message) => message.id)).toEqual(["4"]);
    expect(buffer.purge(50)).toBe(1);
    expect(buffer.recent("c", 0)).toEqual([]);
  });
});
