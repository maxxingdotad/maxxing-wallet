/**
 * A batch's progress (lib/batch.ts runs it), kept in session storage under `calls:<id>`. Its own file so the background, which
 * answers `wallet_getCallsStatus`, loads no wallet code.
 */

/** A receipt as EIP-5792 returns it. */
export type CallsReceipt = { status: "0x1" | "0x0"; transactionHash: string; blockHash: string; blockNumber: string; gasUsed: string; logs: unknown[] };
/**
 * `hashes`: every call sent so far, in order; `receipts`: those that landed; `stopped`: the run ended early (a call failed, the
 * user closed the window, or a call never landed). `windowId`: the approval window running it, to tell a run that is still going.
 */
export type CallsRecord = { id: string; origin: string; chainId: number; total: number; hashes: string[]; receipts: CallsReceipt[]; done: boolean; stopped: boolean; windowId?: number; error?: string };

const recordKey = (id: string) => `calls:${id}`;
export const readCalls = async (id: string) => ((await chrome.storage.session.get(recordKey(id)))[recordKey(id)] as CallsRecord | undefined) ?? null;
export const writeCalls = (record: CallsRecord) => chrome.storage.session.set({ [recordKey(record.id)]: record });

/**
 * EIP-5792 status: 100 still running; 200 every call landed and succeeded; 400 nothing was sent; 500 the only call sent failed
 * (just its fee was spent); 600 some calls were sent and the batch stopped. A run whose window is gone without finishing is stopped.
 */
export function callsStatus(record: CallsRecord, windowOpen: boolean) {
  const stopped = record.stopped || (!record.done && !windowOpen);
  const status = record.done ? 200 : !stopped ? 100 : record.hashes.length === 0 ? 400
    : record.hashes.length === 1 && record.receipts.length === 1 && record.receipts[0]!.status === "0x0" ? 500 : 600;
  return { version: "2.0.0", id: record.id, chainId: `0x${record.chainId.toString(16)}`, status, atomic: false, receipts: record.receipts, hashes: record.hashes };
}
