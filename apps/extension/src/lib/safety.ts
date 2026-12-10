/**
 * Trader safety from MAXXING's API, as the extension shows it: the before-sign check (POST /v1/risk/presign, which reads what a
 * transaction grants and the risk of the token it trades) and the approval scanner (GET /v1/wallet/:chainId/:address/approvals).
 * Both only add warnings: when the API is off, slow or unreachable, the screens look as they did without it, and nothing here can
 * approve, sign or skip a check. A revoke the scanner offers is accepted only if it is exactly a revoke of that approval, and it is
 * then drafted, reviewed and signed by the wallet like any other transaction.
 *
 * What is sent: the transaction's network, contract and calldata (never the account, a key or the PIN) for the before-sign check;
 * the public address and network for the scanner, as balances do.
 */
import bs58 from "bs58";
import { decodeFunctionData, isAddress, parseAbi, type Hex } from "viem";
import { PERMIT2 } from "@maxxing/wallet-core/chains";
import { TOKEN_PROGRAMS } from "@maxxing/wallet-core/solana-tx";
import { API_URL } from "./balances";

/** The app the API answers as (its per-surface switches): the wallet. A name, not a secret. */
const SURFACE = { "x-maxxing-surface": "wallet" };
/** The most the confirm screen waits for the before-sign check; after that it shows what it has. */
export const PRESIGN_WAIT_MS = 2500;
const SCAN_WAIT_MS = 12_000;
/** Calldata above this isn't sent (a grant is a few hundred characters; a huge payload is no approval). */
const MAX_DATA_CHARS = 20_000;

// ── Before-sign warnings ─────────────────────────────────────────────────────────────────────────────────────────────────
export type Severity = "DANGER" | "WARN" | "INFO";
export type SafetyWarning = { code: string; severity: Severity; message: string };
/** What the confirm screen shows: the warnings worst first, and whether Confirm waits for an "I understand" tick. */
export type SafetyView = { level: Severity; warnings: SafetyWarning[]; needsAck: boolean };
const SEVERITIES: readonly Severity[] = ["DANGER", "WARN", "INFO"];
const clean = (text: unknown, max: number) => typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * Pure: warnings as the screen shows them, worst first, at most six, each a short plain line; null when there is nothing to show
 * (the check is off, said nothing, or answered something malformed). The level comes from the warnings themselves.
 */
export function safetyView(...answers: unknown[]): SafetyView | null {
  const seen = new Set<string>(), warnings: SafetyWarning[] = [];
  for (const answer of answers) {
    const a = answer as { warnings?: unknown; off?: unknown } | null;
    if (!a || typeof a !== "object" || a.off === true || !Array.isArray(a.warnings)) continue;
    for (const raw of a.warnings as { code?: unknown; severity?: unknown; message?: unknown }[]) {
      const severity = SEVERITIES.find(s => s === raw?.severity), message = clean(raw?.message, 280), code = clean(raw?.code, 40) || "WARNING";
      if (!severity || !message || seen.has(`${code}|${message}`)) continue;
      seen.add(`${code}|${message}`);
      warnings.push({ code, severity, message });
    }
  }
  if (!warnings.length) return null;
  warnings.sort((x, y) => SEVERITIES.indexOf(x.severity) - SEVERITIES.indexOf(y.severity));
  const level = warnings[0]!.severity;
  return { level, warnings: warnings.slice(0, 6), needsAck: level === "DANGER" };
}

/** Pure: whether Confirm may be pressed as far as the warnings go: always, unless a danger hasn't been acknowledged. */
export const safetyAllows = (view: SafetyView | null, acknowledged: boolean) => !view?.needsAck || acknowledged;

/** Pure: the style a warning's level takes: red, amber, or muted. */
export const warningTone = (severity: Severity): "danger" | "warn" | "info" => severity === "DANGER" ? "danger" : severity === "WARN" ? "warn" : "info";

