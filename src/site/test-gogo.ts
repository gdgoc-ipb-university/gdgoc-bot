import { SiteApiError } from "./api.ts";
import type { ChannelReport, FactPush, FactResult, GogoSync, ImportAnswer, ImportBody, SiteChannel, SiteFact as CheckedFact, SiteTeacher, TeacherPush, TeacherResult } from "./gogo.ts";
import type { DmEvent, DmResult } from "../store/dms.ts";
import type { SiteFactFields } from "../store/sync.ts";

/**
 * An in-memory site for the sync's tests, following gdgoc-web `docs/GOGO.md`: versions from one
 * counter, refs, tombstones, conflicts on a stale `baseVersion`, and the site's `by` checks for the chat and teachers.
 */
type SiteFact = { -readonly [K in keyof CheckedFact]: CheckedFact[K] };

export function fakeGogoSite(options: { storeId?: string } = {}) {
  let counter = 0;
  let storeId = options.storeId ?? "store-1";
  let down: Error | undefined;
  let imported = false;
  const facts = new Map<string, SiteFact>();
  const deleted: { id: string; ref: string | null; version: number }[] = [];
  const teachers = new Map<string, SiteTeacher>();
  const removed: { discordId: string; version: number }[] = [];
  const channelSettings = new Map<string, SiteChannel>();
  let channelsConfigured = false;
  const calls: { endpoint: string; body?: unknown }[] = [];
  /** The DM inbox (gdgoc-web#929): what the site has of each message, the replies waiting, their outcomes, and what staff hold. */
  const dms = { messages: new Map<string, DmEvent>(), replies: [] as { id: string; userId: string; text: string }[], results: [] as DmResult[], takeovers: [] as { userId: string; until: number }[] };
  const reported = { channels: [] as ChannelReport[][], activity: [] as unknown[] };
  /** Versions the current push wrote, which count as the bot's own. */
  let ownVersions = new Set<number>();
  /** Runs once before the next call to an endpoint, as if something happened meanwhile. */
  const hooks = new Map<string, () => void>();
  /** Endpoints whose next answer is lost after the site applied the call, or comes back malformed. */
  const lose = new Set<string>();
  const malform = new Set<string>();
  const done = <T>(endpoint: string, answer: T): T => {
    if (lose.delete(endpoint)) throw new SiteApiError("timeout", `/bot/v1/gogo/${endpoint}`, "did not answer within 10000 ms");
    if (malform.delete(endpoint)) throw new SiteApiError("invalid", `/bot/v1/gogo/${endpoint}`, "answered with a malformed response");
    return answer;
  };
  const stamp = () => ({ storeId, serverTime: 0 });
  const next = () => ++counter;

  const add = (ref: string | null, fact: SiteFactFields): SiteFact => {
    const made: SiteFact = { id: `k${String(counter + 1)}`, ref, ...fact, triggers: [...fact.triggers], version: next() };
    facts.set(made.id, made);
    return made;
  };
  const find = (name: { id?: string; ref?: string }) => (name.id ? facts.get(name.id) : [...facts.values()].find((each) => each.ref === name.ref));
  const fail = (endpoint: string) => {
    if (down) throw down;
    const hook = hooks.get(endpoint);
    hooks.delete(endpoint);
    hook?.();
  };
  type Shape = Pick<SiteFactFields, "kind" | "source" | "teacherId" | "pinned"> & { triggers: readonly string[] };
  const memberFact = (fact: Shape) => fact.kind === "fact" && fact.source === "member" && !fact.pinned && !fact.teacherId && fact.triggers.length === 0;
  /** As the site's `permitted`: the chat only members' facts, a teacher only their own trusted rules while allowed. */
  const permitted = (by: { kind: string; discordId: string | null }, before: Shape | null, after: Shape | null) => {
    if (by.kind === "chat") return (!before || memberFact(before)) && (!after || memberFact(after));
    if (by.kind !== "teacher") return true;
    const own = (fact: Shape) => fact.kind === "rule" && fact.source === "trusted" && fact.teacherId === by.discordId;
    return teachers.has(by.discordId ?? "") && (!before || own(before)) && (!after || own(after));
  };

  const site: GogoSync = {
    async changes(since) {
      fail("changes");
      calls.push({ endpoint: "changes", body: since });
      const reset = since > counter;
      const from = reset ? 0 : since;
      return {
        since,
        version: counter,
        more: false,
        reset,
        facts: [...facts.values()].filter((each) => each.version > from),
        deletedFacts: reset ? [] : deleted.filter((each) => each.version > from),
        teachers: [...teachers.values()].filter((each) => each.version > from),
        removedTeachers: reset ? [] : removed.filter((each) => each.version > from),
        channels: [...channelSettings.values()].filter((each) => reset || each.version > from),
        channelsConfigured,
        ...stamp(),
      };
    },
    async pushFacts(changes: readonly FactPush[]) {
      fail("facts");
      calls.push({ endpoint: "facts", body: changes });
      ownVersions = new Set();
      const results = changes.map((change) => {
        if (change.op === "create") {
          const known = change.ref ? [...facts.values()].find((each) => each.ref === change.ref) : undefined;
          if (known) return { status: "created" as const, ref: change.ref, id: known.id, version: known.version };
          if (!permitted(change.by, null, change.fact)) return { status: "rejected" as const, ref: change.ref, reason: "not_allowed" };
          const made = add(change.ref, change.fact);
          ownVersions.add(made.version);
          return { status: "created" as const, ref: change.ref, id: made.id, version: made.version };
        }
        const name = "id" in change && change.id ? { id: change.id } : { ref: change.ref ?? "" };
        const fact = find(name);
        if (!fact) return { status: "gone" as const, ...("id" in change && change.id ? { id: change.id } : { ref: change.ref ?? null }) };
        if (change.op === "touch") {
          fact.lastUsedAt = Math.max(fact.lastUsedAt, change.lastUsedAt);
          return { status: "touched" as const, id: fact.id };
        }
        if (fact.version > change.baseVersion && !ownVersions.has(fact.version)) return { status: "conflict" as const, id: fact.id, fact: { ...fact } };
        if (!permitted(change.by, fact, change.op === "update" ? change.fact : null)) return { status: "rejected" as const, id: fact.id, reason: "not_allowed", fact: { ...fact } };
        if (change.op === "delete") {
          facts.delete(fact.id);
          const version = next();
          deleted.push({ id: fact.id, ref: fact.ref, version });
          ownVersions.add(version);
          return { status: "deleted" as const, id: fact.id, version };
        }
        Object.assign(fact, change.fact, { triggers: [...change.fact.triggers], version: next() });
        ownVersions.add(fact.version);
        return { status: "updated" as const, id: fact.id, version: fact.version };
      });
      return done("facts", { results: results as unknown as FactResult[], ...stamp() });
    },
    async pushTeachers(changes: readonly TeacherPush[]) {
      fail("teachers");
      calls.push({ endpoint: "teachers", body: changes });
      const results = changes.map((change) => {
        const known = teachers.get(change.discordId);
        const latest = known?.version ?? removed.filter((each) => each.discordId === change.discordId).at(-1)?.version ?? 0;
        if (latest > change.baseVersion) return { discordId: change.discordId, status: "conflict" as const, version: latest, allowed: known !== undefined };
        if (change.op === "allow") {
          if (known) return { discordId: change.discordId, status: "unchanged" as const, version: known.version };
          const made = { discordId: change.discordId, name: change.name, allowedAt: 0, version: next() };
          teachers.set(change.discordId, made);
          return { discordId: change.discordId, status: "allowed" as const, version: made.version };
        }
        if (!known) return { discordId: change.discordId, status: "unchanged" as const, version: latest };
        teachers.delete(change.discordId);
        const version = next();
        removed.push({ discordId: change.discordId, version });
        return { discordId: change.discordId, status: "removed" as const, version };
      });
      return done("teachers", { results: results as unknown as TeacherResult[], ...stamp() });
    },
    async channels(list) {
      fail("channels");
      calls.push({ endpoint: "channels", body: list });
      reported.channels.push([...list]);
      return { known: list.length, ...stamp() };
    },
    async activity(days) {
      fail("activity");
      calls.push({ endpoint: "activity", body: days });
      reported.activity.push(days);
      return { days: days.length, skipped: [], ...stamp() };
    },
    async dms({ events, results }) {
      fail("dms");
      calls.push({ endpoint: "dms", body: { events, results } });
      for (const event of events) {
        const known = dms.messages.get(event.id);
        if (event.op === "reaction") continue;
        // Stored once per message id; an edit or a delete only of one the site has.
        if (event.op === "message" ? !known : known !== undefined) dms.messages.set(event.id, event);
      }
      for (const result of results) {
        dms.results.push(result);
        dms.replies = dms.replies.filter((reply) => reply.id !== result.id);
      }
      return done("dms", { replies: [...dms.replies], takeovers: [...dms.takeovers], ...stamp() });
    },
    async import(body: ImportBody): Promise<ImportAnswer> {
      fail("import");
      calls.push({ endpoint: "import", body });
      if (imported) return { already: true, facts: body.facts.flatMap(({ ref }) => [...facts.values()].filter((each) => each.ref === ref).map((each) => ({ ref, id: each.id }))) };
      imported = true;
      for (const teacher of body.teachers) teachers.set(teacher.discordId, { discordId: teacher.discordId, name: teacher.name, allowedAt: teacher.allowedAt, version: next() });
      return {
        already: false,
        answer: {
          // As createFromBot: a ref the site has gets its fact back.
          facts: body.facts.map(({ ref, fact }) => ({ ref, status: "created" as const, ...pick(find({ ref }) ?? add(ref, fact)), reason: undefined })),
          teachers: body.teachers.length,
          ...stamp(),
        },
      };
    },
  };
  const pick = (fact: SiteFact) => ({ id: fact.id, version: fact.version });

  return {
    site,
    facts,
    teachers,
    calls,
    dms,
    reported,
    /** Staff on the page. */
    page: {
      add: (fact: SiteFactFields) => add(null, fact),
      edit(id: string, change: Partial<SiteFactFields>) {
        const fact = facts.get(id);
        if (fact) Object.assign(fact, change, { version: next() });
      },
      delete(id: string) {
        const fact = facts.get(id);
        if (!fact) return;
        facts.delete(id);
        deleted.push({ id, ref: fact.ref, version: next() });
      },
      allow: (discordId: string) => teachers.set(discordId, { discordId, name: null, allowedAt: 0, version: next() }),
      remove(discordId: string) {
        teachers.delete(discordId);
        removed.push({ discordId, version: next() });
      },
      channel(setting: Omit<SiteChannel, "version">) {
        channelsConfigured = true;
        channelSettings.set(setting.id, { ...setting, version: next() });
      },
      resetChannels() {
        channelsConfigured = false;
        next();
      },
    },
    goDown: (error: Error = new SiteApiError("network", "/bot/v1/gogo/x", "could not be reached")) => void (down = error),
    comeBack: () => void (down = undefined),
    /** Runs `then` once before the next call to `endpoint`. */
    before: (endpoint: string, then: () => void) => void hooks.set(endpoint, then),
    /** The next call to `endpoint` is applied, and its answer lost. */
    loseAnswer: (endpoint: string) => void lose.add(endpoint),
    /** The next call to `endpoint` is applied, and its answer malformed, as one result short. */
    malformAnswer: (endpoint: string) => void malform.add(endpoint),
    /**
     * As if the bot now talks to another store: a restored backup, which keeps what it had, or a new deployment,
     * empty and not imported yet.
     */
    restore(options: { empty?: boolean } = {}) {
      storeId = storeId === "store-1" ? "store-2" : "store-3";
      if (!options.empty) return;
      facts.clear();
      deleted.length = 0;
      teachers.clear();
      removed.length = 0;
      imported = false;
    },
  };
}
