/**
 * Live balances in the wallet window's "Your wallet": while it is open, MAXXING's live signal (pushes from its webhooks) and a block
 * check on the EVM networks the wallet holds something on tell the screen to read its balances again; so does coming back to the
 * window. The window's connect-src allows only the API, so block checks go through the API's read-only wallet relay, at most three
 * networks and never quicker than every 15 s (the relay allows 60 calls a minute per visitor). Solana has no relay here: its
 * balances follow the signal and the window coming back.
 */
import { createBalanceWatcher, documentVisibility, evmBalanceProbe, followLiveSignal, type BalanceChange, type LiveSignal } from "@maxxing/wallet-sdk";
import { API_URL } from "../registry";
import { rpc } from "./insight";

const MAX_CHAINS = 3, MIN_PACE_MS = 15_000;

/** The API's live signal for one address (null when it can't answer). `changed`: our block check saw a change. */
export async function readLiveSignal(address: string, appId: string | null, changed = false, fetcher: typeof fetch = fetch): Promise<LiveSignal | null> {
  try {
    const query = new URLSearchParams({ ...(appId ? { app: appId } : {}), ...(changed ? { changed: "1" } : {}) });
    const response = await fetcher(`${API_URL}/v1/wallet-apps/live/${encodeURIComponent(address)}${query.size ? `?${query}` : ""}`, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return null;
    const body = await response.json() as LiveSignal;
    if (typeof body?.enabled !== "boolean") return null;
    // This window's own floor on the pace, whatever the API says.
    return { ...body, paceMs: Math.max(MIN_PACE_MS, Number(body.paceMs) || 0), coveredPaceMs: Math.max(MIN_PACE_MS, Number(body.coveredPaceMs) || 0), covered: Array.isArray(body.covered) ? body.covered : [], changes: Array.isArray(body.changes) ? body.changes : [] };
  } catch { return null; }
}

/** The EVM networks to check: those the wallet holds the most on (by value), at most three. */
export function chainsToWatch(holdings: readonly { chainId: string; valueUsd: string | null }[]) {
  const byChain = new Map<string, number>();
  for (const h of holdings) if (/^eip155:\d+$/.test(h.chainId)) byChain.set(h.chainId, (byChain.get(h.chainId) ?? 0) + (Number(h.valueUsd) || 0));
  return [...byChain.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_CHAINS).map(([chainId]) => chainId);
}

/** Follows the wallet until the returned function is called; `onChange` then reads the balances again. */
export function followWallet(wallet: { evm: string; solana: string }, chainIds: readonly string[], appId: string | null, onChange: (changes: BalanceChange[]) => void) {
  const visibility = documentVisibility();
  const watcher = createBalanceWatcher({ visibility, settings: { paceMs: MIN_PACE_MS, coveredPaceMs: 30_000 } });
  const targets = chainIds.map(chainId => {
    const id = Number(chainId.split(":")[1]);
    return { networkId: chainId, address: wallet.evm, probe: () => evmBalanceProbe((method, params) => rpc<unknown>(id, method, params), wallet.evm) };
  });
  const stopWatch = watcher.watch(targets, changes => {
    const fromBlocks = changes.some(c => c.reason === "block");
    void (fromBlocks ? readLiveSignal(wallet.evm, appId, true) : Promise.resolve(null)).finally(() => onChange(changes));
  }, [wallet.evm, wallet.solana].filter(Boolean));
  const stops = [wallet.evm, wallet.solana].filter(Boolean).map(address => followLiveSignal(watcher, address, a => readLiveSignal(a, appId), { visibility }));
  return () => { stopWatch(); for (const stop of stops) stop(); watcher.stop(); };
}
