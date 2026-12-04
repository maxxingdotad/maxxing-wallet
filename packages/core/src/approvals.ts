/**
 * Which partner apps each wallet has connected to. Kept in the wallet's own storage, per wallet: connecting one wallet
 * says nothing about another. An app without an entry here gets nothing but the connect screen.
 */
import { forgetPermissions, revokePermission } from "./permissions";

export type AppApproval ={ appId: string; name: string; origins: string[]; approvedAt: number; lastUsedAt: number };
type Saved = { version: 1; wallets: Record<string, Record<string, AppApproval>> };

const KEY = "maxxing.walletApps.v1";
const MAX_APPS_PER_WALLET = 100;

const store = () => localStorage;
function valid(entry: unknown): entry is AppApproval {
  const e = entry as AppApproval;
  return !!e && typeof e.appId === "string" && typeof e.name === "string" && Array.isArray(e.origins) && e.origins.every(o => typeof o === "string")
    && Number.isFinite(e.approvedAt) && Number.isFinite(e.lastUsedAt);
}
function read(): Saved {
  try {
    const saved = JSON.parse(store().getItem(KEY) ?? "null") as Saved | null;
    if (saved?.version === 1 && saved.wallets && typeof saved.wallets === "object") {
      const wallets: Saved["wallets"] = {};
      for (const [wallet, apps] of Object.entries(saved.wallets)) {
        if (!apps || typeof apps !== "object") continue;
        wallets[wallet] = Object.fromEntries(Object.entries(apps).filter(([id, entry]) => valid(entry) && entry.appId === id));
      }
      return { version: 1, wallets };
    }
  } catch { /* a damaged record means no app is connected */ }
  return { version: 1, wallets: {} };
}
const write = (saved: Saved) => store().setItem(KEY, JSON.stringify(saved));

export function listApprovals(walletId: string): AppApproval[] {
  return Object.values(read().wallets[walletId] ?? {}).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/** The app's entry, only if the request comes from one of the websites the user connected it on. */
export function approvalFor(walletId: string, appId: string, origin: string): AppApproval | null {
  const entry = read().wallets[walletId]?.[appId];
  return entry && entry.origins.includes(origin) ? entry : null;
}

export function approve(walletId: string, app: { id: string; name: string }, origin: string, now = Date.now()): AppApproval {
  const saved = read();
  const apps = saved.wallets[walletId] ??= {};
  const previous = apps[app.id];
  if (!previous && Object.keys(apps).length >= MAX_APPS_PER_WALLET) {
    const oldest = Object.values(apps).sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
    if (oldest) delete apps[oldest.appId];
  }
  const entry: AppApproval = {
    appId: app.id, name: app.name, origins: [...new Set([...(previous?.origins ?? []), origin])],
    approvedAt: previous?.approvedAt ?? now, lastUsedAt: now,
  };
  apps[app.id] = entry;
  write(saved);
  return entry;
}

export function touch(walletId: string, appId: string, now = Date.now()) {
  const saved = read(), entry = saved.wallets[walletId]?.[appId];
  if (!entry) return;
  entry.lastUsedAt = now;
  write(saved);
}

export function revoke(walletId: string, appId: string): boolean {
  // A disconnected app keeps no permission to sign without asking.
  revokePermission(walletId, appId);
  const saved = read(), apps = saved.wallets[walletId];
  if (!apps?.[appId]) return false;
  delete apps[appId];
  if (!Object.keys(apps).length) delete saved.wallets[walletId];
  write(saved);
  return true;
}

/** A removed wallet takes its connections, and its one-tap choice, with it. */
export function forgetWallet(walletId: string) {
  dropOneTap(walletId);
  forgetPermissions(walletId);
  const saved = read();
  if (!saved.wallets[walletId]) return;
  delete saved.wallets[walletId];
  write(saved);
}

// ── One-tap signing ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * By default every signature, including the home site's own, is shown to the user for approval first. One-tap signing lets the
 * home site's requests (trades, sign-in) be signed without a prompt. It is off unless the user turns it on for a wallet, on the
 * wallet's own screen, and can be turned off at any time. It always ends: the user picks how long (an hour, a day or a week, never
 * longer), and after that every request asks again. It also has a daily limit in dollar coins (one-tap-spend.ts): $500 unless the
 * user picks another when turning it on; a request that would pass it in any 24 hours, or that allows an unlimited amount, asks as
 * usual. Anything that isn't exactly `{ on: true, since, until, limitUsd }` with `until` still ahead and a listed limit counts as off.
 */
const ONE_TAP_KEY = "maxxing.walletOneTap.v2";
type OneTapEntry = { on: boolean; since: number; until: number; limitUsd: number; spent?: { at: number; cents: string }[] };
type OneTapSaved = { version: 2; wallets: Record<string, OneTapEntry> };

/** The daily limits the screen offers, in dollars. */
export const ONE_TAP_LIMITS = [100, 500, 2_000, 10_000] as const;
export type OneTapLimit = (typeof ONE_TAP_LIMITS)[number];
export const DEFAULT_ONE_TAP_LIMIT: OneTapLimit = 500;
const DAY_MS = 86_400_000;

