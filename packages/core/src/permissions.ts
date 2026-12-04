/**
 * Partner permissions ("session keys" that never leave the device): a connected app may ask once to have some of its EVM
 * transactions signed without a prompt, within limits the user sees and accepts. The key stays in the wallet; the wallet itself
 * checks every request against the grant and asks as usual for anything outside it.
 *
 * What a grant can cover, and only this:
 * - EVM transactions on the networks it names, to the contracts it names (an empty list covers none), each costing at most a
 *   per-transaction amount of the network's coin, network fee included, and all of them together at most a total.
 * - Optionally, plain ERC-20 `transfer`s of the tokens it names, each up to a per-transaction amount and a total.
 * - Until it ends: at most 7 days after it was given, and at once if the user turns it off or disconnects the app.
 *
 * Never covered, always asked: token approvals and allowances (approve, increaseAllowance, Permit2, setApprovalForAll), typed data
 * (permits), messages, Solana, new contracts, and any transaction without a gas limit and fee cap (its cost couldn't be bounded).
 * A wallet only sees what a transaction sends from it directly; tokens a contract pulls later need an allowance the user approved
 * on its own screen, which is why approvals are never covered.
 *
 * Spend is counted when the wallet signs, before the app sends it: a signature the app never sends still uses up the limit.
 */
import { decodeFunctionData, isAddress, parseAbi, type Hex } from "viem";
import { checkedTransaction } from "./review";

export type PermissionChain = { chainId: number; perTx: bigint; total: bigint };
export type PermissionToken = { chainId: number; address: `0x${string}`; perTx: bigint; total: bigint };
/** What an app asks for. Amounts are base units (wei for the coin, the token's own units for tokens). */
export type PermissionRequest = { chains: PermissionChain[]; contracts: `0x${string}`[]; tokens: PermissionToken[]; durationSec: number };
export type AppPermission = {
  appId: string; origin: string; grantedAt: number; expiresAt: number;
  chains: PermissionChain[]; contracts: `0x${string}`[]; tokens: PermissionToken[];
  /** Spent so far: "chainId" for the coin, "chainId:token" for a token. */
  spent: Record<string, bigint>;
};

export const MAX_PERMISSION_SEC = 7 * 86_400;
const MAX_CHAINS = 20, MAX_CONTRACTS = 25, MAX_TOKENS = 25;
const KEY = "maxxing.walletAppPermissions.v1";
const TOKEN_ABI = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

const amount = (value: unknown): bigint => {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (typeof value === "string" && /^\d{1,78}$/.test(value)) return BigInt(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new Error("PERMISSION_INVALID");
};
const chainId = (value: unknown) => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("PERMISSION_INVALID");
  return value;
};
const address = (value: unknown) => {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) throw new Error("PERMISSION_INVALID");
  return value.toLowerCase() as `0x${string}`;
};

/** Checks an app's request field by field (amounts as bigint, decimal strings or safe integers). Throws PERMISSION_INVALID. */
export function checkedPermissionRequest(input: unknown): PermissionRequest {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("PERMISSION_INVALID");
  const raw = input as Record<string, unknown>;
  const list = (value: unknown, max: number) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > max) throw new Error("PERMISSION_INVALID");
    return value as Record<string, unknown>[];
  };
  const chains = list(raw.chains, MAX_CHAINS).map(c => ({ chainId: chainId(c?.chainId), perTx: amount(c?.perTx), total: amount(c?.total) }));
  if (!chains.length || new Set(chains.map(c => c.chainId)).size !== chains.length) throw new Error("PERMISSION_INVALID");
  if (chains.some(c => c.perTx > c.total)) throw new Error("PERMISSION_INVALID");
  const contracts = [...new Set(list(raw.contracts, MAX_CONTRACTS).map(address))];
  const tokens = list(raw.tokens, MAX_TOKENS).map(t => ({ chainId: chainId(t?.chainId), address: address(t?.address), perTx: amount(t?.perTx), total: amount(t?.total) }));
  if (tokens.some(t => t.perTx > t.total || !chains.some(c => c.chainId === t.chainId))) throw new Error("PERMISSION_INVALID");
  if (new Set(tokens.map(t => `${t.chainId}:${t.address}`)).size !== tokens.length) throw new Error("PERMISSION_INVALID");
  if (!contracts.length && !tokens.length) throw new Error("PERMISSION_INVALID");
  const durationSec = raw.durationSec;
  if (typeof durationSec !== "number" || !Number.isSafeInteger(durationSec) || durationSec < 60 || durationSec > MAX_PERMISSION_SEC) throw new Error("PERMISSION_INVALID");
  return { chains, contracts, tokens, durationSec };
}

// ── Storage (the wallet's own, per wallet and app) ────────────────────────────────────────────────────────────────────
type Stored = Omit<AppPermission, "chains" | "tokens" | "spent"> & {
  chains: { chainId: number; perTx: string; total: string }[];
  tokens: { chainId: number; address: `0x${string}`; perTx: string; total: string }[];
  spent: Record<string, string>;
};
type Saved = { version: 1; wallets: Record<string, Record<string, Stored>> };
const store = () => localStorage;

