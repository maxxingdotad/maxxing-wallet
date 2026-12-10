/**
 * A MAXXING order paid from Cash (a launch or a buy), approved once. Each takes two signatures: the order (typed data for the MAXXING
 * Router: a LaunchOrder or a BuyOrder) and, once the server has a quote built on that signed order, the gas-free payment batch (and,
 * the first time on a chain, the account's upgrade to gas-free trading). The batch can't exist before the order is signed, so the
 * wallet shows one screen up front that says what the whole order does and what it may take, signs the order, and keeps a ticket of
 * what was shown. The payment step then signs without a second screen only if it stays inside that ticket: the same chain and
 * account, Cash allowed no more than shown, Cash sent only to the recipients shown and no more than shown to each, no other token
 * moved or allowed, no coin sent, the signed order inside it (when the order and the Cash are on one chain), and an upgrade only if
 * the screen said so. Anything else is refused.
 */
import { decodeFunctionData, formatUnits, getAddress, isAddress, isHex, maxUint160, parseAbi, type Hex } from "viem";
import { ALLOWED_DELEGATE } from "./signing";
import { knownEvmToken, networkKnown, networkName, typedDataSummary, type Row } from "./review";
import type { ApprovalView } from "./request-view";

/** A Cash transfer the payment carries besides the order itself: a fee share, paid in Cash out of the trade. */
export type CashShare = { role: string; recipient: string; amountRaw: string };

/** What the site states about the order, beside the order it asks the wallet to sign. The wallet checks what it can against the order. */
export type CashOrderSummary = {
  kind: "launch" | "buy";
  /** The coin: launched (name and symbol), or bought (also its address, which must be the order's, and its decimals). */
  token: { name: string; symbol: string; address?: string; decimals?: number };
  /** The buy, in the pair: its raw amount must equal the order's amountIn. Null only for a launch with no first buy. */
  buy: { amountRaw: string; decimals: number; symbol: string; usd: number | null } | null;
  /** A buy: about how many coins it gets (raw). The least it gets is the order's own minimum. */
  expectedOutRaw?: string | null;
  /** The chain the Cash is on, where the payment step runs. */
  payChainId: number;
  /** This chain's Cash token (a dollar coin the wallet knows). */
  cash: string;
  /** About how much Cash the order itself takes, before fee shares and the network fee. */
  cashUsd: number | null;
  /** The most Cash the payment may allow for the order itself, before fee shares and the network fee. */
  cashMaxUsd: number;
  /** Fee shares paid in Cash inside the payment, each to its recipient, in Cash units. */
  shares?: CashShare[];
  /** The network fee paid back in Cash, and who receives it. Null when the payment carries none. */
  networkFee: { recipient: string; maxUsd: number } | null;
  /** Whether the account gets its one-time upgrade to gas-free trading in the payment step. */
  upgrade: boolean;
};

/** One Cash transfer the payment may make: to this recipient, at most this much, once. */
type Allowance = { recipient: string; maxRaw: bigint };

/** What the payment step is held to. */
export type CashOrderTicket = {
  kind: "launch" | "buy";
  account: string;
  payChainId: number;
  cash: string;
  cashMaxRaw: bigint;
  transfers: Allowance[];
  upgrade: boolean;
  /** Order and Cash on one chain: the payment batch then carries the signed order itself. */
  sameChain: boolean;
  /** Seconds: the payment step must be signed before this. */
  expiresAt: number;
  /** The most the whole order may take from Cash, in cents: what a trade signed with no screen counts against the daily cap. */
  spendCents: bigint;
  /** Every fee the payment carries besides the order, by role (NETWORK for the network fee paid back), as the screen states it. */
  fees: { role: string; recipient: string; maxRaw: bigint }[];
  /** Set once the order is signed. */
  orderSignature?: string;
};

const DOLLAR_COINS = new Set(["USDC", "USDT", "USDG"]);
/** How long the payment step may follow the order's screen. */
export const CASH_ORDER_TICKET_SECONDS = 15 * 60;
/** A network fee above this is never shown as an order's fee (the server's own ceiling is $2). */
const MAX_NETWORK_FEE_USD = 5;
const SHARE_LABELS: Record<string, string> = { PLATFORM: "MAXXING's fee", REFERRAL: "Inviter's share", FEED: "Creator rewards share" };
const CASH_ABI = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
/** Calls that move or allow tokens: refused on anything but the Cash token, whose calls are read in full. */
const TOKEN_SELECTORS = new Set([
  "0x095ea7b3", // approve(address,uint256)
  "0xa9059cbb", // transfer(address,uint256)
  "0x23b872dd", // transferFrom(address,address,uint256)
  "0x39509351", // increaseAllowance(address,uint256)
  "0xa22cb465", // setApprovalForAll(address,bool)
  "0x87517c45", // Permit2 approve(address,address,uint160,uint48)
  "0xd505accf", // permit(address,address,uint256,uint256,uint8,bytes32,bytes32)
]);