/** The raw answer of the before-sign check, or null (off, slow, failed). Never throws, never waits longer than `waitMs`. */
async function presignAnswer(input: { chainId: string; to?: string | null; data?: string | null; token?: string | null }, waitMs: number): Promise<unknown> {
  try {
    const body: Record<string, string> = { chainId: input.chainId };
    if (input.to) body.to = input.to;
    if (input.data && input.data.length <= MAX_DATA_CHARS) body.data = input.data;
    if (input.token) body.token = input.token;
    const response = await fetch(`${API_URL}/v1/risk/presign`, {
      method: "POST", headers: { "content-type": "application/json", ...SURFACE }, body: JSON.stringify(body),
      credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(waitMs),
    });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}

/**
 * The before-sign check for one or more transactions (a swap's steps, the token it buys), merged into one view. `chainId` is the
 * network id ("eip155:8453"). Only registry networks are asked: a network the user added isn't one MAXXING checks.
 */
export async function presign(checks: { chainId: string; to?: string | null; data?: string | null; token?: string | null }[], waitMs = PRESIGN_WAIT_MS): Promise<SafetyView | null> {
  const asked = checks.filter(c => /^(eip155:\d{1,12}|solana:[a-z]+)$/.test(c.chainId) && (c.to || c.token));
  if (!asked.length) return null;
  return safetyView(...await Promise.all(asked.map(c => presignAnswer(c, waitMs))));
}

// ── Approval scanner ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type ScanRisk = "HIGH" | "MEDIUM" | "LOW";
export type ScanReason = "SPENDER_IS_WALLET" | "UNLIMITED" | "UNKNOWN_SPENDER" | "STALE" | "TOKEN_FLAGGED";
export type ScanRevoke = { kind: "EVM_TX"; to: string; data: string; value: string } | { kind: "SOLANA_REVOKE"; programId: string; account: string; owner: string; data: string };
export type ScannedApproval = {
  chainId: string; token: string; symbol: string | null; decimals: number | null; spender: string; spenderLabel: string | null;
  spenderIsContract: boolean | null; allowanceRaw: string | null; unlimited: boolean; lastApprovedAt: string | null;
  risk: ScanRisk; reasons: ScanReason[]; revoke: ScanRevoke | null;
};
/**
 * One network's scan. `source` is where the approvals were read ("NONE": nothing could be read), `complete` whether the whole history
 * was, and `pending` that the scan was still running when the API answered (the items are then the last known ones, if any).
 */
export type Scan = { chainId: string; complete: boolean; source: string; pending: boolean; retryAfterMs: number | null; items: ScannedApproval[] };

/** Open approvals of `wallet` on one network: the scan, "off" (the scanner is off or not offered there), or null (it couldn't be read). */
export async function scanApprovals(chainId: string, wallet: string, fresh = false): Promise<Scan | "off" | null> {
  try {
    const response = await fetch(`${API_URL}/v1/wallet/${encodeURIComponent(chainId)}/${encodeURIComponent(wallet)}/approvals${fresh ? "?fresh=1" : ""}`, {
      headers: SURFACE, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(SCAN_WAIT_MS),
    });
    // 404: the scanner is off there; 400: a network the API doesn't serve (a test network). Neither is shown as a failure.
    if (response.status === 404 || response.status === 400) return "off";
    if (!response.ok) return null;
    const body = await response.json() as { complete?: unknown; items?: unknown; source?: unknown; pending?: unknown; retryAfterMs?: unknown };
    return {
      chainId, complete: body.complete !== false, source: typeof body.source === "string" ? body.source : "UNKNOWN", pending: body.pending === true,
      retryAfterMs: typeof body.retryAfterMs === "number" && Number.isFinite(body.retryAfterMs) ? body.retryAfterMs : null,
      items: Array.isArray(body.items) ? (body.items as ScannedApproval[]).filter(i => i && typeof i.token === "string" && typeof i.spender === "string") : [],
    };
  } catch { return null; }
}

/** The wait before asking again after a pending answer: the API's `retryAfterMs`, kept between 1 and 6 seconds (3 when not given). */
export const retryWait = (scan: Pick<Scan, "retryAfterMs">) => Math.min(6_000, Math.max(1_000, scan.retryAfterMs ?? 3_000));

/**
 * A network's scan, asked once more when the first answer was `pending` (the scan keeps running on the API and fills its cache, so
 * the second answer is usually the finished one). Never asks a third time: whatever the second answer says is what is shown.
 */
export async function settledScan(chainId: string, wallet: string, fresh = false, ask: typeof scanApprovals = scanApprovals, wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))): Promise<Scan | "off" | null> {
  const first = await ask(chainId, wallet, fresh);
  if (!first || first === "off" || !first.pending) return first;
  await wait(retryWait(first));
  const second = await ask(chainId, wallet, false);
  // A failed second ask keeps what the first one gave (the last known list, still pending).
  return second ?? first;
}

/**
 * Pure: what a network's scan tells the user. "checked": its whole history was read; "recent": only recent activity (or the last known
 * list while a scan still runs), so older approvals may be missing; "unchecked": nothing could be read, so no approvals can be listed.
 */
