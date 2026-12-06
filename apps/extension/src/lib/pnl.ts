/**
 * Profit and loss for the open account, from MAXXING's Data API (GET /v1/public/wallets/:address/portfolio, read as the wallet
 * surface): each held token's cost basis and PnL, and the account's totals. Extra to the balances, never in their way: a token
 * the answer leaves out simply shows no PnL, and when the view is switched off (403 DATA_PRODUCT_OFF), or the API can't answer,
 * there is no PnL at all and nothing says so.
 */
import type { PnlPosition, PnlSummary, WalletPortfolio } from "@maxxing/wallet-sdk";
import { API_URL, NETWORK_WAIT_MS } from "./balances";

const APP_ID = "maxxing-extension";
/** An answer younger than this is used as it is (the API caches its own for a few seconds too). */
const FRESH_MS = 30_000;

export type Pnl = {
  /** Both addresses' totals together. */
  totalPnlUsd: number | null; pnlPct: number | null; valueUsd: number | null;
  /** Each position by `networkId|address` (the address in lowercase). */
  positions: Map<string, PnlPosition>;
};

/** The key a holding and a position share. A network's own coin has no address, and no position. */
export const pnlKey = (networkId: string | undefined, address: string | null | undefined) => networkId && address ? `${networkId}|${address.toLowerCase()}` : "";

const num = (value: string | number | null | undefined) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);

async function one(address: string): Promise<WalletPortfolio | null> {
  try {
    const response = await fetch(`${API_URL}/v1/public/wallets/${encodeURIComponent(address)}/portfolio?state=open&sort=value`, { headers: { "x-maxxing-app": APP_ID }, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(NETWORK_WAIT_MS) });
    // 403 DATA_PRODUCT_OFF (switched off), a plan limit or any other refusal: no PnL, quietly.
    if (!response.ok) return null;
    const body = await response.json() as Partial<WalletPortfolio>;
    return body && typeof body.summary === "object" && body.summary && Array.isArray(body.items) ? body as WalletPortfolio : null;
  } catch { return null; }
}

/** Two summaries as one: amounts add up; the percentage is the total PnL over what both put in. */
function combine(summaries: PnlSummary[]): Pick<Pnl, "totalPnlUsd" | "pnlPct" | "valueUsd"> {
  const priced = summaries.filter(s => num(s.totalPnlUsd) !== null);
  if (!priced.length) return { totalPnlUsd: null, pnlPct: null, valueUsd: null };
  let pnl = 0, invested = 0, value = 0;
  for (const s of priced) {
    const total = num(s.totalPnlUsd)!, pct = s.pnlPct;
    pnl += total; value += num(s.valueUsd) ?? 0;
    // What was put in: the API's own (total PnL over its percentage), else what was bought.
    invested += pct ? total / (pct / 100) : num(s.boughtUsd) ?? 0;
  }
  return { totalPnlUsd: pnl, pnlPct: invested > 0 ? (pnl / invested) * 100 : null, valueUsd: value };
}

const recent = new Map<string, { at: number; pnl: Pnl | null }>(), reading = new Map<string, Promise<Pnl | null>>();

/** The account's PnL (its EVM and Solana addresses), or null when there is none to show. `force` (refresh) always asks. */
export async function accountPnl(account: { evm: string; solana: string }, force = false): Promise<Pnl | null> {
  const key = `${account.evm.toLowerCase()}|${account.solana}`;
  const last = recent.get(key);
  if (!force && last && Date.now() - last.at < FRESH_MS) return last.pnl;
  const running = reading.get(key);
  if (running) return running;
  const read = Promise.all([one(account.evm), one(account.solana)]).then(answers => {
    const got = answers.filter((a): a is WalletPortfolio => a !== null);
    const positions = new Map<string, PnlPosition>();
    for (const answer of got) for (const p of answer.items) if (p?.token?.chainId && p.token.address) positions.set(pnlKey(p.token.chainId, p.token.address), p);
    const pnl: Pnl | null = got.length ? { ...combine(got.map(a => a.summary)), positions } : null;
    recent.set(key, { at: Date.now(), pnl });
    return pnl;
  }).finally(() => reading.delete(key));
  reading.set(key, read);
  return read;
}

/** "+$12.34" / "−$5.00": a signed dollar amount. */
export const signedUsd = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "+4.20%" / "−3.10%". */
export const signedPct = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%`;
/** "3d 4h", "5h 12m", "8m": how long a position has been held. */
export function heldFor(seconds: number) {
  const m = Math.floor(seconds / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d >= 1 ? `${d}d${h % 24 ? ` ${h % 24}h` : ""}` : h >= 1 ? `${h}h${m % 60 ? ` ${m % 60}m` : ""}` : `${Math.max(1, m)}m`;
}
export { num as pnlNumber };