const fail = (code: string): never => { throw new Error(code); };
const text = (value: unknown, max: number) => typeof value === "string" && value.trim() && value.length <= max ? value.trim() : fail("CASH_ORDER_SUMMARY_INVALID");
const usd = (value: unknown, nullable: boolean): number | null => {
  if (value === null && nullable) return null;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : fail("CASH_ORDER_SUMMARY_INVALID");
};
const raw = (value: unknown): bigint => {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "string" && /^\d{1,78}$/.test(value)) return BigInt(value);
  if (typeof value === "string" && isHex(value) && value.length <= 66) return BigInt(value);
  return fail("CASH_ORDER_SUMMARY_INVALID");
};
const decimalsOf = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 36 ? value : fail("CASH_ORDER_SUMMARY_INVALID");
/** Dollars in a dollar coin's units, rounded up to the cent. */
const dollarsToRaw = (dollars: number, decimals: number) => {
  const cents = BigInt(Math.ceil(dollars * 100 - 1e-9));
  return decimals >= 2 ? cents * 10n ** BigInt(decimals - 2) : (cents + 10n ** BigInt(2 - decimals) - 1n) / 10n ** BigInt(2 - decimals);
};
/** A dollar coin amount in cents, rounded up. */
const rawToCents = (amount: bigint, decimals: number) => decimals <= 2 ? amount * 10n ** BigInt(2 - decimals) : (amount + 10n ** BigInt(decimals - 2) - 1n) / 10n ** BigInt(decimals - 2);
const money = (value: number) => `$${value > 0 && value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
/** A coin amount with at most six decimals, or four significant digits below one: enough to recognise, not a wall of digits. */
function coins(amount: bigint, decimals: number) {
  const full = formatUnits(amount, decimals);
  const [whole, fraction = ""] = full.split(".");
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (!fraction) return grouped;
  const lead = fraction.search(/[1-9]/);
  const kept = whole !== "0" ? fraction.slice(0, whole!.length > 3 ? 2 : 6) : fraction.slice(0, Math.max(lead, 0) + 4);
  const trimmed = kept.replace(/0+$/, "");
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}
const cashText = (amount: bigint, decimals: number) => money(Number(formatUnits(amount, decimals)));

/**
 * The one screen for a Cash order, the order to sign (as shown), and the ticket the payment step is later held to. Throws when the
 * summary doesn't fit the order: an order is never signed on words the order contradicts.
 */
export function cashOrderReview(order: unknown, summaryInput: unknown, origin: string, wallet: { evm: string }, now = Math.floor(Date.now() / 1000)):
  { view: ApprovalView; order: unknown; ticket: CashOrderTicket } {
  const s = summaryInput as CashOrderSummary | null;
  if (!s || typeof s !== "object" || !s.token || (s.kind !== "launch" && s.kind !== "buy")) fail("CASH_ORDER_SUMMARY_INVALID");
  const kind = s!.kind;
  const typed = order as { domain?: { chainId?: unknown }; primaryType?: unknown; message?: Record<string, unknown> } | null;
  if (!typed || typed.primaryType !== (kind === "launch" ? "LaunchOrder" : "BuyOrder") || !typed.message || typeof typed.message !== "object") fail("CASH_ORDER_INVALID");
  const message = typed!.message!;
  const orderChainId = Number(typed!.domain?.chainId);
  if (!Number.isSafeInteger(orderChainId) || orderChainId <= 0) fail("CASH_ORDER_INVALID");
  const signer = String((kind === "launch" ? message.creator : message.trader) ?? "");
  if (!isAddress(signer) || getAddress(signer) !== getAddress(wallet.evm)) fail("CASH_ORDER_NOT_YOURS");
  const deadline = Number(message.deadline);
  if (!Number.isSafeInteger(deadline) || deadline <= now) fail("CASH_ORDER_EXPIRED");

  const name = text(s!.token.name, 64), symbol = text(s!.token.symbol, 16);
  let tokenDecimals = 18;
  if (kind === "buy") {
    const address = String(s!.token.address ?? ""), ordered = String(message.token ?? "");
    if (!isAddress(address) || !isAddress(ordered) || getAddress(address) !== getAddress(ordered)) fail("CASH_ORDER_TOKEN_MISMATCH");
    tokenDecimals = decimalsOf(s!.token.decimals);
  }
  const payChainId = Number(s!.payChainId);
  if (!Number.isSafeInteger(payChainId) || payChainId <= 0) fail("CASH_ORDER_SUMMARY_INVALID");
  if (typeof s!.cash !== "string" || !isAddress(s!.cash)) fail("CASH_ORDER_SUMMARY_INVALID");
  const cashToken = knownEvmToken(payChainId, s!.cash);
  // Cash is a dollar coin the wallet itself knows, so the limits below are counted from the chain's own list, never from the site.
  if (!cashToken || !DOLLAR_COINS.has(cashToken.symbol)) fail("CASH_ORDER_CASH_UNKNOWN");
  const cashDecimals = cashToken!.decimals;
  const amountIn = raw(message.amountIn);
  const buy = s!.buy;
  if (buy) {
    if (typeof buy !== "object") fail("CASH_ORDER_SUMMARY_INVALID");
    decimalsOf(buy.decimals);
    if (raw(buy.amountRaw) !== amountIn || amountIn === 0n) fail("CASH_ORDER_BUY_MISMATCH");
  } else if (kind === "buy" || amountIn !== 0n) fail("CASH_ORDER_BUY_MISMATCH");
  const buySymbol = buy ? text(buy.symbol, 16) : "";
  const buyUsd = buy ? usd(buy.usd, true) : null;
  const cashUsd = usd(s!.cashUsd, true), cashMaxUsd = usd(s!.cashMaxUsd, false)!;
  if (cashMaxUsd <= 0 || (cashUsd !== null && cashUsd > cashMaxUsd)) fail("CASH_ORDER_SUMMARY_INVALID");
  const transfers: Allowance[] = [];
  const fees: CashOrderTicket["fees"] = [];
  const shareRows: Row[] = [];
  let sharesRaw = 0n;
  if (s!.shares !== undefined && !Array.isArray(s!.shares)) fail("CASH_ORDER_SUMMARY_INVALID");
  for (const share of s!.shares ?? []) {
    const recipient = String(share?.recipient ?? ""), amount = raw(share?.amountRaw);
    if (!isAddress(recipient) || amount === 0n || (s!.shares ?? []).length > 8) fail("CASH_ORDER_SUMMARY_INVALID");
    transfers.push({ recipient: getAddress(recipient), maxRaw: amount });
    fees.push({ role: String(share.role), recipient: getAddress(recipient), maxRaw: amount });
    sharesRaw += amount;
    shareRows.push([SHARE_LABELS[String(share.role)] ?? "Fee share", `${cashText(amount, cashDecimals)} to ${getAddress(recipient)}`]);
  }
  let feeMaxRaw = 0n, feeMaxUsd = 0, feeRecipient = "";
  if (s!.networkFee) {
    feeRecipient = String(s!.networkFee.recipient ?? "");
    feeMaxUsd = usd(s!.networkFee.maxUsd, false)!;
    if (!isAddress(feeRecipient) || feeMaxUsd <= 0 || feeMaxUsd > MAX_NETWORK_FEE_USD) fail("CASH_ORDER_SUMMARY_INVALID");
    feeRecipient = getAddress(feeRecipient);
    feeMaxRaw = dollarsToRaw(feeMaxUsd, cashDecimals);
    transfers.push({ recipient: feeRecipient, maxRaw: feeMaxRaw });
    fees.push({ role: "NETWORK", recipient: feeRecipient, maxRaw: feeMaxRaw });
  }
  if (typeof s!.upgrade !== "boolean") fail("CASH_ORDER_SUMMARY_INVALID");
  let expectedOut: bigint | null = null;
  if (kind === "buy" && s!.expectedOutRaw !== undefined && s!.expectedOutRaw !== null) expectedOut = raw(s!.expectedOutRaw);
  const minOut = raw(message.minTokensOut);

  const orderNet = networkName(orderChainId), payNet = networkName(payChainId);
  const site = (() => { try { return new URL(origin).host; } catch { return origin; } })();
  const actions: string[] = [];
  if (kind === "launch") actions.push(buy ? `Creates ${name} (${symbol}) on ${orderNet} and buys it first, before anyone else.` : `Creates ${name} (${symbol}) on ${orderNet}.`);
  else actions.push(`Buys ${name} (${symbol}) on ${orderNet}.`);
  actions.push(`Paid from your Cash${payChainId !== orderChainId ? ` on ${payNet}` : ""}. You need no gas.`);
  if (s!.upgrade) actions.push(`First gas-free trade on ${payNet}: your account is upgraded once so it can trade without holding gas (Calibur, by Relay). It runs only what you sign.`);
  actions.push(`One Approve covers the ${kind === "launch" ? "launch" : "buy"} and its payment. The wallet signs the payment only if it stays within what this screen shows.`);
  const rows: Row[] = [["Token", `${name} (${symbol})`], ["Network", orderNet]];
  if (kind === "buy") rows.push(["You get", expectedOut !== null && expectedOut >= minOut ? `About ${coins(expectedOut, tokenDecimals)} ${symbol}, at least ${coins(minOut, tokenDecimals)}` : `At least ${coins(minOut, tokenDecimals)} ${symbol}`]);
  if (buy) rows.push([kind === "launch" ? "First buy" : "Buy size", `${coins(amountIn, buy.decimals)} ${buySymbol}${buyUsd !== null && buyUsd > 0 ? ` (about ${money(buyUsd)})` : ""}`]);
  rows.push(["From your Cash", cashUsd !== null && cashUsd > 0 ? `About ${money(cashUsd)}, at most ${money(cashMaxUsd)}` : `At most ${money(cashMaxUsd)}`]);
  if (payChainId !== orderChainId) rows.push(["Paid with", `${cashToken!.symbol} on ${payNet}`]);
  rows.push(...shareRows);
  if (s!.networkFee) rows.push(["Network fee", `Paid back in Cash, at most ${money(feeMaxUsd)}`], ["Fee goes to", `MAXXING's fee wallet ${feeRecipient}`]);
  if (s!.upgrade) rows.push(["Account upgrade", "Once: gas-free trading (Calibur, by Relay)"]);

  // The order as signed, field by field, for anyone who wants to check it.
  const summary = typedDataSummary(order);
  const details: Row[] = [];
  if (summary.app) details.push(["Order for", summary.app]);
  if (summary.contract) details.push(["Contract", summary.contract]);
  details.push(...summary.rows);
  details.push(["Cash token", getAddress(s!.cash)]);
  if (s!.upgrade) details.push(["Delegates to (Relay)", ALLOWED_DELEGATE]);

  const warnings: string[] = [];
  if (!networkKnown(orderChainId) || !networkKnown(payChainId)) warnings.push("This network isn't one MAXXING lists.");
  const view: ApprovalView = { title: `${kind === "launch" ? "Launch" : "Buy"} ${symbol} on ${orderNet}`, site, actions, rows, warnings, details };
  const cashMaxRaw = dollarsToRaw(cashMaxUsd, cashDecimals);
  const ticket: CashOrderTicket = {
    kind, account: getAddress(wallet.evm), payChainId, cash: getAddress(s!.cash), cashMaxRaw, transfers, upgrade: s!.upgrade,
    sameChain: payChainId === orderChainId, expiresAt: Math.min(deadline, now + CASH_ORDER_TICKET_SECONDS),
    spendCents: rawToCents(cashMaxRaw + sharesRaw + feeMaxRaw, cashDecimals), fees,
  };
  return { view, order, ticket };
}

