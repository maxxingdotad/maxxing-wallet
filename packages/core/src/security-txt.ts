/**
 * MAXXING's security contact and bug bounty program, from the public settings admin manages (Settings → Security → Bug bounty):
 * the `security.txt` file (RFC 9116) every MAXXING site serves at /.well-known/security.txt, and the values the bug bounty page at
 * developers.maxxing.ad/security shows. The settings registry takes its defaults from here, so the page, the file and admin agree.
 * No imports, so the wallet builds on its own (like app-links.ts).
 */
export const SECURITY_PAGE = "https://developers.maxxing.ad/security";
export const WALLET_THREAT_MODEL_PAGE = "https://developers.maxxing.ad/security/wallet";
export const SECURITY_TXT_PATH = "/.well-known/security.txt";
/** The sites that serve the file. Each lists its own address as Canonical. */
export const SECURITY_TXT_SITES = ["https://maxxing.ad", "https://developers.maxxing.ad", "https://wallet.maxxing.ad"] as const;

export const DEFAULT_SECURITY_CONTACT = "support@maxxing.ad";
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
/** Reward ranges in USDC, per severity. */
export const DEFAULT_REWARDS: Record<Severity, { min: number; max: number }> = {
  critical: { min: 5_000, max: 25_000 },
  high: { min: 1_000, max: 5_000 },
  medium: { min: 250, max: 1_000 },
  low: { min: 50, max: 250 },
};
export const DEFAULT_FIRST_REPLY_HOURS = 72;
export const DEFAULT_ASSESS_DAYS = 10;
/** A hall-of-thanks entry: a name, optionally followed by `|` and an https link (no commas: the list is comma-separated). */
export const THANKS_ITEM_PATTERN = "[^|,]{1,60}(\\|https://[^\\s,|]+)?";

const EMAIL = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/;
const https = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^https:\/\/\S+$/i.test(text)) return null;
  try { const url = new URL(text); return url.protocol === "https:" && !url.username && !url.password ? text : null; } catch { return null; }
};
const whole = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : fallback);

export type SecurityProgram = {
  /** Rewards are paid while on; reports are always welcome. */
  enabled: boolean;
  /** The contact as shown (an email address or an https page) and as a link (`mailto:` or the page). */
  contact: string;
  contactHref: string;
  /** An https link to a public encryption key, or null. */
  encryption: string | null;
  rewards: { severity: Severity; min: number; max: number }[];
  firstReplyHours: number;
  assessDays: number;
  thanks: { name: string; url: string | null }[];
};

/** The program from MAXXING's public settings (the values the apps read at start); anything missing or unusable falls back to its default. */
export function securityProgram(values: Record<string, unknown>): SecurityProgram {
  const raw = typeof values["security.contact"] === "string" ? (values["security.contact"] as string).trim() : "";
  const contact = EMAIL.test(raw) || https(raw) ? raw : DEFAULT_SECURITY_CONTACT;
  const rewards = SEVERITIES.map(severity => {
    const a = whole(values[`security.bounty.${severity}Min`], DEFAULT_REWARDS[severity].min);
    const b = whole(values[`security.bounty.${severity}Max`], DEFAULT_REWARDS[severity].max);
    return { severity, min: Math.min(a, b), max: Math.max(a, b) };
  });
  const list = Array.isArray(values["security.bounty.thanks"]) ? (values["security.bounty.thanks"] as unknown[]) : [];
  const thanks = list.flatMap(item => {
    if (typeof item !== "string") return [];
    const [name, link] = item.split("|").map(part => part.trim());
    return name ? [{ name: name.slice(0, 60), url: https(link) }] : [];
  });
  const enabled = values["security.bounty.enabled"];
  return {
    enabled: typeof enabled === "boolean" ? enabled : true,
    contact,
    contactHref: EMAIL.test(contact) ? `mailto:${contact}` : contact,
    encryption: https(values["security.encryption"]),
    rewards,
    firstReplyHours: whole(values["security.firstReplyHours"], DEFAULT_FIRST_REPLY_HOURS) || DEFAULT_FIRST_REPLY_HOURS,
    assessDays: whole(values["security.assessDays"], DEFAULT_ASSESS_DAYS) || DEFAULT_ASSESS_DAYS,
    thanks,
  };
}

/** How long a file stays valid: under a year, as RFC 9116 recommends. A file made on request (maxxing.ad) says 180 days. */
export const SECURITY_TXT_DAYS = 180;
/** A file written into a static build (developers, wallet) says 360 days: every deploy writes a fresh one. */
export const BUILT_SECURITY_TXT_DAYS = 360;

/**
 * The file for one site (`site` is its origin, e.g. https://maxxing.ad). `now` sets Expires (rounded down to the day, so the text
 * stays the same all day and caches well). The bug bounty page is always a second Contact, so a file built before admin changed
 * the address still leads to the current one.
 */
export function securityTxt(input: { site: string; values?: Record<string, unknown>; now: Date; days?: number }): string {
  const program = securityProgram(input.values ?? {});
  const day = Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate());
  const expires = new Date(day + (input.days ?? SECURITY_TXT_DAYS) * 86_400_000).toISOString().replace(".000Z", "Z");
  return [
    `# MAXXING security contact. How to report, what is in scope and what we reward: ${SECURITY_PAGE}`,
    `Contact: ${program.contactHref}`,
    ...(program.contactHref === `${SECURITY_PAGE}#report` ? [] : [`Contact: ${SECURITY_PAGE}#report`]),
    `Expires: ${expires}`,
    ...(program.encryption ? [`Encryption: ${program.encryption}`] : []),
    `Acknowledgments: ${SECURITY_PAGE}#thanks`,
    "Preferred-Languages: en",
    `Canonical: ${input.site.replace(/\/+$/, "")}${SECURITY_TXT_PATH}`,
    `Policy: ${SECURITY_PAGE}`,
    "",
  ].join("\n");
}
