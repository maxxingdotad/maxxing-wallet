/**
 * Gas-free transactions for partner apps that sponsor their users' gas (API routes/app-gas.ts). The window asks the API to prepare
 * the app's call as a one-call Calibur batch; if the app's balance and caps cover it, the user signs that batch (and, the first time
 * on a network, the EIP-7702 delegation to Calibur) and Relay sends it, paid from the app's prepaid balance.
 *
 * The API is not trusted with what gets signed: the batch must be exactly the call the app asked for, from this wallet, on this
 * network, with no coin sent and a deadline minutes away. Anything else is refused here before any signature.
 */
import { getAddress, isAddress } from "viem";
import { API_URL } from "../registry";

export type SponsoredCall = { chainId: number; to: `0x${string}`; data: `0x${string}`; value: bigint };
export type Prepared =
  | { sponsored: false; reason: string }
  | { sponsored: true; spendId: string; typedData: Record<string, unknown>; maxCostUsd: number; authorization: { address: `0x${string}`; chainId: number; nonce: number } | null };

/** The app's call, checked: a contract call (to and data), on a positive chain id, sending no coin (sponsored batches carry none). */
export function sponsorableCall(input: unknown): SponsoredCall | null {
  const tx = (input ?? {}) as Record<string, unknown>;
  const value = typeof tx.value === "bigint" ? tx.value : tx.value === undefined || tx.value === null ? 0n : null;
  if (typeof tx.chainId !== "number" || !Number.isSafeInteger(tx.chainId) || tx.chainId <= 0) return null;
  if (typeof tx.to !== "string" || !isAddress(tx.to, { strict: false }) || typeof tx.data !== "string" || !/^0x(?:[0-9a-fA-F]{2}){4,}$/.test(tx.data)) return null;
  if (value !== 0n) return null;
  return { chainId: tx.chainId, to: getAddress(tx.to), data: tx.data.toLowerCase() as `0x${string}`, value: 0n };
}

/** Numbers in the API's JSON (uint fields as strings) back to bigint, by the typed data's own types. */
export function reviveTypedData(typed: Record<string, unknown>) {
  const types = typed.types as Record<string, { name: string; type: string }[]>;
  const walk = (value: unknown, type: string): unknown => {
    if (type.endsWith("[]")) return Array.isArray(value) ? value.map(item => walk(item, type.slice(0, -2))) : value;
    if (/^u?int\d*$/.test(type)) return typeof value === "string" || typeof value === "number" ? BigInt(value) : value;
    const fields = types[type];
    if (!fields || !value || typeof value !== "object") return value;
    return Object.fromEntries(fields.map(field => [field.name, walk((value as Record<string, unknown>)[field.name], field.type)]));
  };
  const domain = { ...(typed.domain as Record<string, unknown>) };
  if (typeof domain.chainId === "string") domain.chainId = Number(domain.chainId);
  return { ...typed, domain, message: walk(typed.message, String(typed.primaryType)) } as { domain: Record<string, unknown>; types: typeof types; primaryType: string; message: Record<string, unknown> };
}

/** Whether the prepared batch is exactly `call` from `owner`: one call, same target and data, no coin, a near deadline. */
export function batchMatches(typed: ReturnType<typeof reviveTypedData>, owner: string, call: SponsoredCall, now = Date.now()) {
  if (typed.primaryType !== "SignedBatchedCall") return false;
  if (Number(typed.domain.chainId) !== call.chainId || String(typed.domain.verifyingContract ?? "").toLowerCase() !== owner.toLowerCase()) return false;
  const batch = typed.message.batchedCall as { calls?: { to?: string; data?: string; value?: bigint }[]; revertOnFailure?: boolean } | undefined;
  const calls = batch?.calls;
  if (!Array.isArray(calls) || calls.length !== 1) return false;
  const [only] = calls;
  if (String(only?.to ?? "").toLowerCase() !== call.to.toLowerCase() || String(only?.data ?? "").toLowerCase() !== call.data || only?.value !== 0n) return false;
  const deadline = typed.message.deadline;
  return typeof deadline === "bigint" && deadline > BigInt(Math.floor(now / 1000)) && deadline <= BigInt(Math.floor(now / 1000) + 300);
}

async function post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${API_URL}${path}`, { method: "POST", credentials: "omit", referrerPolicy: "no-referrer", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) as T };
}

/** Asks the API whether the app sponsors this call now. Any failure means "not sponsored": the user then pays as usual. */
export async function prepareSponsored(appId: string, wallet: string, call: SponsoredCall): Promise<Prepared> {
  try {
    const answer = await post<Prepared>(`/v1/wallet-apps/${encodeURIComponent(appId)}/gas/prepare`, { wallet, chainId: call.chainId, to: call.to, data: call.data, value: "0" });
    if (answer.status !== 200 || typeof answer.body !== "object" || !answer.body) return { sponsored: false, reason: "GAS_UNAVAILABLE" };
    return answer.body;
  } catch { return { sponsored: false, reason: "GAS_UNAVAILABLE" }; }
}

export type Submitted = { ok: true; txHash: string } | { ok: false; fallback: boolean; code: string };
/** Hands the signed batch to the API (Relay sends it) and waits up to about half a minute for the transaction hash. */
export async function submitSponsored(appId: string, spendId: string, signature: string, authorization: unknown, wait = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<Submitted> {
  const answer = await post<{ txHash?: string | null; error?: string; fallback?: boolean }>(`/v1/wallet-apps/${encodeURIComponent(appId)}/gas/submit`, { spendId, signature, authorization });
  if (answer.status === 200 && typeof answer.body.txHash === "string") return { ok: true, txHash: answer.body.txHash };
  if (answer.status !== 200) return { ok: false, fallback: answer.body.fallback === true, code: String(answer.body.error ?? "GAS_SUBMISSION_FAILED") };
  for (let i = 0; i < 15; i++) {
    await wait(2_000);
    const response = await fetch(`${API_URL}/v1/wallet-apps/${encodeURIComponent(appId)}/gas/spends/${encodeURIComponent(spendId)}`, { credentials: "omit", referrerPolicy: "no-referrer" }).catch(() => null);
    const state = await response?.json().catch(() => null) as { txHash?: string | null } | null;
    if (typeof state?.txHash === "string") return { ok: true, txHash: state.txHash };
  }
  return { ok: false, fallback: false, code: "GAS_SUBMISSION_PENDING" };
}
