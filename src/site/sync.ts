import type { Logger } from "../log.ts";
import { toSiteFact, type SiteFact as StoredSiteFact, type Store } from "../store/store.ts";
import type { FactChange, Queued, TeacherChange } from "../store/sync.ts";
import { SiteApiError, isTransient } from "./api.ts";
import type { FactPush, FactResult, GogoSync, SiteChannel, SiteChanges, SiteFact, TeacherPush, TeacherResult } from "./gogo.ts";

/**
 * The bot's side of the website sync (#129, gdgoc-web `docs/GOGO.md`): a one-time import, then
 * about every minute push the queued fact and teacher changes and pull what changed on the site.
 * The bot always answers from its own store; when the site can't be reached the changes wait in
 * the outbox and the loop backs off. Never sends member notes, message text, or who said a
 * learned fact.
 */

/** Between rounds while all is well. */
export const SYNC_INTERVAL_MS = 60_000;
/** The longest wait between rounds while the site fails. */
export const SYNC_MAX_BACKOFF_MS = 10 * 60_000;
/** The site takes at most this many changes per push. */
export const FACT_PUSH_LIMIT = 100;
export const TEACHER_PUSH_LIMIT = 50;
/** Pages pulled in one round at most, so a huge backlog doesn't hold the loop. */
const PULL_PAGES = 20;

/** Keys in `sync_state`. */
export const SYNC_STATE = {
  imported: "imported",
  storeId: "storeId",
  version: "version",
  channelsConfigured: "channelsConfigured",
  channels: "channels",
  lastSync: "lastSync",
} as const;

/** A channel setting the site decides once staff configure them; the bot keeps the last pulled. */
export type ChannelSetting = Omit<SiteChannel, "version"> & { version: number };

/** A pulled fact in the bot's store's shape: a rule keeps its trust in `taught_as`, never `source`. */
export function fromSiteFact(fact: SiteFact): StoredSiteFact {
  const rule = fact.kind === "rule";
  return {
    kind: fact.kind,
    text: fact.text,
    topic: fact.topic,
    source: rule ? "member" : fact.source === "staff" ? "staff" : "member",
    keywords: rule ? [...fact.triggers] : [],
    taughtBy: rule ? (fact.teacherId ?? undefined) : undefined,
    taughtAs: rule ? (fact.source === "trusted" ? "trusted" : "staff") : undefined,
    pinned: fact.pinned,
    createdAt: fact.createdAt,
    lastUsedAt: fact.lastUsedAt,
    siteId: fact.id,
    siteVersion: fact.version,
    ref: fact.ref,
  };
}

export interface SyncLoopOptions {
  store: Store;
  site: GogoSync;
  log: Logger;
  now?: () => number;
  /** The display name of a teacher for the import, from the server's member list; null when unknown. */
  teacherName?: (userId: string) => string | null;
  /** Told after each pull that changed the channel settings, or whether staff configured them. */
  channelsChanged?: () => void;
  /** Runs at the end of each round that reached the site, for the channels and activity reports. */
  afterRound?: () => Promise<void>;
}

export interface SyncLoop {
  /** Starts queuing changes and runs the first round at once. */
  start(): void;
  stop(): void;
  /** One round now: import if not done, push, pull. Resolves when it's done; never throws. */
  round(): Promise<boolean>;
  /** The pulled channel settings, while staff have configured them; undefined otherwise. */
  channels(): ReadonlyMap<string, ChannelSetting> | undefined;
}

