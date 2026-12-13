/**
 * Which of the home site's requests are MAXXING trades, signed with no wallet screen (the way embedded wallets sign their own site's
 * actions). Only these count, and only when MAXXING's trade contracts say so:
 * - a MAXXING Router order (BuyOrder, LaunchOrder, PveLaunchOrder) on that chain's router, signed for this wallet;
 * - a short-lived token permit (EIP-2612) from this wallet to that chain's router, for a set amount: the router pulls only from
 *   its caller, so it serves only this wallet's own buy or sell;
 * - a transaction straight to that chain's router: a buy or sell paying this wallet with a minimum out, a launch (and first buy)
 *   for the sender, or a set allowance to the router (see recognizeRouterTransaction);
 * - a gas-free batch (Calibur's SignedBatchedCall, for this account) that pays one dollar coin through Relay, bound call by call
 *   with the same rules every MAXXING wallet uses (relay-batch.ts), see recognizeBatch;
 * - with such a batch, the account's one-time gas-free upgrade to the reviewed contract (EIP-7702, ALLOWED_DELEGATE) on that chain.
 *
 * Anything else (a send or withdrawal, a transfer to anyone but the fee wallet, a contract the policy doesn't list, an allowance
 * larger than the trade pulls, a batch paying a token that isn't a dollar coin, a message) is not a trade and shows the wallet
 * screen. The policy comes from MAXXING's API, read by the wallet itself (never handed over by the page), so a page cannot widen it.
 *
 * What a trade can take out of the wallet counts against a daily cap in dollars; over it, the trade shows the screen.
 */
import { decodeFunctionData, getAddress, isAddress, isHex, maxUint160, parseAbi, type Hex } from "viem";
import { ALLOWED_DELEGATE } from "./signing";
import { assertRelayBatch, claimStep, type RelayBatchCall, type RelayBatchSummary } from "./relay-batch";
import { cents, dollarToken, requestDollarSpend, type DollarSpend } from "./trade-spend";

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
  /**
   * Per EVM chain id: the pair coins MAXXING prices (cbBTC, WETH, stock tokens…), by address, with decimals and dollars per whole
   * coin. A batch paying one of them (a sale or claim going on to Cash) counts against the daily cap at that price.
   */
  prices: Record<number, Record<string, { decimals: number; usd: number }>>;
};

const MAX_PRICED_COINS = 64;
/** The paid token in dollars: a dollar coin the wallet knows, or a pair coin the policy prices. Null for anything else. */
function pricedToken(policy: TradePolicy, chainId: number, token: string): { decimals: number; centsOf: (amount: bigint) => bigint } | null {
  const coin = dollarToken(chainId, token);
  if (coin) return { decimals: coin.decimals, centsOf: amount => cents(amount, coin.decimals) };
  const priced = policy.prices[chainId]?.[getAddress(token)];
  if (!priced) return null;
  // Micro-dollars per whole coin; a fraction of a cent counts as a cent, like dollar coins.
  const micros = BigInt(Math.ceil(priced.usd * 1e6)), unit = 10n ** BigInt(priced.decimals) * 10_000n;
  return { decimals: priced.decimals, centsOf: amount => (amount * micros + unit - 1n) / unit };
}

const ORDER_SIGNER: Record<string, "trader" | "creator"> = { BuyOrder: "trader", LaunchOrder: "creator", PveLaunchOrder: "creator" };
const TOKEN_ABI = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"]);
const RELAY_ABI = parseAbi([
  "function depositErc20(address depositor, address token, uint256 amount, bytes32 id)",
  "function depositErc20(address depositor, address token, bytes32 id)",
  "function transferAndMulticall(address[] tokens, uint256[] amounts, (address target, bool allowFailure, uint256 value, bytes callData)[] calls, address refundTo, address nftRecipient, bytes metadata) payable",
]);
const MAX_CAP_USD = 1_000_000;
/** The highest trading fee rate MAXXING's fee settings accept (10%): fee shares above it are not a MAXXING quote's. */
const MAX_FEE_BPS = 1_000n;
/** The most a gas-free batch charges back for its gas, in dollars, paid to the fee wallet on top of the fee shares. */
const GAS_CHARGE_MAX_USD = 2n;

const address = (value: unknown): string | null => typeof value === "string" && isAddress(value) && BigInt(value) !== 0n ? getAddress(value) : null;
const addresses = (value: unknown, max: number): string[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const list = value.map(address);
  return list.every((item): item is string => item !== null) ? [...new Set(list)] : null;
};

