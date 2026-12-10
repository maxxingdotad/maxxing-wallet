/**
 * MAXXING's trade policy (@maxxing/wallet-core/trade-autosign): which requests are trades the wallet signs with no screen, and the
 * daily cap. The frame reads it from MAXXING's API itself, never from the page that asks, and keeps it for a minute. When it can't
 * be read, there is no policy and every trade shows the screen.
 */
import { parseTradePolicy, type TradePolicy } from "@maxxing/wallet-core/trade-autosign";
import { API_URL } from "./registry";

const KEEP_MS = 60_000;
let cached: { policy: TradePolicy | null; at: number } | null = null;
let loading: Promise<TradePolicy | null> | null = null;
let read = (): Promise<unknown> =>
  fetch(`${API_URL}/v1/wallet/trade-policy`, { credentials: "omit", referrerPolicy: "no-referrer", headers: { accept: "application/json" } })
    .then(response => response.ok ? response.json() : null);

export async function tradePolicy(now = Date.now()): Promise<TradePolicy | null> {
  if (cached && now - cached.at < KEEP_MS) return cached.policy;
  loading ??= read().then(raw => parseTradePolicy(raw)).catch(() => null).then(policy => {
    cached = { policy, at: Date.now() };
    loading = null;
    return policy;
  });
  return loading;
}

/** Tests: where the policy comes from, and forgetting the one kept. */
export function setTradePolicySource(source: () => Promise<unknown>) { read = source; cached = null; loading = null; }
