import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Never another interface: the endpoint is for the host, not the internet. */
export const HEALTH_HOST = "127.0.0.1";

export interface Health {
  /** `ok` while connected to Discord's gateway; the endpoint answers 503 otherwise. */
  status: "ok" | "starting" | "reconnecting";
  gatewayPingMs: number | null;
  uptimeSeconds: number;
}

export interface HealthServer {
  port: number;
  close(): Promise<void>;
}

/** Serves `GET /health` on 127.0.0.1. Rejects when the port is taken. */
export function startHealthServer(port: number, read: () => Health): Promise<HealthServer> {
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (path !== "/health") return send(response, 404, { status: "not found" });
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      return send(response, 405, { status: "method not allowed" });
    }
    let health: Health;
    try {
      health = read();
    } catch {
      return send(response, 500, { status: "error" });
    }
    send(response, health.status === "ok" ? 200 : 503, health, request.method === "HEAD");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HEALTH_HOST, () => {
      server.off("error", reject);
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

function send(response: ServerResponse, status: number, body: object, headOnly = false): void {
  const json = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(headOnly ? undefined : json);
}