export type Coverage = "checked" | "recent" | "unchecked";
export function coverageOf(scan: Scan | null): Coverage {
  if (!scan || scan.source === "NONE") return "unchecked";
  return scan.complete && !scan.pending ? "checked" : "recent";
}

const RISKS: readonly ScanRisk[] = ["HIGH", "MEDIUM", "LOW"];
/** Pure: approvals grouped by risk, worst first; an unknown risk counts as medium. Empty groups are left out. */
export function groupByRisk<T extends { risk: unknown }>(items: readonly T[]): { risk: ScanRisk; items: T[] }[] {
  const of = (item: T): ScanRisk => RISKS.find(r => r === item.risk) ?? "MEDIUM";
  return RISKS.map(risk => ({ risk, items: items.filter(i => of(i) === risk) })).filter(g => g.items.length > 0);
}

/** Pure: a risk group's heading. */
export const riskTitle = (risk: ScanRisk) => risk === "HIGH" ? "Revoke these" : risk === "MEDIUM" ? "Worth a look" : "Low risk";

/** Pure: why an approval was flagged, in words; null for a reason this version doesn't know (it is left out, never guessed). */
export function reasonText(reason: unknown): string | null {
  switch (reason) {
    case "SPENDER_IS_WALLET": return "The spender is a plain wallet, not an app's contract. Drainers work this way.";
    case "UNLIMITED": return "No limit: it can take all of this token, now and later.";
    case "UNKNOWN_SPENDER": return "The spender isn't a known app.";
    case "STALE": return "Not used for a long time. If you don't use this app any more, take it back.";
    case "TOKEN_FLAGGED": return "MAXXING's check flagged this token.";
    default: return null;
  }
}
/** Pure: every known reason of an approval, in words. */
export const reasonsText = (reasons: unknown): string[] => (Array.isArray(reasons) ? reasons : []).map(reasonText).filter((t): t is string => !!t);

const REVOKE_ABI = parseAbi(["function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)"]);
const PERMIT2_REVOKE_ABI = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const sameAddress = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
/** The SPL Token and Token-2022 programs (the wallet core's list): the only ones a Solana revoke may name. */
export { TOKEN_PROGRAMS };
const solanaKey = (value: unknown) => { try { return typeof value === "string" && bs58.decode(value).length === 32; } catch { return false; } };

export type CheckedRevoke = { kind: "evm"; to: string; data: Hex } | { kind: "solana"; programId: string; account: string; owner: string };
/**
 * Pure: the scanner's revoke, accepted only when it is exactly a revoke of this approval: on EVM approve(spender, 0) or
 * setApprovalForAll(spender, false) on the token itself, or Permit2's approve(token, spender, 0, 0), with no coin sent; on Solana
 * the token program's Revoke (instruction 5) on a token account, signed by `owner`. Anything else is null: the wallet never signs
 * calldata it can't read as a revoke.
 */
export function checkedRevoke(item: Pick<ScannedApproval, "token" | "spender" | "revoke">, owner: string): CheckedRevoke | null {
  const r = item.revoke;
  if (!r || typeof r !== "object") return null;
  if (r.kind === "EVM_TX") {
    if (!isAddress(r.to ?? "") || !/^0x[0-9a-fA-F]*$/.test(r.data ?? "") || !(r.value === "0" || r.value === undefined || Number(r.value) === 0)) return null;
    const data = r.data as Hex;
    if (sameAddress(r.to, PERMIT2)) {
      try {
        const call = decodeFunctionData({ abi: PERMIT2_REVOKE_ABI, data });
        return call.args[2] === 0n && sameAddress(call.args[0], item.token) && sameAddress(call.args[1], item.spender) ? { kind: "evm", to: r.to, data } : null;
      } catch { return null; }
    }
    if (!sameAddress(r.to, item.token)) return null;
    try {
      const call = decodeFunctionData({ abi: REVOKE_ABI, data });
      const revokes = call.functionName === "approve" ? call.args[1] === 0n : call.args[1] === false;
      return revokes && sameAddress(call.args[0], item.spender) ? { kind: "evm", to: r.to, data } : null;
    } catch { return null; }
  }
  if (r.kind === "SOLANA_REVOKE") {
    if (r.data !== "05" || !TOKEN_PROGRAMS.includes(r.programId) || r.owner !== owner || !solanaKey(r.account) || !solanaKey(owner) || r.account === owner) return null;
    return { kind: "solana", programId: r.programId, account: r.account, owner };
  }
  return null;
}
