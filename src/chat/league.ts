import type { SiteLeague, SiteLeagueCategory } from "../site/api.ts";
import { formatDays } from "../wib.ts";

/**
 * Tech League as `read_site` gives it to the model (#207): the site's guide and a category's guidebook
 * (gdgoc-web#674), as lines of text. Every rule, date and figure is the site's; these only lay it out.
 */

/** WIB days and the times they open and close, as the site gives its windows and events. */
export interface LeagueWindow {
  start: string;
  end: string;
  startsAt: number;
  endsAt: number;
}

export type WindowState = "upcoming" | "open" | "closed";

/** Before a window opens, while it's open, or after it closed. */
export function windowState(window: Pick<LeagueWindow, "startsAt" | "endsAt">, at: number): WindowState {
  return at < window.startsAt ? "upcoming" : at < window.endsAt ? "open" : "closed";
}

/** HH.MM in WIB. */
const clock = (at: number) => new Date(at + 7 * 60 * 60_000).toISOString().slice(11, 16).replace(":", ".");

/** Its days, with the hour it opens where that isn't midnight: `7–9 Desember 2026, mulai 14.00 WIB`. */
function windowDays(window: LeagueWindow): string {
  const late = window.startsAt > Date.parse(`${window.start}T00:00:00+07:00`);
  return `${formatDays(window.start, window.end)}${late ? `, mulai ${clock(window.startsAt)} WIB` : ""}`;
}

const rupiah = (price: number) => `Rp${price.toLocaleString("id-ID")}`;

/** Where a wave or window stands at `at`, for the model, which doesn't work it out itself. */
const now = (window: LeagueWindow, at: number) => ({ upcoming: "", open: ", berlaku sekarang", closed: ", sudah lewat" })[windowState(window, at)];

/** Team registration at `at`, from the site's window, or the bot's own when the site's can't be read. */
export function registrationLine(window: LeagueWindow, at: number): string {
  const closes = formatDays(window.end, window.end);
  const state = {
    upcoming: `belum dibuka. Dibuka ${formatDays(window.start, window.start)} pukul ${clock(window.startsAt)} WIB dan ditutup akhir ${closes} (23.59 WIB). Sebelum itu tim belum bisa dibentuk dan kode undangan belum bisa dipakai.`,
    open: `dibuka sekarang, sampai akhir ${closes} (23.59 WIB).`,
    closed: `sudah ditutup pada ${closes}.`,
  }[windowState(window, at)];
  return `Pendaftaran tim Tech League: ${state} Terbuka untuk siapa pun, member GDGoC IPB atau bukan, lewat Daftar di halaman Tech League.`;
}

const templates = (list: SiteLeague["categories"][number]["templates"]) => list.map((template) => `${template.label} ${template.url}`).join("; ");