function read(): Saved {
  try {
    const saved = JSON.parse(store().getItem(KEY) ?? "null") as Saved | null;
    if (saved?.version === 1 && saved.wallets && typeof saved.wallets === "object") return saved;
  } catch { /* damaged: nothing is granted */ }
  return { version: 1, wallets: {} };
}
const write = (saved: Saved) => store().setItem(KEY, JSON.stringify(saved));

function revive(entry: Stored, now: number): AppPermission | null {
  try {
    const grantedAt = entry.grantedAt, expiresAt = entry.expiresAt;
    // A record that runs past the longest grant, or starts in the future, wasn't written by the grant screen: nothing is granted.
    if (!Number.isFinite(grantedAt) || !Number.isFinite(expiresAt) || grantedAt > now || expiresAt <= now || expiresAt - grantedAt > MAX_PERMISSION_SEC * 1000) return null;
    return {
      appId: String(entry.appId), origin: String(entry.origin), grantedAt, expiresAt,
      chains: entry.chains.map(c => ({ chainId: chainId(c.chainId), perTx: amount(c.perTx), total: amount(c.total) })),
      contracts: entry.contracts.map(address),
      tokens: entry.tokens.map(t => ({ chainId: chainId(t.chainId), address: address(t.address), perTx: amount(t.perTx), total: amount(t.total) })),
      spent: Object.fromEntries(Object.entries(entry.spent ?? {}).map(([key, value]) => [key, amount(value)])),
    };
  } catch { return null; }
}
const freeze = (p: AppPermission): Stored => ({
  ...p,
  chains: p.chains.map(c => ({ chainId: c.chainId, perTx: c.perTx.toString(), total: c.total.toString() })),
  tokens: p.tokens.map(t => ({ ...t, perTx: t.perTx.toString(), total: t.total.toString() })),
  spent: Object.fromEntries(Object.entries(p.spent).map(([key, value]) => [key, value.toString()])),
});

/** The app's live grant for this wallet, only for the website it was given on. Ended or damaged grants are null. */
export function permissionFor(walletId: string, appId: string, origin: string, now = Date.now()): AppPermission | null {
  const entry = read().wallets[walletId]?.[appId];
  const live = entry ? revive(entry, now) : null;
  return live && live.appId === appId && live.origin === origin ? live : null;
}

/** Every live grant of a wallet, for the connected-apps page. */
export function listPermissions(walletId: string, now = Date.now()): AppPermission[] {
  return Object.values(read().wallets[walletId] ?? {}).map(entry => revive(entry, now)).filter((p): p is AppPermission => p !== null);
}

/** Saves the grant the user accepted on the grant screen. A new grant replaces the app's old one, with nothing spent. */
export function grantPermission(walletId: string, app: { id: string }, origin: string, request: PermissionRequest, now = Date.now()): AppPermission {
  const checked = checkedPermissionRequest(request);
  const permission: AppPermission = {
    appId: app.id, origin, grantedAt: now, expiresAt: now + checked.durationSec * 1000,
    chains: checked.chains, contracts: checked.contracts, tokens: checked.tokens, spent: {},
  };
  const saved = read();
  (saved.wallets[walletId] ??= {})[app.id] = freeze(permission);
  write(saved);
  return permission;
}

export function revokePermission(walletId: string, appId: string): boolean {
  const saved = read(), apps = saved.wallets[walletId];
  if (!apps?.[appId]) return false;
  delete apps[appId];
  if (!Object.keys(apps).length) delete saved.wallets[walletId];
  write(saved);
  return true;
}

/** A removed wallet, or a disconnected app, takes its grants with it. */
export function forgetPermissions(walletId: string) {
  const saved = read();
  if (!saved.wallets[walletId]) return;
  delete saved.wallets[walletId];
  write(saved);
}

// ── The check ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PermissionCheck =
  | { ok: true; spend: { key: string; amount: bigint }[]; cost: bigint; chainId: number; token: { address: string; amount: bigint } | null }
  | { ok: false; reason: string };

/**
 * Whether a transaction may be signed without a prompt under this grant. Pure: it reads nothing and saves nothing. On `ok` the
 * caller records the spend with `recordSpend` before signing.
 */
