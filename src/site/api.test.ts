import { describe, expect, it, vi } from "vitest";
import { SiteApiError, createSiteApi, parseMaxAge, parseRetryAfter, type SiteApiOptions } from "./api.ts";
import { EXAMPLE, SERVER_TIME } from "./test-examples.ts";
import { LEAGUE, LEAGUE_CATEGORIES } from "./test-league.ts";

const BASE = "https://example-deployment.convex.site";
const KEY = "test-read-key";
const LIST_CACHE = "private, max-age=60";

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fetch that answers each request with the next answer, or the last one again. */
function setup(answers: Answer[], options: Partial<SiteApiOptions> = {}) {
  let time = SERVER_TIME;
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers[Math.min(calls.length, answers.length) - 1] ?? {};
    const body = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? {});
    return new Response(body, { status: answer.status ?? 200, headers: { "Cache-Control": "no-store", ...answer.headers } });
  });
  const api = createSiteApi({ url: BASE, key: KEY, fetch, now: () => time, ...options });
  return { api, fetch, calls, advance: (ms: number) => (time += ms) };
}

const ok = (body: unknown, cache = LIST_CACHE): Answer => ({ body, headers: { "Cache-Control": cache } });

async function failure(promise: Promise<unknown>): Promise<SiteApiError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SiteApiError)) throw new Error(`expected a SiteApiError, got ${String(error)}`);
  return error;
}

