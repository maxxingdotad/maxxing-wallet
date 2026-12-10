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

/** A removed wallet takes its connections, and its trade choice and spend, with it. */
export function forgetWallet(walletId: string) {
  dropTrades(walletId);
  forgetPermissions(walletId);
  const saved = read();
  if (!saved.wallets[walletId]) return;
  delete saved.wallets[walletId];
  write(saved);
}

// ── Trades signed with no screen ────────────────────────────────────────────────────────────────────────────────────────
/**
 * The home site's trades (trade-autosign.ts) sign with no wallet screen by default. Per wallet, the user can choose "Ask me before
 * every trade", and every trade then shows the screen. Trades signed with no screen count their dollar coins (trade-spend.ts)
 * against a daily cap set by MAXXING (the trade policy): a trade that would pass it in any 24 hours shows the screen. Anything that
 * isn't a trade never comes here and always shows the screen.
 */
const TRADES_KEY = "maxxing.walletTrades.v1";
type TradesEntry = { ask?: boolean; spent?: { at: number; cents: string }[] };
type TradesSaved = { version: 1; wallets: Record<string, TradesEntry> };
const DAY_MS = 86_400_000;

function readTrades(): TradesSaved {
  try {
    const saved = JSON.parse(store().getItem(TRADES_KEY) ?? "null") as TradesSaved | null;
    if (saved?.version === 1 && saved.wallets && typeof saved.wallets === "object") return saved;
  } catch { /* damaged: no choice and no spend recorded */ }
  return { version: 1, wallets: {} };
}
const writeTrades = (saved: TradesSaved) => store().setItem(TRADES_KEY, JSON.stringify(saved));

/** Whether the user chose "Ask me before every trade" for this wallet. Off by default. */
export function askBeforeTrades(walletId: string | null | undefined): boolean {
  return Boolean(walletId && readTrades().wallets[walletId]?.ask === true);
}

/** Sets "Ask me before every trade" for a wallet. Only the wallet's own settings screen calls this. */
export function setAskBeforeTrades(walletId: string, ask: boolean) {
  const saved = readTrades();
  const entry = saved.wallets[walletId] ??= {};
  entry.ask = ask;
  writeTrades(saved);
}

const recent = (entry: TradesEntry | undefined, now: number) =>
  (entry?.spent ?? []).filter(item => Number.isFinite(item.at) && item.at > now - DAY_MS && item.at <= now && /^\d{1,30}$/.test(item.cents));

/** Dollar coins trades signed with no screen in the last 24 hours, in cents. */
export function tradeSpentCents(walletId: string | null | undefined, now = Date.now()): bigint {
  if (!walletId) return 0n;
  return recent(readTrades().wallets[walletId], now).reduce((sum, item) => sum + BigInt(item.cents), 0n);
}

/**
 * Counts `cents` against the daily cap and returns true, or returns false (counting nothing) when the user asks before every trade
 * or it would pass the cap; the trade then shows the screen. Called just before a trade signs with no screen.
 */
export function useTradeAllowance(walletId: string, cents: bigint, dailyCapUsd: number, now = Date.now()): boolean {
  if (cents < 0n || !Number.isFinite(dailyCapUsd) || dailyCapUsd < 0 || askBeforeTrades(walletId)) return false;
  const saved = readTrades(), entry = saved.wallets[walletId] ??= {};
  const kept = recent(entry, now);
  const spent = kept.reduce((sum, item) => sum + BigInt(item.cents), 0n);
  if (spent + cents > BigInt(Math.floor(dailyCapUsd * 100))) return false;
  if (cents > 0n) kept.push({ at: now, cents: cents.toString() });
  entry.spent = kept;
  writeTrades(saved);
  return true;
}

/** A removed wallet's choice and spend go with it. */
function dropTrades(walletId: string) {
  const saved = readTrades();
  if (!saved.wallets[walletId]) return;
  delete saved.wallets[walletId];
  writeTrades(saved);
}