/** The highest trading fee rate MAXXING's fee settings accept (10%), in basis points. */
const MAX_SHARE_BPS = 1_000n;
/** The most the network fee paid back in Cash may be when no screen is shown, in dollars (the server's own ceiling). */
const QUIET_NETWORK_FEE_USD = 2;

/**
 * Whether an order's fees may be paid with no wallet screen: the site states them, so they are held to what MAXXING's own policy
 * (read by the wallet, never from the site) allows. MAXXING's fee and the network fee go only to MAXXING's fee wallet, the network
 * fee is at most $2, and all fee shares together are at most MAXXING's highest fee rate of the order. Any other order shows the
 * screen, where the user sees each recipient.
 */
export function cashOrderFeesFit(ticket: CashOrderTicket, feeWallets: readonly string[]): boolean {
  const ours = new Set<string>(feeWallets.filter(wallet => isAddress(wallet)).map(wallet => getAddress(wallet)));
  const decimals = knownEvmToken(ticket.payChainId, ticket.cash)?.decimals;
  if (decimals === undefined) return false;
  let shares = 0n;
  for (const fee of ticket.fees) {
    if (fee.role === "NETWORK") {
      if (!ours.has(fee.recipient) || fee.maxRaw > dollarsToRaw(QUIET_NETWORK_FEE_USD, decimals)) return false;
      continue;
    }
    if (fee.role === "PLATFORM" && !ours.has(fee.recipient)) return false;
    if (fee.role !== "PLATFORM" && fee.role !== "REFERRAL" && fee.role !== "FEED") return false;
    shares += fee.maxRaw;
  }
  return shares * 10_000n <= (ticket.cashMaxRaw + shares) * MAX_SHARE_BPS;
}