export function createSyncLoop({ store, site, log, now = Date.now, teacherName = () => null, channelsChanged, afterRound }: SyncLoopOptions): SyncLoop {
  const { sync } = store;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<boolean> | undefined;
  let stopped = false;
  let delay = SYNC_INTERVAL_MS;
  /** Failures that need a person are logged once until a round succeeds. */
  let reported: string | undefined;
  let channels = readChannels();

  function readChannels(): Map<string, ChannelSetting> | undefined {
    if (sync.syncState(SYNC_STATE.channelsConfigured) !== "true") return undefined;
    const kept = JSON.parse(sync.syncState(SYNC_STATE.channels) ?? "[]") as ChannelSetting[];
    return new Map(kept.map((setting) => [setting.id, setting]));
  }

  /** Imports every fact and teacher once, with the refs the site will know them by. */
  async function importOnce(): Promise<void> {
    if (sync.syncState(SYNC_STATE.imported) === "true") return;
    const facts = store.facts().filter((fact) => fact.ref !== undefined);
    const teachers = store.teachers();
    const answer = await site.import({
      facts: facts.map((fact) => ({ ref: fact.ref ?? "", fact: toSiteFact(fact) })),
      teachers: teachers.map((teacher) => ({ discordId: teacher.userId, name: teacherName(teacher.userId), allowedAt: teacher.addedAt, by: /^\d+$/.test(teacher.addedBy) ? teacher.addedBy : null })),
    });
    if (answer.already) {
      // Done before, maybe with its answer lost: the pull from 0 brings each fact with its ref.
      log.info("site sync import was already done", { facts: answer.facts.length });
    } else {
      for (const result of answer.answer.facts) {
        const local = store.factByRef(result.ref);
        if (!local) continue;
        if (result.status === "created" && result.id && result.version !== undefined) store.setFactSite(local.id, result.id, result.version);
        // The site refused it: drop it here too, so both keep the same facts.
        else if (result.status === "rejected") store.removeSiteFact({ ref: result.ref });
      }
      log.info("site sync imported", {
        facts: answer.answer.facts.filter((each) => each.status === "created").length,
        rejected: answer.answer.facts.filter((each) => each.status === "rejected").length,
        teachers: answer.answer.teachers,
      });
    }
    sync.setSyncState(SYNC_STATE.imported, "true");
    sync.setSyncState(SYNC_STATE.version, "0");
  }

  /** A queued change as the site takes it, named by site id when the bot has one, else by ref. */
  function toPush(change: FactChange): FactPush | undefined {
    const local = (change.siteId ? store.factBySiteId(change.siteId) : undefined) ?? (change.ref ? store.factByRef(change.ref) : undefined);
    const siteId = local?.siteId ?? change.siteId;
    const name = siteId ? { id: siteId } : change.ref ? { ref: change.ref } : undefined;
    if (change.op === "create") return change.ref ? { op: "create", ref: change.ref, fact: change.fact, by: change.by } : undefined;
    if (!name) return undefined;
    if (change.op === "touch") return { op: "touch", lastUsedAt: change.lastUsedAt, ...name };
    if (change.op === "delete") return { op: "delete", baseVersion: local?.siteVersion ?? change.baseVersion, reason: change.reason, by: change.by, ...name };
    const { kind, text, topic, source, teacherId, triggers, pinned } = change.fact;
    return { op: "update", baseVersion: local?.siteVersion ?? 0, fact: { kind, text, topic, source, teacherId, triggers, pinned }, by: change.by, ...name };
  }

  function applyFactResult(push: FactPush, result: FactResult): void {
    const local = (result.id ? store.factBySiteId(result.id) : undefined) ?? ("ref" in push && push.ref ? store.factByRef(push.ref) : undefined) ?? (result.ref ? store.factByRef(result.ref) : undefined);
    switch (result.status) {
      case "created":
      case "updated":
      case "deleted":
        if (local && result.id && result.version !== undefined) store.setFactSite(local.id, result.id, result.version);
        return;
      case "touched":
        return;
      case "conflict":
        // Staff changed it on the page since: the site's copy wins.
        if (result.fact) store.putSiteFact(fromSiteFact(result.fact));
        return;
      case "gone":
        store.removeSiteFact({ siteId: result.id ?? null, ref: result.ref ?? ("ref" in push ? (push.ref ?? null) : null) });
        return;
      case "rejected":
        log.warn("site sync refused a fact change", { op: push.op, reason: result.reason });
        if (result.fact) store.putSiteFact(fromSiteFact(result.fact));
        else if (push.op === "create") store.removeSiteFact({ ref: push.ref });
        return;
    }
  }

  async function pushFacts(): Promise<void> {
    for (;;) {
      const queued: Queued<FactChange>[] = sync.outbox("fact", FACT_PUSH_LIMIT);
      if (queued.length === 0) return;
      // Many touches of one fact need only the last.
      const lastTouch = new Map<string, number>();
      queued.forEach((each, index) => {
        if (each.change.op === "touch") lastTouch.set(each.change.ref ?? each.change.siteId ?? "", index);
      });
      const pushes: { push: FactPush }[] = [];
      queued.forEach((each, index) => {
        const { change } = each;
        if (change.op === "touch" && lastTouch.get(change.ref ?? change.siteId ?? "") !== index) return;
        const push = toPush(change);
        if (push) pushes.push({ push });
      });
      if (pushes.length > 0) {
        const answer = await site.pushFacts(pushes.map((each) => each.push));
        noteStore(answer.storeId);
        answer.results.forEach((result, index) => {
          const pushed = pushes[index];
          if (pushed) applyFactResult(pushed.push, result);
        });
      }
      sync.dropOutbox(queued.map((each) => each.id));
      if (queued.length < FACT_PUSH_LIMIT) return;
    }
  }

  function applyTeacherResult(result: TeacherResult): void {
    const allowed = result.status === "conflict" ? result.allowed === true : result.status !== "removed";
    if (allowed) store.putSiteTeacher(result.discordId, null, now(), result.version);
    else store.removeSiteTeacher(result.discordId);
  }

  async function pushTeachers(): Promise<void> {
    for (;;) {
      const queued: Queued<TeacherChange>[] = sync.outbox("teacher", TEACHER_PUSH_LIMIT);
      if (queued.length === 0) return;
      const pushes: TeacherPush[] = queued.map(({ change }) =>
        change.op === "allow"
          ? { ...change, baseVersion: store.teachers().find((each) => each.userId === change.discordId)?.siteVersion ?? 0 }
          : { ...change },
      );
      const answer = await site.pushTeachers(pushes);
      noteStore(answer.storeId);
      for (const result of answer.results) {
        // An unchanged allow keeps the local teacher; only the version moves.
        if (result.status === "unchanged" && !store.isTeacher(result.discordId)) continue;
        applyTeacherResult(result);
      }
      sync.dropOutbox(queued.map((each) => each.id));
      if (queued.length < TEACHER_PUSH_LIMIT) return;
    }
  }

  /** A different `storeId` means another deployment or a restored backup: start again from 0, as a reset. */
  let pullFromZero = false;
  function noteStore(storeId: string): void {
    const known = sync.syncState(SYNC_STATE.storeId);
    if (known !== undefined && known !== storeId) pullFromZero = true;
  }

  function applyChanges(page: SiteChanges, reset: boolean): void {
    if (reset) {
      store.keepSiteFacts(new Set(page.facts.map((each) => each.id)));
      store.keepSiteTeachers(new Set(page.teachers.map((each) => each.discordId)));
    }
    for (const each of page.facts) store.putSiteFact(fromSiteFact(each));
    for (const each of page.deletedFacts) store.removeSiteFact({ siteId: each.id, ref: each.ref });
    for (const each of page.teachers) store.putSiteTeacher(each.discordId, null, each.allowedAt, each.version);
    for (const each of page.removedTeachers) store.removeSiteTeacher(each.discordId);
    const settings = reset ? new Map<string, ChannelSetting>() : new Map((JSON.parse(sync.syncState(SYNC_STATE.channels) ?? "[]") as ChannelSetting[]).map((each) => [each.id, each]));
    for (const each of page.channels) settings.set(each.id, { ...each });
    const before = `${sync.syncState(SYNC_STATE.channelsConfigured) ?? ""}${sync.syncState(SYNC_STATE.channels) ?? ""}`;
    sync.setSyncState(SYNC_STATE.channels, JSON.stringify([...settings.values()]));
    sync.setSyncState(SYNC_STATE.channelsConfigured, String(page.channelsConfigured));
    if (before !== `${String(page.channelsConfigured)}${JSON.stringify([...settings.values()])}`) {
      channels = readChannels();
      channelsChanged?.();
    }
  }

  async function pull(): Promise<void> {
    let since = pullFromZero ? 0 : Number(sync.syncState(SYNC_STATE.version) ?? "0");
    let first = true;
    for (let page = 0; page < PULL_PAGES; page++) {
      const answer = await site.changes(since);
      const known = sync.syncState(SYNC_STATE.storeId);
      // Another store than the one stored: whatever this answer says, start from 0 as a reset.
      if (known !== undefined && known !== answer.storeId && since !== 0) {
        log.warn("site sync found another store, and pulls everything again");
        pullFromZero = true;
        since = 0;
        first = true;
        sync.setSyncState(SYNC_STATE.storeId, answer.storeId);
        continue;
      }
      applyChanges(answer, answer.reset || (pullFromZero && first));
      sync.setSyncState(SYNC_STATE.storeId, answer.storeId);
      sync.setSyncState(SYNC_STATE.version, String(answer.version));
      since = answer.version;
      first = false;
      if (!answer.more) break;
    }
    pullFromZero = false;
  }

  async function round(): Promise<boolean> {
    if (running) return running;
    running = (async () => {
      try {
        await importOnce();
        await pushFacts();
        await pushTeachers();
        await pull();
        await afterRound?.();
        sync.setSyncState(SYNC_STATE.lastSync, String(now()));
        if (reported) log.info("site sync works again");
        reported = undefined;
        delay = SYNC_INTERVAL_MS;
        return true;
      } catch (error) {
        if (!(error instanceof SiteApiError)) {
          log.error("site sync failed", { error });
        } else if (isTransient(error) && error.kind !== "unavailable") {
          // Down or busy: the outbox waits, and the next round comes later.
          log.warn("site sync could not reach the site", { kind: error.kind, status: error.status, endpoint: error.endpoint, outbox: sync.outboxSize() });
        } else if (reported !== error.kind) {
          // A wrong key, a missing route, a bad request or a site without the key needs a person.
          reported = error.kind;
          log.error("site sync needs someone to look", { kind: error.kind, status: error.status, endpoint: error.endpoint, error });
        }
        const asked = error instanceof SiteApiError ? (error.retryAfterMs ?? 0) : 0;
        delay = Math.min(Math.max(delay * 2, asked), SYNC_MAX_BACKOFF_MS);
        return false;
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void round().then(schedule);
    }, delay);
    timer.unref();
  }

  return {
    start() {
      sync.startSyncing();
      void round().then(schedule);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    round,
    channels: () => channels,
  };
}