describe("createSiteApi", () => {
  it("asks for each list with the key and returns it as the document describes it", async () => {
    const { api, calls } = setup([
      ok({ programs: [EXAMPLE.program], serverTime: SERVER_TIME }),
      ok({ events: [EXAMPLE.event], serverTime: SERVER_TIME }),
      ok({ cohorts: [EXAMPLE.cohort], serverTime: SERVER_TIME }),
      ok({ tasks: [EXAMPLE.task], serverTime: SERVER_TIME }),
    ]);
    expect(await api.programs()).toEqual({ programs: [EXAMPLE.program], serverTime: SERVER_TIME });
    expect(await api.events()).toEqual({ events: [EXAMPLE.event], serverTime: SERVER_TIME });
    expect(await api.cohorts()).toEqual({ cohorts: [EXAMPLE.cohort], serverTime: SERVER_TIME });
    expect(await api.tasks()).toEqual({ tasks: [EXAMPLE.task], serverTime: SERVER_TIME });

    expect(calls.map((call) => call.url)).toEqual(
      ["programs", "events", "cohorts", "tasks"].map((name) => `${BASE}/bot/v1/${name}`),
    );
    expect(calls[0]?.init.headers).toEqual({ Authorization: `Bearer ${KEY}`, Accept: "application/json" });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks for changes since a time", async () => {
    const changes = { since: 1, next: SERVER_TIME - 10_000, tasks: [EXAMPLE.task], events: [EXAMPLE.event], serverTime: SERVER_TIME };
    const { api, calls } = setup([ok(changes, "no-store")]);
    expect(await api.changes(1)).toEqual(changes);
    expect(calls[0]?.url).toBe(`${BASE}/bot/v1/changes?since=1`);
    await expect(api.changes(-1)).rejects.toThrow(RangeError);
    await expect(api.changes(1.5)).rejects.toThrow(RangeError);
  });

  it("reads a site from before kind and scheduleUrl: its events are milestones, its programs link no schedule (gdgoc-web#538)", async () => {
    const oldEvent: Record<string, unknown> = { ...EXAMPLE.event };
    delete oldEvent.kind;
    const oldProgram: Record<string, unknown> = { ...EXAMPLE.program };
    delete oldProgram.scheduleUrl;
    const real = { ...EXAMPLE.event, id: "gathering/1", kind: "event" };
    const { api } = setup([ok({ events: [oldEvent, real], serverTime: SERVER_TIME }), ok({ programs: [oldProgram], serverTime: SERVER_TIME })]);
    expect((await api.events()).events.map((event) => event.kind)).toEqual(["milestone", "event"]);
    expect((await api.programs()).programs[0]).toEqual({ ...oldProgram, scheduleUrl: null });
  });

  it.each([
    ["an unknown event kind", "events", { events: [{ ...EXAMPLE.event, kind: "talk" }], serverTime: SERVER_TIME }, "events[0].kind is not one of event, milestone"],
    ["a schedule link that isn't http(s)", "programs", { programs: [{ ...EXAMPLE.program, scheduleUrl: "javascript:alert(1)" }], serverTime: SERVER_TIME }, "programs[0].scheduleUrl is not an http(s) URL"],
  ] as const)("refuses %s", async (_, list, body, detail) => {
    const { api } = setup([ok(body)]);
    expect((await failure(api[list]())).message).toContain(detail);
  });

  it("takes a task without a deadline, and one with a date as before", async () => {
    const { api } = setup([ok({ tasks: [EXAMPLE.task, EXAMPLE.undatedTask], serverTime: SERVER_TIME })]);
    expect(await api.tasks()).toEqual({ tasks: [EXAMPLE.task, EXAMPLE.undatedTask], serverTime: SERVER_TIME });
  });

  it("drops fields the document doesn't list, and freezes what it returns", async () => {
    const { api } = setup([ok({ tasks: [{ ...EXAMPLE.task, description: "secret" }], serverTime: SERVER_TIME, extra: 1 })]);
    const { tasks } = await api.tasks();
    expect(tasks[0]).toEqual(EXAMPLE.task);
    expect(Object.isFrozen(tasks)).toBe(true);
    expect(Object.isFrozen(tasks[0])).toBe(true);
  });

  it("reuses a list for as long as max-age allows, and no longer", async () => {
    const { api, fetch, advance } = setup([ok({ events: [], serverTime: SERVER_TIME })]);
    await api.events();
    advance(59_999);
    await api.events();
    expect(fetch).toHaveBeenCalledTimes(1);
    advance(1);
    await api.events();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("asks again every time when the site says not to store", async () => {
    const { api, fetch } = setup([ok({ events: [], serverTime: SERVER_TIME }, "no-store")]);
    await api.events();
    await api.events();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("never falls back to an expired copy when the site fails", async () => {
    const { api, advance } = setup([ok({ events: [EXAMPLE.event], serverTime: SERVER_TIME }), { status: 502 }]);
    await api.events();
    advance(60_000);
    expect((await failure(api.events())).kind).toBe("server");
  });

  it.each([
    [401, "unauthorized"],
    [503, "unavailable"],
    [500, "server"],
    [502, "server"],
    [404, "request"],
  ] as const)("turns %i into a %s error", async (status, kind) => {
    const { api } = setup([{ status, body: { error: "x" } }]);
    const error = await failure(api.tasks());
    expect(error).toMatchObject({ kind, status, endpoint: "/bot/v1/tasks", message: `/bot/v1/tasks answered ${status}` });
  });

  it("reads Retry-After from a 429", async () => {
    const { api } = setup([{ status: 429, body: { error: "rate_limited" }, headers: { "Retry-After": "7" } }]);
    expect(await failure(api.tasks())).toMatchObject({ kind: "rate_limited", status: 429, retryAfterMs: 7000 });
  });

  it("doesn't cache an error", async () => {
    const { api, fetch } = setup([{ status: 503 }, ok({ tasks: [], serverTime: SERVER_TIME })]);
    await failure(api.tasks());
    expect(await api.tasks()).toEqual({ tasks: [], serverTime: SERVER_TIME });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["not JSON", "<html>", "answered with something other than JSON"],
    ["missing a list", { serverTime: SERVER_TIME }, "tasks is not an array"],
    ["missing serverTime", { tasks: [] }, "serverTime is not a number"],
    ["a field of the wrong type", { tasks: [{ ...EXAMPLE.task, dueAt: "soon" }], serverTime: SERVER_TIME }, "tasks[0].dueAt is not a number"],
    ["an unknown kind", { tasks: [{ ...EXAMPLE.task, kind: "quiz" }], serverTime: SERVER_TIME }, "tasks[0].kind is not one of regular, flag"],
    ["a link that isn't http(s)", { tasks: [{ ...EXAMPLE.task, url: "javascript:alert(1)" }], serverTime: SERVER_TIME }, "tasks[0].url is not an http(s) URL"],
    ["a bad cohort", { tasks: [{ ...EXAMPLE.task, cohort: { id: "c", name: "n" } }], serverTime: SERVER_TIME }, "tasks[0].cohort.roles is not an array"],
    ["an array instead of an object", [], "the response is not an object"],
  ])("refuses a response %s, naming the field but not its value", async (_, body, detail) => {
    const { api, fetch } = setup([ok(body)]);
    const error = await failure(api.tasks());
    expect(error.kind).toBe("invalid");
    expect(error.message).toContain(detail);
    expect(error.message).not.toMatch(/soon|quiz|javascript|<html>/);
    // Nothing of a refused response is kept: the next call asks again.
    await failure(api.tasks());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("asks for the member oprec and checks its state (gdgoc-web#464)", async () => {
    const answer = { memberOprec: EXAMPLE.memberOprec, serverTime: SERVER_TIME };
    const { api, calls } = setup([ok(answer), ok({ memberOprec: { ...EXAMPLE.memberOprec, open: "no" }, serverTime: SERVER_TIME })]);
    expect(await api.memberOprec()).toEqual(answer);
    expect(calls[0]?.url).toBe(`${BASE}/bot/v1/member-oprec`);
    // Cached for its minute, then asked again.
    expect(await api.memberOprec()).toEqual(answer);
    expect(calls).toHaveLength(1);
    const { api: fresh } = setup([ok({ memberOprec: { ...EXAMPLE.memberOprec, open: "no" }, serverTime: SERVER_TIME })]);
    expect((await failure(fresh.memberOprec())).message).toContain("memberOprec.open is not true or false");
  });

  it("searches the memory with the query in a POST body, never in the URL, and never from the cache (#159)", async () => {
    const match = { id: "k17f3k2m9x1q8w4e6r5t0y2u3i", kind: "fact", topic: "acara", text: "Ngoding bareng tiap Jumat sore", triggers: [], source: "member", pinned: false, score: 0.512, match: "meaning" };
    const answer = { matches: [match], meaning: true, serverTime: SERVER_TIME };
    const { api, calls } = setup([ok(answer, "no-store"), ok(answer, LIST_CACHE), ok({ ...answer, matches: [{ ...match, match: "vibes" }] }, "no-store")]);
    expect(await api.searchMemory("jadwal ngoding mingguan")).toEqual(answer);
    expect(calls[0]?.url).toBe(`${BASE}/bot/v1/memory/search`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({ Authorization: `Bearer ${KEY}`, Accept: "application/json", "Content-Type": "application/json" });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ query: "jadwal ngoding mingguan", limit: 5 });
    // Asked again each time, even when the answer says it may be cached.
    await api.searchMemory("jadwal ngoding mingguan", 3);
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual({ query: "jadwal ngoding mingguan", limit: 3 });
    expect((await failure(api.searchMemory("jadwal ngoding mingguan"))).message).toContain("matches[0].match is not one of meaning, words, both");
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.url).not.toContain("ngoding");
  });

  it("looks up one Discord id's status, never from the cache, and names only the endpoint in errors (#203)", async () => {
    const id = "689108865857355930";
    const linked = { status: { linked: true, member: true, league: { category: "software", categoryName: "Software Development" } }, serverTime: SERVER_TIME };
    const unlinked = { status: { linked: false, member: false, league: null }, serverTime: SERVER_TIME };
    const { api, calls } = setup([ok(linked, "no-store"), ok(unlinked, LIST_CACHE), ok(unlinked, LIST_CACHE), { status: 404 }]);
    expect(await api.discordStatus(id)).toEqual(linked);
    expect(calls[0]?.url).toBe(`${BASE}/bot/v1/discord/${id}/status`);
    expect(calls[0]?.init.headers).toEqual({ Authorization: `Bearer ${KEY}`, Accept: "application/json" });
    expect(await api.discordStatus(id)).toEqual(unlinked);
    // Even when the answer says it may be cached: another press may follow a link.
    expect(await api.discordStatus(id)).toEqual(unlinked);
    expect(calls).toHaveLength(3);
    const error = await failure(api.discordStatus(id));
    expect(error).toMatchObject({ kind: "request", status: 404, endpoint: "/bot/v1/discord/status" });
    expect(error.message).not.toContain(id);
  });

  it("refuses a status that isn't the document's, and an id that isn't a Discord id", async () => {
    const status = { linked: true, member: false, league: { category: "design", categoryName: "UI/UX Design" } };
    const { api, calls } = setup([ok({ status, serverTime: SERVER_TIME }, "no-store")]);
    expect((await failure(api.discordStatus("689108865857355930"))).message).toContain("status.league.category is not one of software, uiux, business");
    await expect(api.discordStatus("../tasks")).rejects.toThrow(RangeError);
    await expect(api.discordStatus("12345")).rejects.toThrow("discordId must be a Discord user id");
    expect(calls).toHaveLength(1);
  });

  it("reads Tech League's guide and a category's guidebook, each for the five minutes the site allows (#207)", async () => {
    const guideCache = "private, max-age=300";
    const { api, calls, advance } = setup([
      ok({ league: LEAGUE, serverTime: SERVER_TIME }, guideCache),
      ok({ category: LEAGUE_CATEGORIES.uiux, serverTime: SERVER_TIME }, guideCache),
      ok({ league: LEAGUE, serverTime: SERVER_TIME }, guideCache),
    ]);
    expect(await api.league()).toEqual({ league: LEAGUE, serverTime: SERVER_TIME });
    expect(await api.leagueCategory("ui-ux-design")).toEqual({ category: LEAGUE_CATEGORIES.uiux, serverTime: SERVER_TIME });
    advance(299_000);
    await api.league();
    await api.leagueCategory("ui-ux-design");
    expect(calls).toHaveLength(2);
    advance(1_000);
    await api.league();
    expect(calls.map((call) => call.url)).toEqual([`${BASE}/bot/v1/league`, `${BASE}/bot/v1/league/categories/ui-ux-design`, `${BASE}/bot/v1/league`]);
  });

  it("says a site without the league's routes answered 404, and asks for no slug that isn't one", async () => {
    const { api, fetch } = setup([{ status: 404, body: { error: "not_found" } }]);
    const error = await failure(api.league());
    expect([error.kind, error.endpoint, error.status]).toEqual(["request", "/bot/v1/league", 404]);
    for (const slug of ["", "../tasks", "UI-UX", "ui ux", "ui-ux-design?x=1"]) await expect(api.leagueCategory(slug)).rejects.toThrow(RangeError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses a guide that isn't the document's", async () => {
    const { api } = setup([ok({ league: { ...LEAGUE, registration: { ...LEAGUE.registration, start: "7 Desember" } }, serverTime: SERVER_TIME })]);
    const error = await failure(api.league());
    expect([error.kind, error.message]).toEqual(["invalid", "/bot/v1/league answered with a malformed response: league.registration.start is not a YYYY-MM-DD day"]);
  });

  it("checks the events' days", async () => {
    const { api } = setup([ok({ events: [{ ...EXAMPLE.event, start: "17/01/2027" }], serverTime: SERVER_TIME })]);
    expect((await failure(api.events())).message).toContain("events[0].start is not a YYYY-MM-DD day");
  });

  it("gives up after the timeout", async () => {
    const fetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
        }),
    );
    const { api } = setup([], { fetch, timeoutMs: 20 });
    expect(await failure(api.events())).toMatchObject({ kind: "timeout", message: "/bot/v1/events did not answer within 20 ms" });
  });

  it("says when the site can't be reached", async () => {
    const fetch = vi.fn(async () => Promise.reject(new TypeError("fetch failed")));
    const { api } = setup([], { fetch });
    const error = await failure(api.programs());
    expect(error).toMatchObject({ kind: "network", message: "/bot/v1/programs could not be reached" });
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it("never puts the key in an error", async () => {
    for (const status of [401, 429, 500, 503]) {
      const { api } = setup([{ status }]);
      const error = await failure(api.tasks());
      expect(`${error.message} ${String(error.stack)}`).not.toContain(KEY);
    }
  });
});

describe("parseMaxAge", () => {
  it.each([
    ["private, max-age=60", 60],
    ["max-age=300", 300],
    ["MAX-AGE=5, private", 5],
    ["no-store", 0],
    ["max-age=60, no-cache", 0],
    ["private", 0],
    ["max-age=abc", 0],
    [null, 0],
  ])("reads %j as %i seconds", (header, seconds) => {
    expect(parseMaxAge(header)).toBe(seconds);
  });
});

describe("parseRetryAfter", () => {
  const now = Date.parse("2026-11-12T03:00:00Z");
  it.each([
    ["7", 7000],
    ["0", 0],
    ["Thu, 12 Nov 2026 03:00:30 GMT", 30_000],
    ["Thu, 12 Nov 2026 02:59:00 GMT", 0],
    ["soon", undefined],
    ["", undefined],
    [null, undefined],
  ])("reads %j as %j ms", (header, ms) => {
    expect(parseRetryAfter(header, now)).toBe(ms);
  });
});
