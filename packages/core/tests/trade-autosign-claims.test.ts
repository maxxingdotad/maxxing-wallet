import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, parseAbi, parseUnits } from "viem";
import { parseTradePolicy, recognizeTrade } from "../src/trade-autosign";
import { KNOWN_EVM_TOKENS } from "../src/chain-data.generated";

const BASE = 8453;
const USDC = (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string }[]>)["eip155:8453"]!.find(t => t.symbol === "USDC")!.address;
const WALLET = "0x1111111111111111111111111111111111111111";
const PROXY = "0x3333333333333333333333333333333333333333";
const DEPOSITORY = "0x4444444444444444444444444444444444444444";
const FEES = "0x5555555555555555555555555555555555555555";
const MODULE = "0x8888888888888888888888888888888888888888";
const COIN = "0x7777777777777777777777777777777777777777";
const wallet = { evm: WALLET, solana: "SoLSigner1111111111111111111111111111111111" };
const base = { enabled: true, dailyCapUsd: 500, feeWallets: [FEES], networks: { "eip155:8453": { routers: [], relay: [PROXY, DEPOSITORY] } } };
const priced = { "eip155:8453": { [COIN]: { decimals: 18, usd: 2000 } } };
const policy = parseTradePolicy(base)!;
const pricedPolicy = parseTradePolicy({ ...base, prices: priced })!;

const ERC20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function approve(address spender, uint256 amount) returns (bool)"]);
const RELAY = parseAbi(["function transferAndMulticall(address[] tokens, uint256[] amounts, (address target, bool allowFailure, uint256 value, bytes callData)[] calls, address refundTo, address nftRecipient, bytes metadata) payable"]);
const CLAIM = parseAbi(["function claimAll(address to)"]);
const usd = (v: string) => parseUnits(v, 6);
const claim = { to: MODULE, value: "0", data: encodeFunctionData({ abi: CLAIM, functionName: "claimAll", args: [WALLET] }) };
const transfer = (token: string, to: string, amount: bigint) => ({ to: token, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to as `0x${string}`, amount] }) });
const approve = (token: string, spender: string, amount: bigint) => ({ to: token, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender as `0x${string}`, amount] }) });
const multicall = (token: string, amount: bigint) => ({ to: PROXY, value: "0", data: encodeFunctionData({ abi: RELAY, functionName: "transferAndMulticall", args: [[token as `0x${string}`], [amount], [], WALLET, WALLET, "0x"] }) });
const batch = (calls: object[]) => ({ domain: { chainId: BASE, verifyingContract: WALLET }, primaryType: "SignedBatchedCall", message: { batchedCall: { calls, revertOnFailure: true } } });
const recognize = (calls: object[], p = policy) => recognizeTrade("evm.signTypedData", batch(calls), wallet, p);

test("the policy reads optional prices and rejects malformed ones", () => {
  assert.deepEqual(policy.prices, {});
  assert.deepEqual(Object.keys(pricedPolicy.prices), ["8453"]);
  assert.deepEqual(pricedPolicy.prices[BASE]![COIN], { decimals: 18, usd: 2000 });
  const withPrices = (prices: unknown) => parseTradePolicy({ ...base, prices });
  assert.equal(withPrices(null), null);
  assert.equal(withPrices({ base: {} }), null);
  assert.equal(withPrices({ "eip155:8453": { nope: { decimals: 18, usd: 1 } } }), null);
  assert.equal(withPrices({ "eip155:8453": { [COIN]: { decimals: 99, usd: 1 } } }), null);
  assert.equal(withPrices({ "eip155:8453": { [COIN]: { decimals: 18, usd: 0 } } }), null);
  assert.equal(withPrices({ "eip155:8453": { [COIN]: { decimals: 18, usd: -3 } } }), null);
});

test("a claim and its gas charge to the fee wallet is recognized with no Relay call", () => {
  assert.deepEqual(recognize([claim, transfer(USDC, FEES, usd("1.5"))]), { spend: { cents: 150n, unbounded: false } });
  assert.deepEqual(recognize([claim, transfer(USDC, FEES, usd("2"))]), { spend: { cents: 200n, unbounded: false } });
});

test("a claim with a gas charge above 2 dollars, to a stranger, or with nothing claimed is refused", () => {
  assert.equal(recognize([claim, transfer(USDC, FEES, usd("2.01"))]), null);
  assert.equal(recognize([claim, transfer(USDC, "0x6666666666666666666666666666666666666666", usd("1"))]), null);
  // Nothing claimed: the same gas charge alone is not a trade.
  assert.equal(recognize([transfer(USDC, FEES, usd("1"))]), null);
  // Only a claim and no paying call.
  assert.equal(recognize([claim]), null);
});

test("a claim then a Relay deposit of a priced coin is recognized, counted at the policy price", () => {
  const calls = [claim, approve(COIN, PROXY, 10n ** 18n), multicall(COIN, 10n ** 18n)];
  assert.deepEqual(recognize(calls, pricedPolicy), { spend: { cents: 200_000n, unbounded: false } });
  // The same batch without a claim in front is also valued from the price.
  assert.deepEqual(recognize(calls.slice(1), pricedPolicy), { spend: { cents: 200_000n, unbounded: false } });
});

test("a non-dollar coin with no price is not recognized", () => {
  const calls = [claim, approve(COIN, PROXY, 10n ** 18n), multicall(COIN, 10n ** 18n)];
  assert.equal(recognize(calls, policy), null);
});