/** How long one-tap can stay on, as the screen offers it. The longest is a week. */
export const ONE_TAP_DURATIONS = [
  { id: "hour", label: "1 hour", ms: 3_600_000 },
  { id: "day", label: "24 hours", ms: 86_400_000 },
  { id: "week", label: "7 days", ms: 7 * 86_400_000 },
] as const;
export type OneTapDuration = (typeof ONE_TAP_DURATIONS)[number]["id"];
const MAX_ONE_TAP_MS = ONE_TAP_DURATIONS.at(-1)!.ms;

function readOneTap(): OneTapSaved {
  try {
    const saved = JSON.parse(store().getItem(ONE_TAP_KEY) ?? "null") as OneTapSaved | null;
    if (saved?.version === 2 && saved.wallets && typeof saved.wallets === "object") return saved;
  } catch { /* damaged: off */ }
  return { version: 2, wallets: {} };
}

/** When one-tap ends for this wallet (ms), or null when it is off or already ended. */
export function oneTapUntil(walletId: string | null | undefined, now = Date.now()): number | null {
  if (!walletId) return null;
  const entry = readOneTap().wallets[walletId];
  if (entry?.on !== true || !Number.isFinite(entry.since) || !Number.isFinite(entry.until)) return null;
  // A record claiming more than the longest choice, or from the future, or a limit the screen doesn't offer, was not written by
  // this screen: off.
  if (entry.until <= now || entry.since > now || entry.until - entry.since > MAX_ONE_TAP_MS) return null;
  if (!(ONE_TAP_LIMITS as readonly number[]).includes(entry.limitUsd)) return null;
  return entry.until;
}

/** The daily limit in dollars while one-tap is on, or null. */
export function oneTapLimitUsd(walletId: string | null | undefined, now = Date.now()): number | null {
  return oneTapUntil(walletId, now) === null ? null : readOneTap().wallets[walletId!]!.limitUsd;
}

const recent = (entry: OneTapEntry, now: number) =>
  (entry.spent ?? []).filter(item => Number.isFinite(item.at) && item.at > now - DAY_MS && item.at <= now && /^\d{1,30}$/.test(item.cents));

/** Dollar coins one-tap signed in the last 24 hours, in cents. */
export function oneTapSpentCents(walletId: string | null | undefined, now = Date.now()): bigint {
  if (oneTapUntil(walletId, now) === null) return 0n;
  return recent(readOneTap().wallets[walletId!]!, now).reduce((sum, item) => sum + BigInt(item.cents), 0n);
}

/**
 * Counts `cents` against the daily limit and returns true, or returns false (counting nothing) when one-tap is off or it would pass
 * the limit; the request then asks as usual. Called just before one-tap signs.
 */
export function useOneTapAllowance(walletId: string, cents: bigint, now = Date.now()): boolean {
  if (cents < 0n || oneTapUntil(walletId, now) === null) return false;
  const saved = readOneTap(), entry = saved.wallets[walletId]!;
  const kept = recent(entry, now);
  const spent = kept.reduce((sum, item) => sum + BigInt(item.cents), 0n);
  if (spent + cents > BigInt(entry.limitUsd) * 100n) return false;
  if (cents > 0n) kept.push({ at: now, cents: cents.toString() });
  entry.spent = kept;
  store().setItem(ONE_TAP_KEY, JSON.stringify(saved));
  return true;
}

/** Whether one-tap signing is on for this wallet right now. Off by default, and off again once its time is up. */
export function oneTapEnabled(walletId: string | null | undefined, now = Date.now()): boolean {
  return oneTapUntil(walletId, now) !== null;
}

/**
 * Turns one-tap signing on (for one of ONE_TAP_DURATIONS) or off for a wallet. Only the wallet's own settings screen calls this,
 * after the user chooses.
 */
export function setOneTap(walletId: string, on: boolean, duration: OneTapDuration = "day", now = Date.now(), limitUsd: OneTapLimit = DEFAULT_ONE_TAP_LIMIT) {
  const saved = readOneTap();
  if (on) {
    const choice = ONE_TAP_DURATIONS.find(item => item.id === duration);
    if (!choice) throw new Error("ONE_TAP_DURATION_INVALID");
    if (!(ONE_TAP_LIMITS as readonly number[]).includes(limitUsd)) throw new Error("ONE_TAP_LIMIT_INVALID");
    // Spend from the last 24 hours carries over when it's turned on again, so turning it off and on doesn't reset the limit.
    const carried = saved.wallets[walletId] ? recent(saved.wallets[walletId]!, now) : [];
    saved.wallets[walletId] = { on: true, since: now, until: now + choice.ms, limitUsd, spent: carried };
  } else if (saved.wallets[walletId]?.on) {
    // Off, keeping the last 24 hours' spend for the next time it's turned on.
    const carried = recent(saved.wallets[walletId]!, now);
    if (carried.length) saved.wallets[walletId] = { on: false, since: 0, until: 0, limitUsd: 0, spent: carried };
    else delete saved.wallets[walletId];
  } else return;
  store().setItem(ONE_TAP_KEY, JSON.stringify(saved));
}

/** A removed wallet's one-tap record, spend included, goes with it. */
function dropOneTap(walletId: string) {
  const saved = readOneTap();
  if (!saved.wallets[walletId]) return;
  delete saved.wallets[walletId];
  store().setItem(ONE_TAP_KEY, JSON.stringify(saved));
}
