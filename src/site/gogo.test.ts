import { describe, expect, it, vi } from "vitest";
import { SiteApiError } from "./api.ts";
import { createGogoSync } from "./gogo.ts";

const KEY = "s".repeat(40);
const URL_ = "https://example.convex.site";
const STAMP = { storeId: "store-1", serverTime: 1 };

function sync(answer: (url: string, init: RequestInit) => Response) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => answer(url, init));
  return { site: createGogoSync({ url: URL_, key: KEY, fetch }), fetch };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("the Gogo sync client (#129)", () => {
  it("pulls with the key as a bearer token, and checks the answer", async () => {
    const { site, fetch } = sync(() =>
      json({ since: 0, version: 3, more: false, reset: false, facts: [], deletedFacts: [], teachers: [], removedTeachers: [], channels: [], channelsConfigured: false, ...STAMP }),
    );
    expect(await site.changes(0)).toMatchObject({ version: 3, storeId: "store-1" });
    expect(fetch).toHaveBeenCalledWith(`${URL_}/bot/v1/gogo/changes?since=0`, expect.objectContaining({ method: "GET", headers: expect.objectContaining({ Authorization: `Bearer ${KEY}` }) as unknown }));
    await expect(site.changes(-1)).rejects.toThrow(RangeError);
  });

  it("posts changes as JSON", async () => {
    const { site, fetch } = sync(() => json({ results: [{ status: "touched", id: "k1" }], ...STAMP }));
    await site.pushFacts([{ op: "touch", id: "k1", lastUsedAt: 5 }]);
    const init = fetch.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({ changes: [{ op: "touch", id: "k1", lastUsedAt: 5 }] });
  });

  it("says with DMs that it sends the notice before a chat staff start (gdgoc-web#947)", async () => {
    const { site, fetch } = sync(() => json({ replies: [], takeovers: [], ...STAMP }));
    await site.dms({ events: [], results: [] });
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body as string)).toEqual({ events: [], results: [], startsDms: true });
  });

  it("refuses an answer without one result per change", async () => {
    const { site } = sync(() => json({ results: [{ status: "touched", id: "k1" }], ...STAMP }));
    const short = await site.pushFacts([{ op: "touch", id: "k1", lastUsedAt: 5 }, { op: "touch", id: "k2", lastUsedAt: 5 }]).catch((caught: unknown) => caught);
    expect(short).toMatchObject({ kind: "invalid", endpoint: "/bot/v1/gogo/facts" });
    const long = await sync(() => json({ results: [{ discordId: "300000000000000001", status: "unchanged", version: 1 }], ...STAMP }))
      .site.pushTeachers([])
      .catch((caught: unknown) => caught);
    expect(long).toMatchObject({ kind: "invalid", endpoint: "/bot/v1/gogo/teachers" });
  });

  it("reads an import done before from its 409", async () => {
    const { site } = sync(() => json({ error: "already_imported", facts: [{ ref: "r1", id: "k1" }] }, 409));
    expect(await site.import({ facts: [], teachers: [] })).toEqual({ already: true, facts: [{ ref: "r1", id: "k1" }] });
  });

  it("names what went wrong, never the key", async () => {
    for (const [status, kind] of [[401, "unauthorized"], [404, "request"], [400, "request"], [503, "unavailable"], [500, "server"]] as const) {
      const { site } = sync(() => json({ error: "x" }, status));
      const error = await site.channels([]).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SiteApiError);
      expect(error).toMatchObject({ kind, endpoint: "/bot/v1/gogo/channels", status });
      expect(String(error)).not.toContain(KEY);
    }
    const limited = await sync(() => json({ error: "rate_limited" }, 429, { "Retry-After": "7" }))
      .site.activity([])
      .catch((caught: unknown) => caught);
    expect(limited).toMatchObject({ kind: "rate_limited", retryAfterMs: 7000 });
    const malformed = await sync(() => json({ known: "many", ...STAMP }))
      .site.channels([])
      .catch((caught: unknown) => caught);
    expect(malformed).toMatchObject({ kind: "invalid" });
  });
});
