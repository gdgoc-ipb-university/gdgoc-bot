import { describe, expect, it } from "vitest";
import { createLogger, type LoggerOptions } from "./log.ts";

function capture(options: LoggerOptions = {}) {
  const lines: string[] = [];
  const log = createLogger({ now: () => new Date("2026-11-12T12:00:00Z"), write: (line) => lines.push(line), ...options });
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { log, lines, entries };
}

describe("createLogger", () => {
  it("writes one JSON object per line", () => {
    const { log, lines } = capture();
    log.info("connected", { guilds: 1 });
    expect(lines).toEqual(['{"time":"2026-11-12T12:00:00.000Z","level":"info","msg":"connected","guilds":1}\n']);
  });

  it("skips levels below the threshold", () => {
    const { log, entries } = capture({ level: "warn" });
    log.debug("a");
    log.info("b");
    log.warn("c");
    log.error("d");
    expect(entries().map((entry) => entry.msg)).toEqual(["c", "d"]);
  });

  it("adds a child's fields to every line", () => {
    const { log, entries } = capture();
    log.child({ component: "health" }).info("listening", { port: 3110 });
    expect(entries()[0]).toMatchObject({ component: "health", port: 3110 });
  });

  it("serializes errors with their code and cause", () => {
    const { log, entries } = capture();
    const error = Object.assign(new Error("Missing Access", { cause: new Error("403") }), { code: 50001 });
    log.error("registration failed", { error });
    expect(entries()[0]?.error).toMatchObject({
      name: "Error",
      message: "Missing Access",
      code: 50001,
      cause: { message: "403" },
    });
  });

  it("drops a content field so message text cannot reach the logs", () => {
    const { log, lines } = capture();
    log.info("message", { content: "something a member wrote", channel: "dm" });
    expect(lines[0]).not.toContain("something a member wrote");
    expect(lines[0]).toContain('"channel":"dm"');
  });
});
