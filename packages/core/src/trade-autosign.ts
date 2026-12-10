/**
 * Which of the home site's requests are MAXXING trades, signed with no wallet screen (the way embedded wallets sign their own site's
 * actions). Only these count, and only when MAXXING's trade contracts say so:
 * - a MAXXING Router order (BuyOrder, LaunchOrder, PveLaunchOrder) on that chain's router, signed for this wallet;
 * - a gas-free batch (Calibur's SignedBatchedCall, for this account) whose every call is one of: an allowance of a token to one of
 *   Relay's contracts on that chain (never unlimited), a Relay deposit or call (`depositErc20`, `transferAndMulticall`), or a token
 *   transfer to MAXXING's fee wallet. It must carry a Relay call, and sends no coin;
 * - with such a batch, the account's one-time gas-free upgrade to the reviewed contract (EIP-7702, ALLOWED_DELEGATE) on that chain.
 *
 * Anything else (a send or withdrawal, a transfer to anyone but the fee wallet, a contract the policy doesn't list, an unlimited
 * allowance, a message) is not a trade and shows the wallet screen. The policy comes from MAXXING's API, read by the wallet itself
 * (never handed over by the page), so a page cannot widen it.
 *
 * Dollar coins a trade sends or allows (trade-spend.ts) count against a daily cap; over it, the trade shows the screen.
 */
import { decodeFunctionData, getAddress, isAddress, isHex, maxUint160, parseAbi, type Hex } from "viem";
import { ALLOWED_DELEGATE } from "./signing";
import { requestDollarSpend, type DollarSpend } from "./trade-spend";

/** MAXXING's trade contracts and the admin's switch and cap, as the wallet window reads them from MAXXING (trade-policy.ts there). */
export type TradePolicy = {
  /** Admin's master switch: off, every trade shows the screen. */
  enabled: boolean;
  /** Dollar coins trades may send in any 24 hours with no screen. */
  dailyCapUsd: number;
  /** MAXXING's fee wallets: the only recipients a trade's token transfers may have. */
  feeWallets: string[];
  /** Per EVM chain id: the MAXXING Router(s), and Relay's depository and approval proxies. */
  networks: Record<number, { routers: string[]; relay: string[] }>;
};

const ORDER_SIGNER: Record<string, "trader" | "creator"> = { BuyOrder: "trader", LaunchOrder: "creator", PveLaunchOrder: "creator" };
const TOKEN_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"]);
const RELAY_ABI = parseAbi([
  "function depositErc20(address depositor, address token, uint256 amount, bytes32 id)",
  "function depositErc20(address depositor, address token, bytes32 id)",
  "function transferAndMulticall(address[] tokens, uint256[] amounts, (address target, bool allowFailure, uint256 value, bytes callData)[] calls, address refundTo, address nftRecipient, bytes metadata) payable",
]);
const MAX_CAP_USD = 1_000_000;

const address = (value: unknown): string | null => typeof value === "string" && isAddress(value) && BigInt(value) !== 0n ? getAddress(value) : null;
const addresses = (value: unknown, max: number): string[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const list = value.map(address);
  return list.every((item): item is string => item !== null) ? [...new Set(list)] : null;
};

/** The policy as the API sent it, or null when it isn't exactly that shape (every trade then shows the screen). */
export function parseTradePolicy(raw: unknown): TradePolicy | null {
  const value = raw as { enabled?: unknown; dailyCapUsd?: unknown; feeWallets?: unknown; networks?: unknown } | null;
  if (!value || typeof value !== "object" || typeof value.enabled !== "boolean") return null;
  const cap = Number(value.dailyCapUsd);
  if (!Number.isFinite(cap) || cap < 0 || cap > MAX_CAP_USD) return null;
  const feeWallets = addresses(value.feeWallets ?? [], 8);
  if (!feeWallets || !value.networks || typeof value.networks !== "object") return null;
  const networks: TradePolicy["networks"] = {};
  for (const [key, entry] of Object.entries(value.networks as Record<string, unknown>)) {
    const chainId = Number(/^eip155:([1-9]\d{0,15})$/.exec(key)?.[1]);
    const item = entry as { routers?: unknown; relay?: unknown } | null;
    const routers = addresses(item?.routers ?? [], 8), relay = addresses(item?.relay ?? [], 16);
    if (!Number.isSafeInteger(chainId) || !routers || !relay) return null;
    networks[chainId] = { routers, relay };
  }
  return { enabled: value.enabled, dailyCapUsd: cap, feeWallets, networks };
}