/** The policy as the API sent it, or null when it isn't exactly that shape (every trade then shows the screen). */
export function parseTradePolicy(raw: unknown): TradePolicy | null {
  const value = raw as { enabled?: unknown; dailyCapUsd?: unknown; feeWallets?: unknown; networks?: unknown; prices?: unknown } | null;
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
  // Prices are optional (an older API sends none): a pair coin with no price then shows the screen, as before.
  const prices: TradePolicy["prices"] = {};
  if (value.prices !== undefined) {
    if (!value.prices || typeof value.prices !== "object") return null;
    for (const [key, entry] of Object.entries(value.prices as Record<string, unknown>)) {
      const chainId = Number(/^eip155:([1-9]\d{0,15})$/.exec(key)?.[1]);
      if (!Number.isSafeInteger(chainId) || !entry || typeof entry !== "object") return null;
      const coins = Object.entries(entry as Record<string, unknown>);
      if (coins.length > MAX_PRICED_COINS) return null;
      const list: Record<string, { decimals: number; usd: number }> = {};
      for (const [token, item] of coins) {
        const coin = address(token), decimals = Number((item as { decimals?: unknown })?.decimals), usd = Number((item as { usd?: unknown })?.usd);
        if (!coin || !Number.isInteger(decimals) || decimals < 0 || decimals > 36 || !Number.isFinite(usd) || usd <= 0 || usd > 1e9) return null;
        list[coin] = { decimals, usd };
      }
      prices[chainId] = list;
    }
  }
  return { enabled: value.enabled, dailyCapUsd: cap, feeWallets, networks, prices };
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

/** The longest a no-screen trade permit may stay valid: a trade's permit is used within minutes. */
const PERMIT_MAX_SECONDS = 60 * 60;

/**
 * A token permit (EIP-2612) for a MAXXING Router trade: this wallet allows that chain's router a set amount, briefly. The router
 * pulls tokens only from whoever calls it (the trader's own buy or sell), so the allowance can serve no one else's trade.
 */
function recognizePermit(typed: Typed, wallet: string, policy: TradePolicy, now: number): boolean {
  const chainId = chainOf(typed?.domain);
  if (typed?.primaryType !== "Permit" || !chainId || !address(typed?.domain?.verifyingContract)) return false;
  const message = typed?.message ?? {};
  if (address(message.owner) !== getAddress(wallet) || !isMaxxingRouter(policy, chainId, message.spender)) return false;
  let value: bigint, deadline: bigint;
  try { value = BigInt(message.value as string); deadline = BigInt(message.deadline as string); } catch { return false; }
  return value > 0n && value < maxUint160 && deadline > BigInt(now) && deadline <= BigInt(now + PERMIT_MAX_SECONDS);
}

const LAUNCH_TUPLES = "(string name, string symbol, string metadataURI) tokenConfig, (address quote, uint16 projectFeeBps, bytes32 typeId, bytes32 adapterId, uint256 startingMarketCapUsd, address marketHook, bytes targetPin, bytes moduleConfig, uint32 lockDuration, uint32 vestDuration, bytes quotePrice, bytes32 salt) config";
const ROUTER_ABI = parseAbi([
  "function buyExactInput(address token, uint256 amountIn, uint256 minTokensOut, address recipient, uint256 deadline, address referrer)",
  "function buyExactOutput(address token, uint256 tokensOut, uint256 maxQuoteIn, address recipient, uint256 deadline, address referrer)",
  "function buyExactInputWithPermit(address token, uint256 amountIn, uint256 minTokensOut, address recipient, uint256 deadline, address referrer, uint256 permitDeadline, uint8 v, bytes32 r, bytes32 s)",
  "function sellExactInput(address token, uint256 amountIn, uint256 minQuoteOut, address recipient, uint256 deadline)",
  "function sellExactOutput(address token, uint256 quoteOut, uint256 maxTokensIn, address recipient, uint256 deadline)",
  "function sellExactInputWithPermit(address token, uint256 amountIn, uint256 minQuoteOut, address recipient, uint256 deadline, uint256 permitDeadline, uint8 v, bytes32 r, bytes32 s)",
  `function launchAndBuy(${LAUNCH_TUPLES}, uint256 amountIn, uint256 minTokensOut, uint256 deadline, address referrer)`,
  `function launchPveAndBuy(${LAUNCH_TUPLES}, uint32[] peerEids, bytes32[] peers, uint256 pveDeadline, bytes pveSignature, uint256 amountIn, uint256 minTokensOut, uint256 deadline, address referrer)`,
]);

/**
 * A transaction this wallet sends straight to that chain's MAXXING Router, for itself:
 * - a buy or sell whose output goes to this wallet and that sets a real limit (a minimum out above zero, or an exact amount out);
 * - a launch (and first buy): the router launches for the sender and pays the bought tokens to the sender, with a minimum out
 *   whenever it buys;
 * - an allowance of a set amount to that router (the trade's approval when the token has no permit).
 * The router pulls only from its caller, so none of these can move this wallet's funds to anyone else.
 */
function recognizeRouterTransaction(params: unknown, wallet: string, policy: TradePolicy): boolean {
  const tx = (params as { transaction?: { chainId?: unknown; to?: unknown; data?: unknown } } | null)?.transaction;
  const chainId = chainOf(tx);
  const data = typeof tx?.data === "string" && isHex(tx.data) ? tx.data as Hex : null;
  if (!chainId || !data || !tx) return false;
  const me = getAddress(wallet);
  if (isMaxxingRouter(policy, chainId, tx.to)) {
    let call: { functionName: string; args: readonly unknown[] };
    try { call = decodeFunctionData({ abi: ROUTER_ABI, data }) as typeof call; } catch { return false; }
    const a = call.args;
    switch (call.functionName) {
      case "buyExactInput": case "buyExactInputWithPermit": case "sellExactInput": case "sellExactInputWithPermit":
      case "buyExactOutput": case "sellExactOutput":
        return address(a[3]) === me && (a[1] as bigint) > 0n && (a[2] as bigint) > 0n;
      case "launchAndBuy": return (a[2] as bigint) === 0n || (a[3] as bigint) > 0n;
      case "launchPveAndBuy": return (a[6] as bigint) === 0n || (a[7] as bigint) > 0n;
      default: return false;
    }
  }
  try {
    const call = decodeFunctionData({ abi: TOKEN_ABI, data });
    if (call.functionName !== "approve") return false;
    const [spender, amount] = call.args;
    return isMaxxingRouter(policy, chainId, spender) && amount > 0n && amount < maxUint160;
  } catch { return false; }
}

/** The token a Relay call pays with: a deposit's token, or the multicall's first. Null when the call isn't one of Relay's. */
function relayToken(data: Hex): string | null {
  try {
    const decoded = decodeFunctionData({ abi: RELAY_ABI, data });
    const args = decoded.args as readonly unknown[];
    return address(decoded.functionName === "depositErc20" ? args[1] : (args[0] as readonly unknown[])[0]);
  } catch { return null; }
}

/**
 * A gas-free trade batch for this account, and what it can take out of the wallet; null for anything else. Every call is bound:
 * - one token is paid, and it is a dollar coin the wallet knows on that chain (anything else can't be valued against the cap, so
 *   it shows the screen);
 * - the batch passes the shared rules (relay-batch.ts) with the policy's Relay contracts on that chain: allowances only to those,
 *   transfers only to MAXXING's fee wallet, deposits only by this wallet of the paid token, no coin, no other contract;
 * - it carries a Relay deposit or call; each allowance is for no more than the Relay calls pull (a whole-allowance deposit takes
 *   exactly the allowance set just before it in this batch), so no allowance outlives the trade;
 * - the fee wallet's transfers are at most MAXXING's highest fee rate of the trade plus the gas charge-back.
 * What it can take is the transfers plus what Relay pulls, counted in cents against the daily cap.
 */
function recognizeBatch(typed: Typed, wallet: string, policy: TradePolicy): DollarSpend | null {
  const chainId = chainOf(typed?.domain);
  const network = chainId ? policy.networks[chainId] : undefined;
  if (!chainId || typed?.primaryType !== "SignedBatchedCall" || !network || !network.relay.length) return null;
  // Calibur signs as the account itself: the domain's contract is this wallet.
  if (address(typed.domain?.verifyingContract) !== getAddress(wallet)) return null;
  const raw = (typed.message?.batchedCall as { calls?: unknown } | undefined)?.calls;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) return null;
  const relay = new Set(network.relay), fees = new Set(policy.feeWallets);
  const calls: RelayBatchCall[] = [];
  for (const call of raw as { to?: unknown; value?: unknown; data?: unknown }[]) {
    const to = address(call?.to), data = String(call?.data ?? "");
    let value: bigint;
    try { value = BigInt((call?.value ?? 0) as string); } catch { return null; }
    if (!to || value !== 0n || !isHex(data) || data.length < 10) return null;
    calls.push({ to, value, data: data as Hex });
  }
  // A reward claim may lead the batch (relay-batch.ts claimStep): its proceeds go on to Cash, or pay the gas charge, in the same batch.
  let claims = 0;
  while (claims < calls.length && claims < 4 && !relay.has(calls[claims]!.to) && claimStep(calls[claims]!, getAddress(wallet) as Hex)) claims++;
  const paying = calls.slice(claims);
  if (!paying.length) return null;
  // The one token the batch pays with: every call outside Relay's contracts is on it, or else the token Relay's call names.
  const outside = new Set(paying.filter(call => !relay.has(call.to)).map(call => call.to));
  if (outside.size > 1) return null;
  const firstRelay = paying.find(call => relay.has(call.to));
  const token = outside.size ? [...outside][0]! : firstRelay ? relayToken(firstRelay.data) : null;
  const coin = token ? pricedToken(policy, chainId, token) : null;
  if (!token || !coin) return null;
  // Transfers the batch may make: only to MAXXING's fee wallet (any other transfer then fails the shared rules).
  const transfers: { recipient: string; amountRaw: string }[] = [];
  for (const call of calls) {
    if (call.to !== token) continue;
    try {
      const decoded = decodeFunctionData({ abi: TOKEN_ABI, data: call.data });
      const [party, amount] = decoded.args as readonly [string, bigint];
      if (decoded.functionName === "transfer" && fees.has(getAddress(party))) transfers.push({ recipient: party, amountRaw: amount.toString() });
    } catch { return null; }
  }
  let summary: RelayBatchSummary;
  try {
    summary = assertRelayBatch(calls, wallet, { token, amountRaw: (2n ** 256n - 1n).toString(), relayContracts: network.relay, transfers, claims: claims > 0 });
  } catch { return null; }
  // Allowances bound to what the Relay calls pull.
  const allowance = new Map<string, bigint>();
  let relayCall = false, explicit = 0n, whole = 0n, spare = 0n;
  for (const step of summary.steps) {
    if (step.kind === "approve") {
      if (step.amount >= maxUint160) return null;
      spare += allowance.get(step.spender) ?? 0n;
      allowance.set(step.spender, step.amount);
    } else if (step.kind === "deposit" && step.amount === null) {
      const set = allowance.get(step.contract);
      if (set === undefined) return null;
      whole += set;
      allowance.delete(step.contract);
      relayCall = true;
    } else if (step.kind === "deposit" || step.kind === "multicall") {
      explicit += step.amount!;
      relayCall = true;
    }
  }
  for (const left of allowance.values()) spare += left;
  const pulled = explicit + whole, fee = summary.transferred, feeCents = coin.centsOf(fee);
  // A claim whose payout is already Cash stays where it landed: the batch is the claim and its gas charge, nothing through Relay.
  if (!relayCall) {
    if (!claims || spare > 0n || pulled > 0n || feeCents > GAS_CHARGE_MAX_USD * 100n) return null;
    return { cents: feeCents, unbounded: false };
  }
  if (spare > explicit) return null;
  // Fee shares up to MAXXING's highest rate of the trade, plus the gas charge-back (at most GAS_CHARGE_MAX_USD).
  const allowedCents = coin.centsOf((pulled + fee) * MAX_FEE_BPS / 10_000n) + GAS_CHARGE_MAX_USD * 100n;
  if (feeCents > allowedCents) return null;
  return { cents: coin.centsOf(pulled + fee), unbounded: false };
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
    // A permit of a dollar coin (a buy) counts against the daily cap; a permit of the token being sold moves no dollars.
    if (recognizePermit(typed, wallet.evm, policy, Math.floor(Date.now() / 1000))) return { spend: requestDollarSpend("evm.signTypedData", typed, wallet) };
    const spend = recognizeBatch(typed, wallet.evm, policy);
    return spend ? { spend } : null;
  }
  // A buy, sell or launch sent straight to MAXXING's router (or its allowance); a dollar-coin allowance counts against the cap.
  if (method === "evm.signTransaction") {
    return recognizeRouterTransaction(params, wallet.evm, policy) ? { spend: requestDollarSpend(method, params, wallet) } : null;
  }
  if (method === "evm.signGaslessTrade") {
    const input = params as { batch?: unknown; authorization?: unknown } | null;
    const typed = (input?.batch ?? null) as Typed;
    const spend = recognizeBatch(typed, wallet.evm, policy);
    if (!spend || !recognizeUpgrade(input?.authorization, chainOf(typed?.domain))) return null;
    return { spend };
  }
  return null;
}