export function checkTransaction(permission: AppPermission | null, input: unknown, now = Date.now()): PermissionCheck {
  if (!permission) return { ok: false, reason: "NO_PERMISSION" };
  if (permission.expiresAt <= now) return { ok: false, reason: "PERMISSION_ENDED" };
  let tx: ReturnType<typeof checkedTransaction>;
  try { tx = checkedTransaction(input); } catch { return { ok: false, reason: "INVALID_TRANSACTION" }; }
  const chain = permission.chains.find(c => c.chainId === tx.chainId);
  if (!chain) return { ok: false, reason: "NETWORK_NOT_COVERED" };
  if (typeof tx.to !== "string") return { ok: false, reason: "NEW_CONTRACT" };
  const gas = typeof tx.gas === "bigint" ? tx.gas : null;
  const fee = typeof (tx as { maxFeePerGas?: bigint }).maxFeePerGas === "bigint" ? (tx as { maxFeePerGas: bigint }).maxFeePerGas
    : typeof (tx as { gasPrice?: bigint }).gasPrice === "bigint" ? (tx as { gasPrice: bigint }).gasPrice : null;
  if (gas === null || fee === null) return { ok: false, reason: "GAS_UNBOUNDED" };
  const cost = (typeof tx.value === "bigint" ? tx.value : 0n) + gas * fee;
  if (cost > chain.perTx) return { ok: false, reason: "OVER_PER_TRANSACTION" };
  const coinKey = String(chain.chainId);
  const spend = [{ key: coinKey, amount: cost }];
  if ((permission.spent[coinKey] ?? 0n) + cost > chain.total) return { ok: false, reason: "OVER_TOTAL" };

  const to = tx.to.toLowerCase();
  const data = typeof tx.data === "string" && tx.data !== "0x" ? tx.data as Hex : null;
  const token = permission.tokens.find(t => t.chainId === tx.chainId && t.address === to);
  if (token && data) {
    let sent: bigint;
    try {
      const call = decodeFunctionData({ abi: TOKEN_ABI, data });
      sent = call.args[1];
    } catch { return { ok: false, reason: "TOKEN_CALL_NOT_COVERED" }; }
    if (sent > token.perTx) return { ok: false, reason: "OVER_PER_TRANSACTION" };
    const tokenKey = `${token.chainId}:${token.address}`;
    if ((permission.spent[tokenKey] ?? 0n) + sent > token.total) return { ok: false, reason: "OVER_TOTAL" };
    return { ok: true, spend: [...spend, { key: tokenKey, amount: sent }], cost, chainId: tx.chainId, token: { address: token.address, amount: sent } };
  }
  if (!permission.contracts.includes(to as `0x${string}`)) return { ok: false, reason: "CONTRACT_NOT_COVERED" };
  // Approvals and allowances to anyone are never covered, even on a listed contract (a listed token, say).
  if (data && isAllowanceCall(data)) return { ok: false, reason: "APPROVAL_NOT_COVERED" };
  // A token listed as a contract instead of under `tokens` would send any amount: plain token transfers need a token cap.
  if (data && TRANSFER_SELECTORS.has(data.slice(0, 10).toLowerCase())) return { ok: false, reason: "TOKEN_CALL_NOT_COVERED" };
  return { ok: true, spend, cost, chainId: tx.chainId, token: null };
}

const ALLOWANCE_SELECTORS = new Set([
  "0x095ea7b3", // approve(address,uint256)
  "0x39509351", // increaseAllowance(address,uint256)
  "0xa22cb465", // setApprovalForAll(address,bool)
  "0x87517c45", // Permit2 approve(address,address,uint160,uint48)
  "0xd505accf", // permit(address,address,uint256,uint256,uint8,bytes32,bytes32)
  "0x2b67b570", // Permit2 permit(address,((address,uint160,uint48,uint48),address,uint256),bytes)
  "0x2a2d80d1", // Permit2 permit(address,((address,uint160,uint48,uint48)[],address,uint256),bytes)
]);
const TRANSFER_SELECTORS = new Set([
  "0xa9059cbb", // transfer(address,uint256)
  "0x23b872dd", // transferFrom(address,address,uint256), also ERC-721
  "0x42842e0e", // safeTransferFrom(address,address,uint256)
  "0xb88d4fde", // safeTransferFrom(address,address,uint256,bytes)
  "0xf242432a", // ERC-1155 safeTransferFrom(address,address,uint256,uint256,bytes)
  "0x2eb2c2d6", // ERC-1155 safeBatchTransferFrom
]);
const isAllowanceCall =(data: Hex) => ALLOWANCE_SELECTORS.has(data.slice(0, 10).toLowerCase());

/**
 * Adds a signed transaction's spend to the grant, re-checking the totals against what is saved now (another window may have spent
 * meanwhile). Returns false, saving nothing, when the totals no longer allow it; the caller then asks the user instead.
 */
export function recordSpend(walletId: string, appId: string, origin: string, spend: { key: string; amount: bigint }[], now = Date.now()): boolean {
  const saved = read(), entry = saved.wallets[walletId]?.[appId];
  const live = entry ? revive(entry, now) : null;
  if (!live || live.origin !== origin) return false;
  for (const item of spend) {
    const [chainText, token] = item.key.split(":");
    const limit = token
      ? live.tokens.find(t => String(t.chainId) === chainText && t.address === token)?.total
      : live.chains.find(c => String(c.chainId) === chainText)?.total;
    if (limit === undefined || (live.spent[item.key] ?? 0n) + item.amount > limit) return false;
  }
  for (const item of spend) live.spent[item.key] = (live.spent[item.key] ?? 0n) + item.amount;
  saved.wallets[walletId]![appId] = freeze(live);
  write(saved);
  return true;
}
