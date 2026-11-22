import { describe, expect, it, vi } from "vitest";
import { createIncidentPoster, incidentTime } from "./incident.ts";
import { createLogger } from "./log.ts";

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/secret-webhook-token";

function logged() {
  const lines: string[] = [];
  return { log: createLogger({ level: "debug", write: (line) => void lines.push(line) }), lines };
}

describe("createIncidentPoster", () => {
  it("posts the message to the webhook with no mentions allowed", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const { log } = logged();
    expect(await createIncidentPoster(WEBHOOK, log, fetcher)("**Gogo alert** · test")).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ content: "**Gogo alert** · test", allowed_mentions: { parse: [] } });
  });

  it("skips with a log line when INCIDENT_WEBHOOK_URL is unset", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    const { log, lines } = logged();
    expect(await createIncidentPoster(undefined, log, fetcher)("alert")).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(lines.join("")).toContain("INCIDENT_WEBHOOK_URL isn't set");
  });

  it("never throws, and never logs the URL, when the webhook fails or can't be reached", async () => {
    const { log, lines } = logged();
    const refused = vi.fn(async () => new Response("no", { status: 404 }));
    expect(await createIncidentPoster(WEBHOOK, log, refused)("alert")).toBe(false);
    const broken = vi.fn(async () => {
      throw new TypeError(`fetch failed for ${WEBHOOK}`);
    });
    expect(await createIncidentPoster(WEBHOOK, log, broken)("alert")).toBe(false);
    const output = lines.join("");
    expect(output).toContain('"status":404');
    expect(output).toContain('"errorClass":"TypeError"');
    expect(output).not.toContain("secret-webhook-token");
    expect(output).not.toContain("webhooks");
  });
});

describe("incidentTime", () => {
  it("writes the time in WIB as the site's alerts do", () => {
    expect(incidentTime(Date.UTC(2026, 10, 22, 16, 10, 5))).toBe("22 Nov 2026, 23:10:05 WIB");
    expect(incidentTime(Date.UTC(2026, 11, 31, 17, 0, 0))).toBe("1 Jan 2027, 00:00:00 WIB");
  });
});
