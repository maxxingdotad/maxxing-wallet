/**
 * What a request sends out of the wallet in dollar coins, for the daily cap on trades signed with no screen (approvals.ts). The wallet values only
 * what it can value exactly and offline: USDC, USDT and USDG at one dollar each, whether sent (transfer) or allowed to be spent
 * (approve, Permit2, a permit signature). That is what MAXXING trades spend; gas-free trades (EIP-7702 batches) are read call by call.
 *
 * `unbounded` means no amount could be put on it, an unlimited allowance of a dollar coin, and the trade then shows the screen. The network's coin
 * and other tokens are not counted (most trades run in dollar coins, and gas-free batches carry no coin), nor are messages.
 */
import { decodeFunctionData, hexToBigInt, isHex, maxUint160, parseAbi, type Hex } from "viem";
import { knownEvmToken } from "./review";
import { KNOWN_SOLANA_MINTS, PERMIT2 } from "./chains";
import { isSolanaTransactionMessage, parseSolanaTransaction } from "./solana-tx";

const DOLLAR_COINS = new Set(["USDC", "USDT", "USDG"]);
const CALLS_ABI = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function increaseAllowance(address spender, uint256 addedValue) returns (bool)",
]);
const PERMIT2_ABI = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);

export type DollarSpend = { cents: bigint; unbounded: boolean };
const NONE: DollarSpend = { cents: 0n, unbounded: false };
const add = (a: DollarSpend, b: DollarSpend): DollarSpend => ({ cents: a.cents + b.cents, unbounded: a.unbounded || b.unbounded });

/** A dollar-coin amount in base units as cents, rounded up (a fraction of a cent counts as a cent). */
export function cents(amount: bigint, decimals: number): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals);
  const unit = 10n ** BigInt(decimals - 2);
  return (amount + unit - 1n) / unit;
}
/** A dollar coin (USDC, USDT, USDG) the wallet knows at `address` on `chainId`, with its decimals; null for any other token. */
export const dollarToken = (chainId: number, address: string) => {
  const known = knownEvmToken(chainId, address);
  return known && DOLLAR_COINS.has(known.symbol) ? known : null;
};

/** One EVM call: a dollar coin's transfer or allowance, or a Permit2 allowance of one. */
export function evmCallSpend(chainId: number, to: string | null | undefined, data: string | null | undefined): DollarSpend {
  if (!to || !data || !isHex(data) || data.length < 10) return NONE;
  if (to.toLowerCase() === PERMIT2.toLowerCase()) {
    try {
      const [token, , amount] = decodeFunctionData({ abi: PERMIT2_ABI, data: data as Hex }).args;
      const coin = dollarToken(chainId, token);
      if (!coin) return NONE;
      return amount >= maxUint160 ? { cents: 0n, unbounded: true } : { cents: cents(amount, coin.decimals), unbounded: false };
    } catch { return NONE; }
  }
  const coin = dollarToken(chainId, to);
  if (!coin) return NONE;
  try {
    const call = decodeFunctionData({ abi: CALLS_ABI, data: data as Hex });
    const amount = call.args[1];
    if (call.functionName !== "transfer" && amount >= maxUint160) return { cents: 0n, unbounded: true };
    return { cents: cents(amount, coin.decimals), unbounded: false };
  } catch { return NONE; }
}

const bigintOf = (value: unknown): bigint | null => {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (typeof value === "string" && isHex(value)) return hexToBigInt(value);
  return null;
};

/** Typed data: a gas-free batch (Calibur's SignedBatchedCall, every call read), or a permit of a dollar coin. */
function typedSpend(input: unknown): DollarSpend {
  const typed = input as { domain?: { chainId?: unknown; verifyingContract?: unknown }; primaryType?: unknown; message?: Record<string, unknown> } | null;
  if (!typed || typeof typed !== "object" || !typed.message) return NONE;
  const chainId = Number(bigintOf(typed.domain?.chainId) ?? 0n);
  if (typed.primaryType === "SignedBatchedCall") {
    const calls = (typed.message.batchedCall as { calls?: { to?: string; data?: string }[] } | undefined)?.calls;
    if (!Array.isArray(calls)) return NONE;
    return calls.reduce<DollarSpend>((sum, call) => add(sum, evmCallSpend(chainId, call?.to, call?.data)), NONE);
  }
  // EIP-2612 permit: the token is the domain's contract.
  if (typed.primaryType === "Permit" && typeof typed.domain?.verifyingContract === "string") {
    const coin = dollarToken(chainId, typed.domain.verifyingContract);
    const value = bigintOf(typed.message.value);
    if (!coin || value === null) return NONE;
    return value >= maxUint160 ? { cents: 0n, unbounded: true } : { cents: cents(value, coin.decimals), unbounded: false };
  }
  // Permit2 single permits: details.token and details.amount.
  if (typed.primaryType === "PermitSingle" || typed.primaryType === "PermitTransferFrom") {
    const details = (typed.message.details ?? typed.message.permitted) as { token?: unknown; amount?: unknown } | undefined;
    const coin = typeof details?.token === "string" ? dollarToken(chainId, details.token) : null;
    const amount = bigintOf(details?.amount);
    if (!coin || amount === null) return NONE;
    return amount >= maxUint160 ? { cents: 0n, unbounded: true } : { cents: cents(amount, coin.decimals), unbounded: false };
  }
  return NONE;
}

/** Solana: SPL transfers and allowances of a known dollar-coin mint, from the signer. */
function solanaSpend(bytes: unknown, signer: string): DollarSpend {
  if (!(bytes instanceof Uint8Array) || !isSolanaTransactionMessage(bytes)) return NONE;
  let summary: ReturnType<typeof parseSolanaTransaction>;
  try { summary = parseSolanaTransaction(bytes); } catch { return NONE; }
  let spend = NONE;
  for (const action of summary.tokenActions) {
    if ((action.kind !== "transfer" && action.kind !== "approve") || !action.mint || (action.owner && action.owner !== signer)) continue;
    const coin = KNOWN_SOLANA_MINTS[action.mint];
    if (!coin || !DOLLAR_COINS.has(coin.symbol)) continue;
    spend = add(spend, action.kind === "approve" && action.amount >= 2n ** 63n ? { cents: 0n, unbounded: true } : { cents: cents(action.amount, coin.decimals), unbounded: false });
  }
  return spend;
}

/** The dollar coins a frame request sends or allows to be spent. Methods that move nothing count as zero. */
export function requestDollarSpend(method: string, params: unknown, wallet: { solana: string }): DollarSpend {
  const p = (params ?? {}) as { transaction?: { chainId?: unknown; to?: string; data?: string }; bytes?: unknown };
  switch (method) {
    case "evm.signTransaction": {
      const chainId = Number(bigintOf(p.transaction?.chainId) ?? 0n);
      return evmCallSpend(chainId, p.transaction?.to, p.transaction?.data);
    }
    case "evm.signTypedData": return typedSpend(params);
    case "solana.signBytes": return solanaSpend(p.bytes, wallet.solana);
    default: return NONE;
  }
}