/**
 * Whether a payment batch (Calibur's SignedBatchedCall) and its delegation stay within the order screen's ticket. Throws, with the
 * reason, when they don't; such a batch is never signed on the strength of that screen.
 */
export function checkCashOrderBatch(ticket: CashOrderTicket, batch: unknown, authorization: unknown | null, now = Math.floor(Date.now() / 1000)): void {
  if (!ticket.orderSignature) fail("CASH_ORDER_NOT_SIGNED");
  if (now >= ticket.expiresAt) fail("CASH_ORDER_TICKET_EXPIRED");
  const typed = batch as { domain?: { chainId?: unknown; verifyingContract?: unknown }; primaryType?: unknown; message?: { batchedCall?: { calls?: unknown; revertOnFailure?: unknown } } } | null;
  if (!typed || typed.primaryType !== "SignedBatchedCall") fail("CASH_ORDER_BATCH_INVALID");
  if (Number(typed!.domain?.chainId) !== ticket.payChainId) fail("CASH_ORDER_BATCH_CHAIN");
  const verifying = String(typed!.domain?.verifyingContract ?? "");
  if (!isAddress(verifying) || getAddress(verifying) !== ticket.account) fail("CASH_ORDER_BATCH_ACCOUNT");
  const calls = typed!.message?.batchedCall?.calls;
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > 16 || typed!.message?.batchedCall?.revertOnFailure !== true) fail("CASH_ORDER_BATCH_INVALID");
  let allowed = 0n, carriesOrder = false;
  const unused = ticket.transfers.map(item => ({ ...item }));
  const signature = ticket.orderSignature!.toLowerCase().replace(/^0x/, "");
  for (const call of calls as { to?: unknown; value?: unknown; data?: unknown }[]) {
    const to = String(call?.to ?? ""), data = String(call?.data ?? "0x").toLowerCase();
    if (!isAddress(to) || !isHex(data)) fail("CASH_ORDER_BATCH_INVALID");
    // The payment needs no coin: a call that sends some is not one this screen showed.
    let value: bigint;
    try { value = BigInt((call?.value ?? 0) as string); } catch { value = -1n; }
    if (value !== 0n) fail("CASH_ORDER_BATCH_SENDS_COIN");
    if (signature && data.includes(signature)) carriesOrder = true;
    if (getAddress(to) === ticket.cash) {
      const decoded = (() => { try { return decodeFunctionData({ abi: CASH_ABI, data: data as Hex }); } catch { return fail("CASH_ORDER_BATCH_CASH_CALL"); } })();
      const [party, amount] = decoded.args as [string, bigint];
      if (decoded.functionName === "approve") {
        if (amount >= maxUint160) fail("CASH_ORDER_BATCH_UNLIMITED");
        allowed += amount;
        continue;
      }
      // A Cash transfer only ever goes to a recipient shown, no more than shown, once each: the tightest allowance that fits.
      const recipient = getAddress(party);
      const fits = unused.filter(item => item.recipient === recipient && amount <= item.maxRaw).sort((a, b) => (a.maxRaw < b.maxRaw ? -1 : a.maxRaw > b.maxRaw ? 1 : 0));
      if (!fits.length) fail(unused.some(item => item.recipient === recipient) ? "CASH_ORDER_BATCH_TRANSFER_OVER_LIMIT" : "CASH_ORDER_BATCH_TRANSFER");
      unused.splice(unused.indexOf(fits[0]!), 1);
      continue;
    }
    if (TOKEN_SELECTORS.has(data.slice(0, 10))) fail("CASH_ORDER_BATCH_TOKEN_CALL");
  }
  if (allowed > ticket.cashMaxRaw) fail("CASH_ORDER_BATCH_OVER_LIMIT");
  // On one chain the order rides inside the payment: it must be the order this screen signed.
  if (ticket.sameChain && !carriesOrder) fail("CASH_ORDER_BATCH_NOT_THIS_ORDER");
  if (authorization) {
    const auth = authorization as { address?: unknown; chainId?: unknown };
    if (!ticket.upgrade) fail("CASH_ORDER_UPGRADE_NOT_SHOWN");
    if (typeof auth.address !== "string" || auth.address.toLowerCase() !== ALLOWED_DELEGATE.toLowerCase() || Number(auth.chainId) !== ticket.payChainId) fail("RELAY_AUTHORIZATION_DELEGATE");
  }
}
