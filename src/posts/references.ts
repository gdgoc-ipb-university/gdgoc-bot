/**
 * What `{channel:<key>}` and `{role:<key>}` in `content/posts/` stand for: the chapter
 * server's channel and role ids. They aren't secret, and keeping them here keeps the
 * text readable. A key that isn't listed stops the post instead of reaching Discord.
 * `{action:<key>}`, in a post's `button:` lines only, is the custom id of a button the
 * bot answers.
 */
export const REFERENCES: References = {
  channel: {
    rules: "1570045531567300641",
    welcome: "1570045531567300639",
    announcements: "1570108793042378853",
    general: "1570045531567300643",
    "info-lomba": "1570088611364339763",
    "nyari-temen-lomba": "1570116306659844246",
    diskusi: "1570110924420030624",
    "galeri-gdgoc": "1570111672801042432",
    "event-stage": "1570122154513662033",
    verifikasi: "1579310907241140366",
  },
  role: {
    "core-team": "1570054875054870619",
    verified: "1579309925639913643",
    "tech-league": "1570610827721973821",
    "tl-software-development": "1579310192120692766",
    "tl-ui-ux": "1579310297800507442",
    "tl-business-plan": "1579310354121359553",
  },
  action: {
    "cek-status": "verifikasi:status",
  },
};

export interface References {
  channel: Readonly<Record<string, string>>;
  role: Readonly<Record<string, string>>;
  action?: Readonly<Record<string, string>>;
}
