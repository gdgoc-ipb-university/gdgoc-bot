import type { Logger } from "../log.ts";
import { toSiteFact, type CommunityFact, type SiteFact as StoredSiteFact, type Store } from "../store/store.ts";
import type { ChangeBy, FactChange, Queued, TeacherChange } from "../store/sync.ts";
import { SiteApiError, isTransient } from "./api.ts";
import type { FactPush, FactResult, GogoSync, SiteChannel, SiteChanges, SiteFact, TeacherResult } from "./gogo.ts";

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

/** The site answered from another store than the one the bot synced with. */
class StoreChanged extends Error {
  readonly storeId: string;
  constructor(storeId: string) {
    super("the site's store changed");
    this.storeId = storeId;
    this.name = "StoreChanged";
  }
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
  /** Whether to queue what the site never got, after the next pull: at start, and after a new store or a full outbox. */
  let requeue = true;
  /** The full outbox is logged once until it empties. */
  let overflowing = false;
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
      checkStore(answer.answer.storeId);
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
    // Queued before the site had the fact: the bot's own create, once known, is the base.
    const baseVersion = change.baseVersion ?? local?.siteVersion ?? 0;
    if (change.op === "delete") return { op: "delete", baseVersion, reason: change.reason, by: change.by, ...name };
    const { kind, text, topic, source, teacherId, triggers, pinned } = change.fact;
    return { op: "update", baseVersion, fact: { kind, text, topic, source, teacherId, triggers, pinned }, by: change.by, ...name };
  }

  function applyFactResult(push: FactPush, change: FactChange, result: FactResult): void {
    const ref = change.ref ?? ("ref" in push ? push.ref : undefined) ?? result.ref ?? undefined;
    const local = (result.id ? store.factBySiteId(result.id) : undefined) ?? (ref ? store.factByRef(ref) : undefined);
    switch (result.status) {
      case "created":
      case "updated":
      case "deleted":
        if (result.version === undefined) return;
        if (local && result.id) store.setFactSite(local.id, result.id, result.version);
        // What was changed here meanwhile, on the version this push started from, now starts from the one it made,
        // even when the fact is gone here: a delete waiting for its create's version.
        if (ref) sync.rebase("fact", ref, push.op === "update" || push.op === "delete" ? push.baseVersion : null, result.version);
        return;
      case "touched":
        return;
      case "conflict":
        // Staff changed it on the page since: the site's copy wins.
        if (result.fact) store.putSiteFact(fromSiteFact(result.fact));
        return;
      case "gone":
        store.removeSiteFact({ siteId: result.id ?? null, ref: ref ?? null });
        return;
      case "rejected":
        log.warn("site sync refused a fact change", { op: push.op, reason: result.reason });
        if (result.fact) store.putSiteFact(fromSiteFact(result.fact));
        else if (push.op === "create") store.removeSiteFact({ ref: push.ref });
        return;
    }
  }

  async function pushFacts(queued: readonly Queued<FactChange>[]): Promise<void> {
    // Many touches of one fact need only the last.
    const lastTouch = new Map<string, number>();
    queued.forEach((each, index) => {
      if (each.change.op === "touch") lastTouch.set(each.change.ref ?? each.change.siteId ?? "", index);
    });
    const pushes: { queued: Queued<FactChange>; push: FactPush }[] = [];
    queued.forEach((each, index) => {
      const { change } = each;
      if (change.op === "touch" && lastTouch.get(change.ref ?? change.siteId ?? "") !== index) return;
      const push = toPush(change);
      if (push) pushes.push({ queued: each, push });
    });
    const again = new Set<number>();
    if (pushes.length > 0) {
      const answer = await site.pushFacts(pushes.map((each) => each.push));
      checkStore(answer.storeId);
      /** Versions of the creates in this push, by ref: the site may have had some from a push whose answer was lost. */
      const created = new Map<string, number>();
      answer.results.forEach((result, index) => {
        const pushed = pushes[index];
        if (!pushed) return;
        const { change } = pushed.queued;
        if (result.status === "created" && result.version !== undefined && change.ref) created.set(change.ref, result.version);
        const own = change.ref ? created.get(change.ref) : undefined;
        if (result.status === "conflict" && (change.op === "update" || change.op === "delete") && change.baseVersion === null && own !== undefined && result.fact?.version === own) {
          // Made before the site had the fact, whose create the site already had: once more, on that create's version.
          sync.replaceOutbox(pushed.queued.id, { ...change, baseVersion: own });
          again.add(pushed.queued.id);
          return;
        }
        applyFactResult(pushed.push, change, result);
      });
    }
    sync.dropOutbox(queued.filter((each) => !again.has(each.id)).map((each) => each.id));
  }

  function applyTeacherResult(change: TeacherChange, result: TeacherResult): void {
    const { discordId, version } = result;
    sync.setTeacherVersion(discordId, version);
    // A conflict means the page changed them since: what waits here was made on an older version, and loses too.
    if (result.status !== "conflict") sync.rebase("teacher", discordId, change.baseVersion, version);
    // A change made here meanwhile decides whether they teach.
    if (sync.waits("teacher", discordId)) return;
    const allowed = result.status === "conflict" ? result.allowed === true : result.status === "allowed" || (result.status === "unchanged" && change.op === "allow");
    if (allowed) store.putSiteTeacher(discordId, null, now(), version);
    else store.removeSiteTeacher(discordId, version);
  }

  async function pushTeachers(queued: readonly Queued<TeacherChange>[]): Promise<void> {
    const answer = await site.pushTeachers(queued.map(({ change }) => ({ ...change })));
    checkStore(answer.storeId);
    answer.results.forEach((result, index) => {
      const change = queued[index]?.change;
      if (change) applyTeacherResult(change, result);
    });
    sync.dropOutbox(queued.map((each) => each.id));
  }

  /** Pushes the outbox in the order the changes were made, facts and teachers alike, so a new teacher's rule follows their allow. */
  async function push(): Promise<void> {
    for (;;) {
      const run = sync.outboxRun({ fact: FACT_PUSH_LIMIT, teacher: TEACHER_PUSH_LIMIT });
      if (!run) return;
      if (run.kind === "fact") await pushFacts(run.queued);
      else await pushTeachers(run.queued);
    }
  }

  /**
   * Checks the site answered from the store the bot synced with; another means another deployment or a restored backup,
   * whose ids and versions mean nothing here.
   */
  function checkStore(storeId: string): void {
    const known = sync.syncState(SYNC_STATE.storeId);
    if (known === undefined) sync.setSyncState(SYNC_STATE.storeId, storeId);
    else if (known !== storeId) throw new StoreChanged(storeId);
  }

  /** For another store: keeps every fact and teacher, forgets the old store's ids and versions, and imports them again. */
  function startOver(storeId: string): void {
    log.warn("site sync found another store on the site, and imports Gogo's memory again");
    store.forgetSite();
    sync.setSyncState(SYNC_STATE.imported, "false");
    sync.setSyncState(SYNC_STATE.version, "0");
    sync.setSyncState(SYNC_STATE.storeId, storeId);
    requeue = true;
  }

  function applyChanges(page: SiteChanges): void {
    for (const each of page.facts) store.putSiteFact(fromSiteFact(each));
    for (const each of page.deletedFacts) store.removeSiteFact({ siteId: each.id, ref: each.ref });
    for (const each of page.teachers) store.putSiteTeacher(each.discordId, null, each.allowedAt, each.version);
    for (const each of page.removedTeachers) store.removeSiteTeacher(each.discordId, each.version);
  }

  function applyChannels(pages: readonly SiteChanges[], reset: boolean): void {
    const settings = reset ? new Map<string, ChannelSetting>() : new Map((JSON.parse(sync.syncState(SYNC_STATE.channels) ?? "[]") as ChannelSetting[]).map((each) => [each.id, each]));
    for (const page of pages) for (const each of page.channels) settings.set(each.id, { ...each });
    const configured = String(pages.at(-1)?.channelsConfigured ?? false);
    const before = `${sync.syncState(SYNC_STATE.channelsConfigured) ?? ""}${sync.syncState(SYNC_STATE.channels) ?? ""}`;
    sync.setSyncState(SYNC_STATE.channels, JSON.stringify([...settings.values()]));
    sync.setSyncState(SYNC_STATE.channelsConfigured, configured);
    if (before !== `${configured}${JSON.stringify([...settings.values()])}`) {
      channels = readChannels();
      channelsChanged?.();
    }
  }

  async function pull(): Promise<void> {
    let since = Number(sync.syncState(SYNC_STATE.version) ?? "0");
    const pages: SiteChanges[] = [];
    let reset = false;
    for (let page = 0; page < PULL_PAGES; page++) {
      const answer = await site.changes(since);
      checkStore(answer.storeId);
      // A reset starts again from 0; what's gone from the site goes here once every page is in.
      if (answer.reset) {
        reset = true;
        pages.length = 0;
      }
      applyChanges(answer);
      pages.push(answer);
      since = answer.version;
      if (!answer.more) break;
    }
    const complete = pages.at(-1)?.more === false;
    if (reset && complete) {
      store.keepSiteFacts(new Set(pages.flatMap((page) => page.facts.map((each) => each.id))));
      store.keepSiteTeachers(new Set(pages.flatMap((page) => page.teachers.map((each) => each.discordId))));
    }
    if (pages.length > 0) applyChannels(pages, reset);
    // A reset not pulled to its end starts over next round.
    if (!reset || complete) sync.setSyncState(SYNC_STATE.version, String(since));
  }

  /** Who may create a fact the site never had, as the site checks it; undefined for staff's, whose person isn't kept. */
  function creatorOf(fact: CommunityFact): ChangeBy | undefined {
    const shape = toSiteFact(fact);
    if (shape.kind === "fact" && shape.source === "member" && !shape.pinned) return { kind: "chat", discordId: null };
    if (shape.kind !== "rule" || !fact.taughtBy) return undefined;
    if (shape.source === "staff") return { kind: "staff", discordId: fact.taughtBy };
    return store.isTeacher(fact.taughtBy) ? { kind: "teacher", discordId: fact.taughtBy } : undefined;
  }

  /**
   * Queues what the site never got: facts and teachers kept while the sync was off, or whose changes the full outbox
   * dropped. Staff's facts can't be sent without who added them, and are only counted.
   */
  function queueUnsynced(): void {
    requeue = false;
    let staffs = 0;
    for (const fact of store.facts()) {
      if (fact.siteId !== undefined || fact.ref === undefined || sync.creates(fact.ref)) continue;
      const by = creatorOf(fact);
      if (by) sync.queueFact({ op: "create", ref: fact.ref, siteId: null, fact: toSiteFact(fact), by });
      else staffs++;
    }
    for (const teacher of store.teachers()) {
      if (teacher.siteVersion !== undefined || !/^\d+$/.test(teacher.addedBy) || sync.waits("teacher", teacher.userId)) continue;
      sync.queueTeacher({ op: "allow", discordId: teacher.userId, name: teacherName(teacher.userId), by: teacher.addedBy, baseVersion: sync.teacherVersion(teacher.userId) });
    }
    if (staffs > 0) log.warn("site sync can't send staff's facts kept while it was off; add them again on the page", { facts: staffs });
  }

  /** One pass: import if not done, push, pull, then queue what the site never got. */
  async function pass(): Promise<void> {
    await importOnce();
    await push();
    await pull();
    if (requeue) {
      queueUnsynced();
      await push();
    }
  }

  async function round(): Promise<boolean> {
    if (running) return running;
    running = (async () => {
      try {
        const dropped = sync.overflowed();
        if (dropped > 0) {
          if (!overflowing) log.warn("site sync outbox was full, and dropped the oldest changes", { dropped });
          overflowing = true;
          requeue = true;
        }
        try {
          await pass();
        } catch (error) {
          if (!(error instanceof StoreChanged)) throw error;
          startOver(error.storeId);
          await pass();
        }
        if (sync.outboxSize() === 0) overflowing = false;
        await afterRound?.();
        sync.setSyncState(SYNC_STATE.lastSync, String(now()));
        if (reported) log.info("site sync works again");
        reported = undefined;
        delay = SYNC_INTERVAL_MS;
        return true;
      } catch (error) {
        sync.release();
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