/** The guide, after the registration and the timeline: who, fees, works, categories, prizes, withdrawal, pages and the FAQ. */
export function guideLines(guide: SiteLeague, at: number): string[] {
  const { fees, links, withdrawal } = guide;
  const pages = [
    `daftar ${links.register}`,
    `jadwal ${links.schedule}`,
    `tanya jawab ${links.faq}`,
    `twibbon ${links.twibbon}`,
    `Bantuan di Dashboard Peserta ${links.help}`,
    `berkas panitia ${links.files}`,
    ...(links.rubric ? [`rubrik penilaian ${links.rubric}`] : []),
    ...(links.helpdesk ? [`helpdesk ${links.helpdesk}`] : []),
  ];
  return [
    `Peserta: ${guide.entrants}, dalam tim ${guide.teamSize.min}–${guide.teamSize.max} orang. Tema semua kategori: ${guide.theme}.`,
    `Biaya pendaftaran${fees.per === "team" ? " per tim" : ""}, menurut gelombang saat kapten mendaftarkan tim:`,
    ...fees.waves.map((wave) => `- ${wave.label}, ${windowDays(wave)}: ${wave.price === null ? "harganya belum ditetapkan" : rupiah(wave.price)}${now(wave, at)}`),
    `Batas bayar: ${fees.payWithinDays} hari WIB terhitung dari hari kapten mendaftarkan tim, hari itu termasuk, sampai 23.59 WIB hari terakhirnya. Batas tiap tim tampil di Dashboard Peserta.`,
    `Pengumpulan karya di Dashboard Peserta (Karya): ${windowDays(guide.submission)}, ditutup 23.59 WIB hari terakhirnya${now(guide.submission, at)}.`,
    "Kategori, masing-masing dengan halaman, guidebook, dan templatenya (isi guidebook-nya: read_site tech_league dengan category):",
    ...guide.categories.map((category) => {
      const book = category.guidebook ? `Guidebook (PDF): ${category.guidebook.url}${category.guidebook.download && category.guidebook.download !== category.guidebook.url ? ` · Unduh: ${category.guidebook.download}` : ""}` : "Guidebook belum dibagikan";
      return `- ${category.name} (category: ${category.track}): ${category.summary} Halaman: ${category.url} · ${book} · Template: ${templates(category.templates)}`;
    }),
    `Hadiah di tiap kategori: ${guide.prizes.map((prize) => `${prize.place}: ${prize.prize}`).join("; ")}.`,
    `Mengundurkan diri: ${withdrawal.rule} ${withdrawal.kinds.map((kind) => `${kind.label}: ${kind.template} ${kind.url}`).join("; ")}. Surat pernyataannya ${withdrawal.statement} ${withdrawal.refund}`,
    `Halaman Tech League: ${guide.url} · ${pages.join(" · ")}`,
    `Tanya jawab dari ${links.faq}:`,
    ...guide.faq.map((item) => `- ${item.question} ${item.text}`),
  ];
}

/** A stage's judging: each aspect with its weight, in the guidebook's parts and order. */
function judgingLines(stage: string, judging: SiteLeagueCategory["criteria"]["final"]): string[] {
  return [
    `Kriteria penilaian ${stage}:`,
    ...judging.parts.flatMap((part) => [...(part.name ? [`${part.name}:`] : []), ...part.items.map((item) => `- ${item.aspect} (${item.weight}%)${item.detail ? `: ${item.detail}` : ""}`)]),
    ...(judging.note ? [judging.note] : []),
  ];
}

/** One category's guidebook, word for word as the site has it, and what a team hands in. */
export function categoryLines(category: SiteLeagueCategory): string[] {
  const work = (item: SiteLeagueCategory["works"][number]) => {
    const how = [item.required ? "wajib" : "tidak wajib", ...(item.rule ? [item.rule] : []), ...(item.hosts ? [`tautan di ${item.hosts.join(" atau ")}`] : item.kind === "link" ? ["tautan"] : [])];
    return `- ${item.label} (${how.join(", ")}): ${item.hint}`;
  };
  return [
    `Guidebook Tech League kategori ${category.name}, dari situs. Halaman: ${category.url} · ${category.guidebook ? `Guidebook (PDF): ${category.guidebook.url}` : "Guidebook belum dibagikan"}`,
    `Deskripsi: ${category.description}`,
    `Latar belakang: ${category.background}`,
    "Tujuan:",
    ...category.goals.map((goal) => `- ${goal}`),
    `Tema: ${category.theme}`,
    `${category.agentHeading ?? "Kriteria agen AI"}:`,
    ...category.agentRules.map((rule) => `- ${rule.title}: ${rule.text}`),
    "Karya tahap Preliminary, diunggah di Dashboard Peserta (Karya):",
    ...category.works.map(work),
    `Tahap Final: ${category.final}`,
    ...judgingLines("tahap Preliminary", category.criteria.preliminary),
    ...judgingLines("tahap Final", category.criteria.final),
    ...(category.criteria.note ? [category.criteria.note] : []),
    `Template: ${templates(category.templates)}`,
    "Narahubung kategori ini ada di halaman kategorinya dan di guidebook-nya.",
  ];
}
