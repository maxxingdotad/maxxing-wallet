/**
 * Live balances in the extension: while a window shows balances, each network it shows is checked for new blocks (one cheap call per
 * network at the admin-set pace; more only when a block landed), the API's live signal says when its webhooks saw a transfer, and
 * coming back to the window reads again. Any of these tells the screen to read its balances again (lib/balances.ts); none of them is
 * taken as the balance itself. One watcher for the whole window: several screens following the same network share one check loop.
 * No WebSocket (the extension's policy allows none): the signal is a plain HTTPS read every few seconds.
 */
import { createBalanceWatcher, documentVisibility, evmBalanceProbe, followLiveSignal, solanaBalanceProbe, type BalanceChange, type BalanceTarget } from "@maxxing/wallet-sdk";
import type { Network } from "./chains";
import { rpc } from "./rpc";
import { readLiveSignal } from "./balances";

let shared: ReturnType<typeof createBalanceWatcher> | null = null;
const watcher = () => shared ??= createBalanceWatcher({ visibility: documentVisibility() });

/** The check targets for an account on these networks (EVM by its 0x address, Solana by its own). */
export function liveTargets(account: { evm: string; solana: string }, networks: readonly Network[]): BalanceTarget[] {
  return networks.map(network => {
    const solana = network.family === "SOLANA";
    const address = solana ? account.solana : account.evm;
    const call = (method: string, params: unknown[]) => rpc<unknown>(network.rpc, method, params, 8_000);
    return { networkId: network.networkId, address, probe: () => (solana ? solanaBalanceProbe(call, address) : evmBalanceProbe(call, address)) };
  }).filter(target => Boolean(target.address));
}

/**
 * Calls `onChange` when the account's balances may have changed on any of these networks (batched), until the returned function
 * is called. The screen then reads its balances again.
 */
export function followBalances(account: { evm: string; solana: string }, networks: readonly Network[], onChange: (changes: BalanceChange[]) => void) {
  const w = watcher();
  const stopWatch = w.watch(liveTargets(account, networks), changes => {
    // A change our own block check found: the API's cached balances for that address expire before the screen reads them.
    const seen = [...new Set(changes.filter(c => c.reason === "block").map(c => c.address))];
    void Promise.all(seen.map(address => readLiveSignal(address, true))).finally(() => onChange(changes));
  }, [account.evm, account.solana].filter(Boolean));
  const addresses = [...new Set([account.evm, ...(networks.some(n => n.family === "SOLANA") ? [account.solana] : [])].filter(Boolean))];
  const stopSignals = addresses.map(address => followSignal(w, address));
  return () => { stopWatch(); for (const stop of stopSignals) stop(); };
}

/** One signal read loop per address however many screens follow it. */
const signals = new Map<string, { count: number; stop: () => void }>();
function followSignal(w: ReturnType<typeof watcher>, address: string) {
  const key = address.startsWith("0x") ? address.toLowerCase() : address;
  const entry = signals.get(key) ?? { count: 0, stop: followLiveSignal(w, address, readLiveSignal, { visibility: documentVisibility() }) };
  entry.count += 1;
  signals.set(key, entry);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--entry.count <= 0) { entry.stop(); signals.delete(key); }
  };
}
