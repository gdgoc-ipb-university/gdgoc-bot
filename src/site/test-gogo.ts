import { SiteApiError } from "./api.ts";
import type { ChannelReport, FactPush, FactResult, GogoSync, ImportAnswer, ImportBody, SiteChannel, SiteFact as CheckedFact, SiteTeacher, TeacherPush, TeacherResult } from "./gogo.ts";
import type { SiteFactFields } from "../store/sync.ts";

/**
 * An in-memory site for the sync's tests, following gdgoc-web `docs/GOGO.md`: versions from one
 * counter, refs, tombstones, conflicts on a stale `baseVersion`, and `by` checks for `chat`.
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
  const reported = { channels: [] as ChannelReport[][], activity: [] as unknown[] };
  /** Versions the current push wrote, which count as the bot's own. */
  let ownVersions = new Set<number>();
  const stamp = () => ({ storeId, serverTime: 0 });
  const next = () => ++counter;

  const add = (ref: string | null, fact: SiteFactFields): SiteFact => {
    const made: SiteFact = { id: `k${String(counter + 1)}`, ref, ...fact, triggers: [...fact.triggers], version: next() };
    facts.set(made.id, made);
    return made;
  };
  const find = (name: { id?: string; ref?: string }) => (name.id ? facts.get(name.id) : [...facts.values()].find((each) => each.ref === name.ref));
  const fail = () => {
    if (down) throw down;
  };

  const site: GogoSync = {
    async changes(since) {
      fail();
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
      fail();
      calls.push({ endpoint: "facts", body: changes });
      ownVersions = new Set();
      const results = changes.map((change) => {
        if (change.op === "create") {
          const known = change.ref ? [...facts.values()].find((each) => each.ref === change.ref) : undefined;
          if (known) return { status: "created" as const, ref: change.ref, id: known.id, version: known.version };
          if (change.by.kind === "chat" && (change.fact.source !== "member" || change.fact.pinned)) return { status: "rejected" as const, ref: change.ref, reason: "not_allowed" };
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
        if (change.by.kind === "chat" && (fact.source !== "member" || fact.pinned)) return { status: "rejected" as const, id: fact.id, reason: "not_allowed", fact: { ...fact } };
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
      return { results: results as unknown as FactResult[], ...stamp() };
    },
    async pushTeachers(changes: readonly TeacherPush[]) {
      fail();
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
      return { results: results as unknown as TeacherResult[], ...stamp() };
    },
    async channels(list) {
      fail();
      calls.push({ endpoint: "channels", body: list });
      reported.channels.push([...list]);
      return { known: list.length, ...stamp() };
    },
    async activity(days) {
      fail();
      calls.push({ endpoint: "activity", body: days });
      reported.activity.push(days);
      return { days: days.length, skipped: [], ...stamp() };
    },
    async import(body: ImportBody): Promise<ImportAnswer> {
      fail();
      calls.push({ endpoint: "import", body });
      if (imported) return { already: true, facts: body.facts.flatMap(({ ref }) => [...facts.values()].filter((each) => each.ref === ref).map((each) => ({ ref, id: each.id }))) };
      imported = true;
      for (const teacher of body.teachers) teachers.set(teacher.discordId, { discordId: teacher.discordId, name: teacher.name, allowedAt: teacher.allowedAt, version: next() });
      return {
        already: false,
        answer: {
          facts: body.facts.map(({ ref, fact }) => ({ ref, status: "created" as const, ...pick(add(ref, fact)), reason: undefined })),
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
    /** As if the bot now talks to a restored backup. */
    restore: () => void (storeId = "store-2"),
  };
}
