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
  },
  event: {
    id: "tech-league/final-daring",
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
  },
  cohort: {
    id: "cohort-1",
    slug: "catalyst-2026",
    name: "GDGoC Catalyst 2026/27",
    status: "active",
    roles: [{ key: "hipster", name: "Hipster" }],
    discordChannelId: null,
  },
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
  },
};
