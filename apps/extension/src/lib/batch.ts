/**
 * Several calls from a site as one approval (EIP-5792 `wallet_sendCalls`). An ordinary account can't run them as one atomic
 * transaction, so the wallet says so (`atomic: unsupported`) and runs them one after another, in order, from the approval window:
 * each call is filled from the chain (nonce, gas, fees), signed exactly as shown, sent, and waited for before the next one is
 * filled, because a later call (a swap) often needs an earlier one (its approval) to have landed. The user approves once; a call
 * that fails on the network stops the rest. Progress is kept in session storage under `calls:<id>` for `wallet_getCallsStatus`.
 */
import { getAddress } from "viem";
import { approvalView, type ApprovalView } from "@maxxing/wallet-core/request-view";
import * as wallet from "./wallet";
import { decode } from "./codec";
import { evmNetwork } from "./chains";
import { draftEvmCall, sendEvm } from "./send";
import { rpc } from "./rpc";
import { activity, grantedTo, sites } from "./store";
import type { Pending } from "./protocol";
import { writeCalls, type CallsReceipt, type CallsRecord } from "./batch-status";
import { answer } from "./approval";

/**
 * The user approved the batch: the site gets its id at once (so its page can follow the status), and the window runs the calls.
 * The request's slot is freed then, so the window closing later is not a decline.
 */
export async function approveCalls(pending: Pending, review: BatchReview, windowId: number | undefined, onStep: Parameters<typeof runCalls>[2], stillOpen?: () => boolean) {
  if (!review.request) throw new Error(review.refused || "This batch isn't valid.");
  if (!grantedTo(await sites.get(pending.origin), wallet.snapshot().public)) throw new Error("This site was connected with another account.");
  const record: CallsRecord = { id: newCallsId(), origin: pending.origin, chainId: review.request.chainId, total: review.request.calls.length, hashes: [], receipts: [], done: false, stopped: false, ...(windowId !== undefined ? { windowId } : {}) };
  await writeCalls(record);
  await sites.touch(pending.origin);
  await answer(pending, { ok: true, result: { id: record.id } });
  await runCalls(record, review.request, onStep, stillOpen);
  return record;
}

/** Most calls one request may hold: an approval and a swap need two; a long list is more likely a trick than a need. */
export const MAX_CALLS = 10;
/** How long the window waits for each call to land before it stops (the rest is then not sent). */
const RECEIPT_WAIT_MS = 180_000;

export type BatchCall = { to: `0x${string}`; data?: `0x${string}`; value: bigint };
export type BatchRequest = { address: string; chainId: number; calls: BatchCall[] };

/** Reads a site's batch strictly; null when anything is off. */
export function parseCalls(params: unknown): BatchRequest | null {
  const p = params as { address?: unknown; chainId?: unknown; calls?: unknown } | null;
  if (!p || typeof p.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(p.address)) return null;
  if (typeof p.chainId !== "number" || !Number.isSafeInteger(p.chainId) || p.chainId <= 0) return null;
  if (!Array.isArray(p.calls) || p.calls.length < 1 || p.calls.length > MAX_CALLS) return null;
  const calls: BatchCall[] = [];
  for (const raw of p.calls as unknown[]) {
    const c = raw as { to?: unknown; data?: unknown; value?: unknown } | null;
    if (!c || typeof c.to !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(c.to)) return null;
    if (c.data !== undefined && (typeof c.data !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(c.data))) return null;
    if (typeof c.value !== "bigint" || c.value < 0n) return null;
    calls.push({ to: getAddress(c.to), ...(c.data && c.data !== "0x" ? { data: c.data as `0x${string}` } : {}), value: c.value });
  }
  return { address: p.address, chainId: p.chainId, calls };
}

export type BatchReview = { refused: string; network: ReturnType<typeof evmNetwork>; steps: ApprovalView[]; request: BatchRequest | null };