const chainOf = (domain: { chainId?: unknown } | undefined) => {
  const raw = domain?.chainId;
  const chainId = typeof raw === "bigint" ? Number(raw) : Number(raw);
  return Number.isSafeInteger(chainId) && chainId > 0 ? chainId : null;
};

/** Whether `contract` is MAXXING's router on `chainId` in this policy. */
export function isMaxxingRouter(policy: TradePolicy, chainId: number, contract: unknown) {
  const router = address(contract);
  return Boolean(router && policy.networks[chainId]?.routers.includes(router));
}

type Typed = { domain?: { chainId?: unknown; verifyingContract?: unknown }; primaryType?: unknown; message?: Record<string, unknown> } | null;

/** A MAXXING Router order this wallet signs for itself, on that chain's router. */
function recognizeOrder(typed: Typed, wallet: string, policy: TradePolicy): boolean {
  const field = ORDER_SIGNER[String(typed?.primaryType)];
  const chainId = chainOf(typed?.domain);
  if (!field || !chainId || !isMaxxingRouter(policy, chainId, typed?.domain?.verifyingContract)) return false;
  return address(typed?.message?.[field]) === getAddress(wallet);
}

/** A gas-free trade batch for this account, every call one a trade makes (see the top of this file). */
function recognizeBatch(typed: Typed, wallet: string, policy: TradePolicy): boolean {
  const chainId = chainOf(typed?.domain);
  const network = chainId ? policy.networks[chainId] : undefined;
  if (typed?.primaryType !== "SignedBatchedCall" || !network || !network.relay.length) return false;
  // Calibur signs as the account itself: the domain's contract is this wallet.
  if (address(typed.domain?.verifyingContract) !== getAddress(wallet)) return false;
  const calls = (typed.message?.batchedCall as { calls?: unknown } | undefined)?.calls;
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > 16) return false;
  const relay = new Set(network.relay), fees = new Set(policy.feeWallets);
  let relayCall = false;
  for (const call of calls as { to?: unknown; value?: unknown; data?: unknown }[]) {
    const to = address(call?.to), data = String(call?.data ?? "");
    let value: bigint;
    try { value = BigInt((call?.value ?? 0) as string); } catch { return false; }
    if (!to || value !== 0n || !isHex(data) || data.length < 10) return false;
    if (relay.has(to)) {
      try { decodeFunctionData({ abi: RELAY_ABI, data: data as Hex }); } catch { return false; }
      relayCall = true;
      continue;
    }
    let decoded;
    try { decoded = decodeFunctionData({ abi: TOKEN_ABI, data: data as Hex }); } catch { return false; }
    const [party, amount] = decoded.args as readonly [string, bigint];
    if (decoded.functionName === "approve") {
      if (!relay.has(getAddress(party)) || amount >= maxUint160) return false;
    } else if (!fees.has(getAddress(party))) return false;
  }
  return relayCall;
}

/** The account's one-time upgrade with a trade batch: only to the reviewed contract, only on the batch's chain. */
function recognizeUpgrade(authorization: unknown, chainId: number | null) {
  if (authorization === null || authorization === undefined) return true;
  const auth = authorization as { address?: unknown; chainId?: unknown };
  return address(auth.address) === getAddress(ALLOWED_DELEGATE) && Number(auth.chainId) === chainId;
}

export type RecognizedTrade = { spend: DollarSpend };

/**
 * A request from the home site that is a MAXXING trade, with the dollar coins it sends or allows; null for anything else.
 * `evm.signTypedData` (a router order or a batch) and `evm.signGaslessTrade` (a batch, with the upgrade the first time) only.
 */
export function recognizeTrade(method: string, params: unknown, wallet: { evm: string; solana: string }, policy: TradePolicy | null): RecognizedTrade | null {
  if (!policy?.enabled || !address(wallet.evm)) return null;
  if (method === "evm.signTypedData") {
    const typed = params as Typed;
    if (recognizeOrder(typed, wallet.evm, policy)) return { spend: { cents: 0n, unbounded: false } };
    if (recognizeBatch(typed, wallet.evm, policy)) return { spend: requestDollarSpend("evm.signTypedData", typed, wallet) };
    return null;
  }
  if (method === "evm.signGaslessTrade") {
    const input = params as { batch?: unknown; authorization?: unknown } | null;
    const typed = (input?.batch ?? null) as Typed;
    if (!recognizeBatch(typed, wallet.evm, policy) || !recognizeUpgrade(input?.authorization, chainOf(typed?.domain))) return null;
    return { spend: requestDollarSpend("evm.signTypedData", typed, wallet) };
  }
  return null;
}
