import { vi } from "vitest";
import { SiteApiError } from "./api.ts";
import { LEAGUE, LEAGUE_CATEGORIES } from "./test-league.ts";
import type {
  SiteApi,
  SiteChanges,
  SiteCohort,
  SiteCohorts,
  SiteDiscordStatus,
  SiteDiscordStatusResponse,
  SiteEvent,
  SiteEvents,
  SiteLeague,
  SiteLeagueCategoryResponse,
  SiteLeagueResponse,
  SiteMemberOprec,
  SiteMemberOprecResponse,
  SiteMemorySearch,
  SiteProgram,
  SitePrograms,
  SiteTask,
  SiteTasks,
} from "./api.ts";

/** The time in the examples of gdgoc-web's docs/BOT_API.md. */
export const SERVER_TIME = 1794474000000;

/** The examples from gdgoc-web's docs/BOT_API.md, with made-up ids. */
export const EXAMPLE = {
  program: {
    id: "tech-league",
    name: "Tech League",
    description: "Untuk tim yang ingin menguji karya di kompetisi nasional.",
    schedule: "Pendaftaran 7 Desember 2026 – 6 Januari 2027.",
    url: "https://league.example.com/",
    scheduleUrl: "https://league.example.com/jadwal",
  } satisfies SiteProgram,
  event: {
    id: "tech-league/final-daring",
    kind: "milestone",
    program: "tech-league",
    title: "Final daring",
    phase: "Final",
    note: "Minggu, tiga cabang bersamaan.",
    start: "2027-01-17",
    end: "2027-01-17",
    startsAt: 1800118800000,
    endsAt: 1800205200000,
    url: "https://league.example.com/",
    updatedAt: null,
  } satisfies SiteEvent,
  cohort: {
    id: "cohort-1",
    slug: "catalyst-2026",
    name: "GDGoC Catalyst 2026/27",
    status: "active",
    roles: [{ key: "hipster", name: "Hipster" }],
    discordChannelId: null,
  } satisfies SiteCohort,
  task: {
    id: "task-1",
    title: "Wireframe halaman utama",
    kind: "regular",
    cohort: { id: "cohort-1", name: "GDGoC Catalyst 2026/27", roles: ["hipster"] },
    dueAt: 1796144340000,
    dueAtIso: "2026-12-01T16:59:00.000Z",
    url: "https://www.example.com/dashboard/tugas/wireframe-halaman-utama",
    publishedAt: 1794470400000,
    updatedAt: 1794470400000,
  } satisfies SiteTask,
  /** The member oprec, closed (gdgoc-web#464). */
  memberOprec: {
    open: false,
    message: "Batch berikutnya dibuka sekitar Februari",
    updatedAt: 1796108400000,
    url: "https://www.example.com/bergabung",
  } satisfies SiteMemberOprec,
  /** A flag task without a deadline (gdgoc-web#276). */
  undatedTask: {
    id: "task-2",
    title: "Join Discord",
    kind: "flag",
    cohort: null,
    dueAt: null,
    dueAtIso: null,
    url: "https://www.example.com/dashboard/tugas/join-discord",
    publishedAt: 1794470400000,
    updatedAt: 1794470400000,
  } satisfies SiteTask,
};

/** A site API answering with these lists, or failing every call with `error`. */
export function fakeSiteApi(
  lists: {
    programs?: SiteProgram[];
    events?: SiteEvent[];
    tasks?: SiteTask[];
    memberOprec?: SiteMemberOprec;
    memory?: SiteMemorySearch;
    discordStatus?: SiteDiscordStatus;
    /** Tech League's guide (#207); null for a site without the route, which answers 404. */
    league?: SiteLeague | null;
    error?: Error;
  } = {},
) {
  const answer = <T>(value: T) =>
    vi.fn(async (): Promise<T> => {
      if (lists.error) throw lists.error;
      return value;
    });
  return {
    programs: answer<SitePrograms>({ programs: lists.programs ?? [EXAMPLE.program], serverTime: SERVER_TIME }),
    events: answer<SiteEvents>({ events: lists.events ?? [], serverTime: SERVER_TIME }),
    cohorts: answer<SiteCohorts>({ cohorts: [EXAMPLE.cohort], serverTime: SERVER_TIME }),
    tasks: answer<SiteTasks>({ tasks: lists.tasks ?? [], serverTime: SERVER_TIME }),
    changes: vi.fn(
      async (since: number): Promise<SiteChanges> => ({ since, next: SERVER_TIME, tasks: [], events: [], serverTime: SERVER_TIME }),
    ),
    memberOprec: answer<SiteMemberOprecResponse>({ memberOprec: lists.memberOprec ?? EXAMPLE.memberOprec, serverTime: SERVER_TIME }),
    searchMemory: vi.fn(async (query: string, limit?: number): Promise<SiteMemorySearch> => {
      void query;
      void limit;
      if (lists.error) throw lists.error;
      return lists.memory ?? { matches: [], meaning: true, serverTime: SERVER_TIME };
    }),
    discordStatus: vi.fn(async (discordId: string): Promise<SiteDiscordStatusResponse> => {
      void discordId;
      if (lists.error) throw lists.error;
      return { status: lists.discordStatus ?? { linked: false, member: false, league: null }, serverTime: SERVER_TIME };
    }),
    league: vi.fn(async (): Promise<SiteLeagueResponse> => {
      if (lists.error) throw lists.error;
      if (lists.league === null) throw new SiteApiError("request", "/bot/v1/league", "answered 404", { status: 404 });
      return { league: lists.league ?? LEAGUE, serverTime: SERVER_TIME };
    }),
    leagueCategory: vi.fn(async (slug: string): Promise<SiteLeagueCategoryResponse> => {
      if (lists.error) throw lists.error;
      const category = Object.values(LEAGUE_CATEGORIES).find((each) => each.slug === slug);
      if (lists.league === null || !category) throw new SiteApiError("request", `/bot/v1/league/categories/${slug}`, "answered 404", { status: 404 });
      return { category, serverTime: SERVER_TIME };
    }),
  } satisfies SiteApi;
}
