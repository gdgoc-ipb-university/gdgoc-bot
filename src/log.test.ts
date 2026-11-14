import { describe, expect, it } from "vitest";
import { ERROR_RING_SIZE, createErrorRing, createLogger, keepingErrors, type LoggerOptions } from "./log.ts";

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

describe("keepingErrors", () => {
  it("keeps the last error events, the newest first, with the event, the time and the error's class only", () => {
    let time = 0;
    const ring = createErrorRing(ERROR_RING_SIZE, () => ++time);
    const { log, entries } = capture();
    const kept = keepingErrors(log, ring);
    class SiteApiError extends Error {
      override name = "SiteApiError";
    }
    kept.info("connected");
    kept.warn("gateway disconnected");
    kept.error("could not read the site", { error: new SiteApiError("answered 401 for https://example.com/?key=secret-value") });
    kept.child({ command: "umumkan" }).error("command failed", { error: new TypeError("secret text") });
    kept.error("could not post an announcement", { channelId: "300000000000000001" });
    expect(ring.recent()).toEqual([
      { at: 3, msg: "could not post an announcement", errorClass: undefined },
      { at: 2, msg: "command failed", errorClass: "TypeError" },
      { at: 1, msg: "could not read the site", errorClass: "SiteApiError" },
    ]);
    expect(JSON.stringify(ring.recent())).not.toMatch(/secret|example\.com|300000000000000001/);
    // The log itself is unchanged.
    expect(entries().map((entry) => entry.msg)).toEqual(["connected", "gateway disconnected", "could not read the site", "command failed", "could not post an announcement"]);
    expect(entries()[3]).toMatchObject({ command: "umumkan" });
  });

  it("forgets the oldest past its size", () => {
    const ring = createErrorRing(2, () => 0);
    for (const msg of ["a", "b", "c"]) ring.add(msg);
    expect(ring.recent().map((event) => event.msg)).toEqual(["c", "b"]);
  });

  it("names an error whose name isn't a class name just Error", () => {
    const ring = createErrorRing();
    ring.add("could not send a reminder", { error: Object.assign(new Error("x"), { name: "token=abc def https://x" }) });
    expect(ring.recent()[0]?.errorClass).toBe("Error");
  });
});
