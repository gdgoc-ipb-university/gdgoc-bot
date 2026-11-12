import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HEALTH_HOST, startHealthServer, type Health, type HealthServer } from "./health.ts";

let server: HealthServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(health: Health) {
  server = await startHealthServer(0, () => health);
  return `http://${HEALTH_HOST}:${server.port}`;
}

describe("startHealthServer", () => {
  it("answers 200 while connected", async () => {
    const base = await start({ status: "ok", gatewayPingMs: 42, uptimeSeconds: 7 });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok", gatewayPingMs: 42, uptimeSeconds: 7 });
  });

  it("answers 503 until connected or while reconnecting", async () => {
    const base = await start({ status: "reconnecting", gatewayPingMs: null, uptimeSeconds: 90 });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "reconnecting" });
  });

  it("answers HEAD without a body, and refuses other paths and methods", async () => {
    const base = await start({ status: "ok", gatewayPingMs: 1, uptimeSeconds: 1 });
    const head = await fetch(`${base}/health`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await fetch(`${base}/`)).status).toBe(404);
    const post = await fetch(`${base}/health`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers 500 rather than hanging when the state can't be read", async () => {
    server = await startHealthServer(0, () => {
      throw new Error("no state");
    });
    expect((await fetch(`http://${HEALTH_HOST}:${server.port}/health`)).status).toBe(500);
  });

  it("rejects when the port is taken, as by a second copy on the same host", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(0, HEALTH_HOST, resolve));
    const { port } = blocker.address() as { port: number };
    try {
      await expect(startHealthServer(port, () => ({ status: "ok", gatewayPingMs: 1, uptimeSeconds: 1 }))).rejects.toMatchObject({
        code: "EADDRINUSE",
      });
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});
