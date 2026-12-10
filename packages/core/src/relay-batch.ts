/**
 * The binding rules for a gas-free batch (Calibur's batched call) that pays through Relay: a buy, a sell, a Cash withdrawal or send.
 * One set of rules for every MAXXING wallet. The app hands an expectation (the token paid with, the most that may leave, Relay's
 * contracts on that chain and the exact transfers it reviewed) and every call must fit it; anything else is refused.
 *
 * - on the paid token: only `approve` of a Relay contract for at most the expected amount, or a `transfer` the expectation names
 *   exactly (recipient and amount);
 * - on a Relay contract: only a deposit by this wallet of the paid token, or Relay's approval-proxy multicall pulling only that token;
 * - nothing else, no native value, and the total that can leave the wallet (named transfers plus the larger of what was approved and
 *   what is pulled explicitly) never above the expected amount.
 *
 * Refusals throw `RELAY_SIGN_REFUSED:BATCH_<why>`. What the batch does is returned step by step, so a caller can bind it further.
 */
import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";

export type RelayBatchExpectation = {
  /** The ERC-20 the batch pays with on its chain. */
  token: string;
  /** The most of `token` the batch may move out of the wallet, in total. */
  amountRaw: string;
  /** Relay contracts on this chain the batch may call and approve: its depository and approval proxies. */
  relayContracts: string[];
  /** The exact `token` transfers allowed (a send's recipient, each fee share). Nothing else may be transferred. */
  transfers: { recipient: string; amountRaw: string }[];
};

export type RelayBatchCall = { to: string; value: bigint; data: Hex };

/** One call of a checked batch, in order. A `deposit` with `amount: null` takes the spender's whole allowance. */
export type RelayBatchStep =
  | { kind: "approve"; spender: Address; amount: bigint }
  | { kind: "transfer"; recipient: Address; amount: bigint }
  | { kind: "deposit"; contract: Address; amount: bigint | null }
  | { kind: "multicall"; contract: Address; amount: bigint };

export type RelayBatchSummary = { token: Address; steps: RelayBatchStep[]; transferred: bigint; approved: bigint; pulled: bigint };

const tokenAbi = parseAbi(["function approve(address spender,uint256 amount)", "function transfer(address to,uint256 amount)"]);
const relayAbi = parseAbi([
  "function depositErc20(address depositor,address token,uint256 amount,bytes32 id)",
  "function depositErc20(address depositor,address token,bytes32 id)",
  "function transferAndMulticall(address[] tokens,uint256[] amounts,(address target,bool allowFailure,uint256 value,bytes callData)[] calls,address refundTo,address nftRecipient,bytes metadata) payable",
]);

export const refuseRelayBatch = (why: string): never => { throw new Error(`RELAY_SIGN_REFUSED:BATCH_${why}`); };
const refuse = refuseRelayBatch;
const amount = (value: unknown) => typeof value === "string" && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < 2n ** 256n ? BigInt(value) : refuse("EXPECTATION");
const account = (value: unknown) => {
  if (typeof value !== "string" || !/^0x[\da-f]{40}$/i.test(value) || BigInt(value) === 0n) return refuse("EXPECTATION");
  return getAddress(value);
};

/**
 * A call must decode to exactly the ABI it claims and re-encode to the same bytes. Relay appends one 32-byte order id to its own
 * contract calls for indexing; the decoder never reads it, so only that one word may follow on those.
 */
function exact(abi: typeof tokenAbi | typeof relayAbi, data: Hex, why: string, indexWord = false) {
  let decoded;
  try { decoded = decodeFunctionData({ abi, data }); } catch { return refuse(why); }
  const again = encodeFunctionData({ abi, functionName: decoded.functionName, args: decoded.args } as Parameters<typeof encodeFunctionData>[0]).toLowerCase();
  const sent = data.toLowerCase();
  return sent === again || (indexWord && sent.length === again.length + 64 && sent.startsWith(again)) ? decoded : refuse(why);
}

/** Checks every call of a gas-free batch against the expectation (see the top of this file); throws when one doesn't fit. */
export function assertRelayBatch(calls: readonly RelayBatchCall[], owner: string, expectation: RelayBatchExpectation): RelayBatchSummary {
  const wallet = account(owner);
  const token = account(expectation.token), cap = amount(expectation.amountRaw);
  const relay = new Set(expectation.relayContracts.map(account));
  if (cap === 0n || relay.has(token) || relay.has(wallet)) return refuse("EXPECTATION");
  const open = expectation.transfers.map(item => ({ recipient: account(item.recipient), amountRaw: amount(item.amountRaw) }));
  const steps: RelayBatchStep[] = [];
  let transferred = 0n, approved = 0n, pulled = 0n;
  for (const call of calls) {
    if (call.value !== 0n) return refuse("NATIVE_VALUE");
    const to = getAddress(call.to);
    if (to === token) {
      const decoded = exact(tokenAbi, call.data, "TOKEN_CALL");
      const [who, value] = decoded.args as readonly [Address, bigint];
      if (decoded.functionName === "approve") {
        if (!relay.has(getAddress(who))) return refuse("SPENDER");
        if (value > cap) return refuse("APPROVAL_AMOUNT");
        approved += value;
        steps.push({ kind: "approve", spender: getAddress(who), amount: value });
      } else {
        const index = open.findIndex(item => item.recipient === getAddress(who) && item.amountRaw === value);
        if (index < 0) return refuse("TRANSFER");
        open.splice(index, 1);
        transferred += value;
        steps.push({ kind: "transfer", recipient: getAddress(who), amount: value });
      }
    } else if (relay.has(to)) {
      const decoded = exact(relayAbi, call.data, "RELAY_CALL", true);
      if (decoded.functionName === "depositErc20") {
        const args = decoded.args as readonly unknown[];
        if (getAddress(args[0] as string) !== wallet || getAddress(args[1] as string) !== token) return refuse("DEPOSIT");
        // The three-argument deposit takes the whole allowance, which the approvals above already bound.
        if (args.length === 4) pulled += args[2] as bigint;
        steps.push({ kind: "deposit", contract: to, amount: args.length === 4 ? args[2] as bigint : null });
      } else {
        const [tokens, amounts] = decoded.args as readonly [readonly Address[], readonly bigint[], ...unknown[]];
        if (!tokens.length || tokens.length !== amounts.length || tokens.some(item => getAddress(item) !== token)) return refuse("MULTICALL");
        const sum = amounts.reduce((total, item) => total + item, 0n);
        pulled += sum;
        steps.push({ kind: "multicall", contract: to, amount: sum });
      }
    } else return refuse("TARGET");
  }
  if (transferred + (approved > pulled ? approved : pulled) > cap) return refuse("AMOUNT");
  return { token, steps, transferred, approved, pulled };
}