/** Each call's own review (the same screen a single transaction gets), or why the batch can't run. */
export async function reviewCalls(pending: Pending): Promise<BatchReview> {
  const open = wallet.snapshot().public;
  const empty = { network: null, steps: [], request: null };
  if (!grantedTo(await sites.get(pending.origin), open)) return { refused: "This site was connected with another account. Connect it again to use this one.", ...empty };
  const request = parseCalls(decode(pending.params));
  if (!request) return { refused: "This batch isn't valid.", ...empty };
  if (request.address.toLowerCase() !== open!.evm.toLowerCase()) return { refused: "WALLET_CHANGED", ...empty };
  const network = evmNetwork(request.chainId);
  if (!network?.evmChainId) return { refused: "MAXXING Wallet doesn't support this network.", ...empty };
  try {
    const steps = request.calls.map(call => approvalView("evm.signTransaction", { transaction: { chainId: request.chainId, to: call.to, value: call.value, ...(call.data ? { data: call.data } : {}) } }, pending.origin, open!).view);
    return { refused: "", network, steps, request };
  } catch (e) { return { refused: e instanceof Error ? e.message : String(e), ...empty }; }
}

/** A new batch id (EIP-5792: unique per sender, up to 4096 bytes). */
export const newCallsId = () => `0x${[...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, "0")).join("")}`;

async function waitForReceipt(rpcUrls: readonly string[], hash: string, stillOpen: () => boolean): Promise<CallsReceipt | null> {
  const until = Date.now() + RECEIPT_WAIT_MS;
  while (Date.now() < until && stillOpen()) {
    const receipt = await rpc<{ status: string; transactionHash: string; blockHash: string; blockNumber: string; gasUsed: string; logs?: unknown[] } | null>(rpcUrls, "eth_getTransactionReceipt", [hash]).catch(() => null);
    if (receipt) return { status: receipt.status === "0x1" ? "0x1" : "0x0", transactionHash: receipt.transactionHash, blockHash: receipt.blockHash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed, logs: Array.isArray(receipt.logs) ? receipt.logs : [] };
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  return null;
}

/**
 * Runs an approved batch: for each call, fill it from the chain, sign it, send it, wait for it to land. Stops at the first call that
 * fails, never lands, or can't be filled (a later call that would revert), and records why. `onStep` reports progress to the window.
 */
export async function runCalls(record: CallsRecord, request: BatchRequest, onStep: (index: number, phase: "sending" | "waiting" | "done") => void, stillOpen: () => boolean = () => true) {
  const network = evmNetwork(request.chainId);
  if (!network?.evmChainId) throw new Error("MAXXING Wallet doesn't support this network.");
  const open = wallet.snapshot().public;
  if (!open || open.evm.toLowerCase() !== request.address.toLowerCase()) throw new Error("WALLET_CHANGED");
  const stop = async (error: string) => { record.stopped = true; record.error = error; await writeCalls(record); };
  for (const [index, call] of request.calls.entries()) {
    if (!stillOpen()) return stop("The window was closed before every call was sent.");
    onStep(index, "sending");
    let hash: string;
    try {
      const draft = await draftEvmCall({ network, from: open.evm, call: { to: call.to, value: call.value, ...(call.data ? { data: call.data } : {}) } });
      // What gets signed is the call that was approved: the same contract, data and amount, on the same network.
      const tx = draft.transaction as { to?: string; data?: string; value?: bigint; chainId: number };
      if (tx.chainId !== request.chainId || tx.to?.toLowerCase() !== call.to.toLowerCase() || (tx.data ?? undefined) !== call.data || (tx.value ?? 0n) !== call.value) throw new Error("The call changed before it was signed.");
      hash = (await sendEvm(draft)).id;
    } catch (e) { return stop(e instanceof Error ? e.message : String(e)); }
    record.hashes.push(hash);
    await writeCalls(record);
    onStep(index, "waiting");
    const receipt = await waitForReceipt(network.rpc, hash, stillOpen);
    if (!receipt) return stop("A call hasn't landed yet; the rest weren't sent. Check the explorer.");
    record.receipts.push(receipt);
    await writeCalls(record);
    if (receipt.status !== "0x1") return stop("A call failed on the network; the rest weren't sent.");
    onStep(index, "done");
  }
  record.done = true;
  await writeCalls(record);
  await activity.add({ kind: "sign", text: `Sent ${request.calls.length} calls in one approval`, site: record.origin, networkId: network.networkId });
}
