import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, maxUint256, parseAbi, parseUnits } from "viem";
import { isMaxxingRouter, parseTradePolicy, recognizeTrade } from "../src/trade-autosign";
import { ALLOWED_DELEGATE } from "../src/signing";
import { KNOWN_EVM_TOKENS } from "../src/chain-data.generated";

const BASE = 8453;
const USDC = (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string }[]>)["eip155:8453"]!.find(t => t.symbol === "USDC")!.address;
const WALLET = "0x1111111111111111111111111111111111111111";
const ROUTER = "0x2222222222222222222222222222222222222222";
const PROXY = "0x3333333333333333333333333333333333333333";
const DEPOSITORY = "0x4444444444444444444444444444444444444444";
const FEES = "0x5555555555555555555555555555555555555555";
const STRANGER = "0x6666666666666666666666666666666666666666";
const wallet = { evm: WALLET, solana: "SoLSigner1111111111111111111111111111111111" };
const policy = parseTradePolicy({ enabled: true, dailyCapUsd: 500, feeWallets: [FEES], networks: { "eip155:8453": { routers: [ROUTER], relay: [PROXY, DEPOSITORY] } } })!;

const ERC20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function approve(address spender, uint256 amount) returns (bool)"]);
const RELAY = parseAbi(["function transferAndMulticall(address[] tokens, uint256[] amounts, (address target, bool allowFailure, uint256 value, bytes callData)[] calls, address refundTo, address nftRecipient, bytes metadata) payable"]);
const usd = (v: string) => parseUnits(v, 6);
const approve = (spender: string, amount: bigint) => ({ to: USDC, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [spender as `0x${string}`, amount] }) });
const transfer = (to: string, amount: bigint) => ({ to: USDC, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to as `0x${string}`, amount] }) });
const multicall = { to: PROXY, value: "0", data: encodeFunctionData({ abi: RELAY, functionName: "transferAndMulticall", args: [[USDC as `0x${string}`], [usd("10")], [], WALLET, WALLET, "0x"] }) };
const batch = (calls: object[], account = WALLET, chainId = BASE) => ({ domain: { chainId, verifyingContract: account }, primaryType: "SignedBatchedCall", message: { batchedCall: { calls, revertOnFailure: true } } });
const order = (primaryType: string, field: string, signer = WALLET, router = ROUTER) => ({ domain: { name: "MAXXING Router", version: "1", chainId: BASE, verifyingContract: router }, primaryType, message: { [field]: signer, amountIn: "1" } });

test("the policy reads only its exact shape", () => {
  assert.equal(policy.dailyCapUsd, 500);
  assert.equal(isMaxxingRouter(policy, BASE, ROUTER.toUpperCase().replace("0X", "0x")), true);
  assert.equal(isMaxxingRouter(policy, 1, ROUTER), false);
  assert.equal(parseTradePolicy(null), null);
  assert.equal(parseTradePolicy({ enabled: "yes", dailyCapUsd: 1, networks: {} }), null);
  assert.equal(parseTradePolicy({ enabled: true, dailyCapUsd: -1, networks: {} }), null);
  assert.equal(parseTradePolicy({ enabled: true, dailyCapUsd: 1, networks: { base: { routers: [], relay: [] } } }), null);
  assert.equal(parseTradePolicy({ enabled: true, dailyCapUsd: 1, networks: { "eip155:8453": { routers: ["nope"], relay: [] } } }), null);
});

test("MAXXING Router orders for this wallet are trades", () => {
  assert.deepEqual(recognizeTrade("evm.signTypedData", order("BuyOrder", "trader"), wallet, policy), { spend: { cents: 0n, unbounded: false } });
  assert.ok(recognizeTrade("evm.signTypedData", order("LaunchOrder", "creator"), wallet, policy));
  assert.ok(recognizeTrade("evm.signTypedData", order("PveLaunchOrder", "creator"), wallet, policy));
  // Another contract, another signer, or an order type the router doesn't have: shows the screen.
  assert.equal(recognizeTrade("evm.signTypedData", order("BuyOrder", "trader", WALLET, STRANGER), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", order("BuyOrder", "trader", STRANGER), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", order("SellEverything", "trader"), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", order("BuyOrder", "creator"), wallet, policy), null);
});

test("a gas-free trade batch is a trade, with its Cash counted", () => {
  const typed = batch([approve(PROXY, usd("10")), multicall, transfer(FEES, usd("0.25"))]);
  assert.deepEqual(recognizeTrade("evm.signTypedData", typed, wallet, policy), { spend: { cents: 1025n, unbounded: false } });
  // The first time on a chain, with the reviewed upgrade on that chain.
  assert.ok(recognizeTrade("evm.signGaslessTrade", { batch: typed, authorization: { address: ALLOWED_DELEGATE, chainId: BASE, nonce: 0 } }, wallet, policy));
  assert.ok(recognizeTrade("evm.signGaslessTrade", { batch: typed, authorization: null }, wallet, policy));
  assert.equal(recognizeTrade("evm.signGaslessTrade", { batch: typed, authorization: { address: STRANGER, chainId: BASE, nonce: 0 } }, wallet, policy), null);
  assert.equal(recognizeTrade("evm.signGaslessTrade", { batch: typed, authorization: { address: ALLOWED_DELEGATE, chainId: 1, nonce: 0 } }, wallet, policy), null);
});

test("a send, a transfer to anyone else, an unlimited allowance or an unknown contract still shows the screen", () => {
  // A plain Cash send in a batch: no Relay call, and the recipient isn't MAXXING's fee wallet.
  assert.equal(recognizeTrade("evm.signTypedData", batch([transfer(STRANGER, usd("50"))]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([approve(PROXY, usd("10")), multicall, transfer(STRANGER, usd("1"))]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([approve(PROXY, maxUint256), multicall]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([approve(STRANGER, usd("10")), multicall]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([approve(PROXY, usd("10"))]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([{ ...multicall, value: "1" }]), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([{ to: STRANGER, value: "0", data: "0x12345678" }, multicall]), wallet, policy), null);
  // Someone else's account, or a chain the policy doesn't list.
  assert.equal(recognizeTrade("evm.signTypedData", batch([multicall], STRANGER), wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", batch([multicall], WALLET, 1), wallet, policy), null);
  // Messages and transactions are never trades here; nor is anything while admin's switch is off.
  assert.equal(recognizeTrade("evm.signMessage", { message: "hi" }, wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTransaction", { transaction: { to: ROUTER } }, wallet, policy), null);
  assert.equal(recognizeTrade("evm.signTypedData", order("BuyOrder", "trader"), wallet, { ...policy, enabled: false }), null);
  assert.equal(recognizeTrade("evm.signTypedData", order("BuyOrder", "trader"), wallet, null), null);
});
