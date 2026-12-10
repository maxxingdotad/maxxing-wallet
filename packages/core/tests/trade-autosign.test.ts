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

// ---- Every call of a gas-free batch is bound to the trade (the same rules every MAXXING wallet uses) ----------------------------
const DEPOSIT = parseAbi([
  "function depositErc20(address depositor, address token, uint256 amount, bytes32 id)",
  "function depositErc20(address depositor, address token, bytes32 id)",
]);
const ORDER_ID = `0x${"4".repeat(64)}` as const;
const OTHER_TOKEN = "0x7777777777777777777777777777777777777777";
const on = (token: string, call: { to: string; value: string; data: string }) => ({ ...call, to: token });
const pull = (amount: bigint, token = USDC) => ({ to: PROXY, value: "0", data: encodeFunctionData({ abi: RELAY, functionName: "transferAndMulticall", args: [[token as `0x${string}`], [amount], [], WALLET, WALLET, "0x"] }) });
const deposit = (amount: bigint | null, depositor = WALLET, token = USDC) => ({
  to: DEPOSITORY, value: "0",
  data: amount === null
    ? encodeFunctionData({ abi: DEPOSIT, functionName: "depositErc20", args: [depositor as `0x${string}`, token as `0x${string}`, ORDER_ID] })
    : encodeFunctionData({ abi: DEPOSIT, functionName: "depositErc20", args: [depositor as `0x${string}`, token as `0x${string}`, amount, ORDER_ID] }),
});
const signs = (calls: object[]) => recognizeTrade("evm.signTypedData", batch(calls), wallet, policy);

test("a correct batch is still a trade, counting what Relay pulls and the fee", () => {
  assert.deepEqual(signs([approve(PROXY, usd("10")), pull(usd("10")), transfer(FEES, usd("0.25"))]), { spend: { cents: 1025n, unbounded: false } });
  assert.deepEqual(signs([approve(DEPOSITORY, usd("20")), deposit(usd("20"))]), { spend: { cents: 2000n, unbounded: false } });
  // The whole-allowance deposit takes exactly the allowance set just before it.
  assert.deepEqual(signs([approve(DEPOSITORY, usd("7")), deposit(null)]), { spend: { cents: 700n, unbounded: false } });
  // An allowance already in place: what Relay pulls still counts against the cap.
  assert.deepEqual(signs([pull(usd("10"))]), { spend: { cents: 1000n, unbounded: false } });
  // The gas charge-back to the fee wallet fits on a small trade.
  assert.ok(signs([approve(PROXY, usd("3")), pull(usd("3")), transfer(FEES, usd("1.5"))]));
});

test("an allowance of another token, to another spender, or larger than the trade shows the screen", () => {
  // Another token allowed beside the paid one, or a batch that pays a token that isn't a dollar coin.
  assert.equal(signs([on(OTHER_TOKEN, approve(PROXY, usd("10"))), approve(PROXY, usd("10")), pull(usd("10"))]), null);
  assert.equal(signs([on(OTHER_TOKEN, approve(PROXY, usd("10"))), pull(usd("10"), OTHER_TOKEN)]), null);
  assert.equal(signs([approve(PROXY, usd("10")), pull(usd("10"), OTHER_TOKEN)]), null);
  assert.equal(signs([approve(DEPOSITORY, usd("10")), deposit(usd("10"), WALLET, OTHER_TOKEN)]), null);
  // A spender that isn't one of Relay's contracts on that chain (the fee wallet, anyone).
  assert.equal(signs([approve(FEES, usd("10")), pull(usd("10"))]), null);
  assert.equal(signs([approve(STRANGER, usd("10")), pull(usd("10"))]), null);
  // More than the Relay calls pull, an allowance left beside a whole-allowance deposit, or one under a near-unlimited amount.
  assert.equal(signs([approve(PROXY, usd("11")), pull(usd("10"))]), null);
  assert.equal(signs([approve(PROXY, usd("10")), approve(PROXY, usd("10")), pull(usd("10"))]), null);
  assert.equal(signs([approve(PROXY, usd("5")), approve(DEPOSITORY, usd("5")), deposit(null)]), null);
  assert.equal(signs([approve(DEPOSITORY, 2n ** 160n - 1n), deposit(null)]), null);
  // A whole-allowance deposit with no allowance set in this batch: it would take whatever allowance was there before.
  assert.equal(signs([deposit(null)]), null);
  // A deposit for someone else.
  assert.equal(signs([approve(DEPOSITORY, usd("10")), deposit(usd("10"), STRANGER)]), null);
  // Bytes after the call it claims to be.
  const padded = approve(PROXY, usd("10"));
  assert.equal(signs([{ ...padded, data: `${padded.data}${"00".repeat(32)}` }, pull(usd("10"))]), null);
});

test("a transfer to anyone but the fee wallet, or a fee above MAXXING's highest rate, shows the screen", () => {
  assert.equal(signs([approve(PROXY, usd("10")), pull(usd("10")), transfer(STRANGER, usd("0.25"))]), null);
  assert.equal(signs([approve(PROXY, usd("10")), pull(usd("10")), transfer(PROXY, usd("0.25"))]), null);
  assert.equal(signs([approve(PROXY, usd("10")), pull(usd("10")), transfer(FEES, usd("5"))]), null);
  assert.equal(signs([approve(PROXY, usd("100")), pull(usd("100")), transfer(FEES, usd("14"))]), null);
  assert.ok(signs([approve(PROXY, usd("100")), pull(usd("100")), transfer(FEES, usd("12"))]));
  // The fee in another token than the one paid.
  assert.equal(signs([approve(PROXY, usd("10")), pull(usd("10")), on(OTHER_TOKEN, transfer(FEES, usd("0.25")))]), null);
});

test("a short permit from this wallet to MAXXING's router is a trade; any other permit shows the screen", () => {
  const TOKEN = "0x3333333333333333333333333333333333333333", OTHER = "0x4444444444444444444444444444444444444444";
  const now = Math.floor(Date.now() / 1000);
  const permit = (over: Record<string, unknown> = {}, domain: Record<string, unknown> = {}) => ({
    domain: { name: "TEST", version: "1", chainId: 8453, verifyingContract: TOKEN, ...domain }, primaryType: "Permit",
    message: { owner: WALLET, spender: ROUTER, value: "651655187721180516635704", nonce: "0", deadline: String(now + 600), ...over },
  });
  const sign = (typed: unknown) => recognizeTrade("evm.signTypedData", typed, wallet, policy);
  assert.deepEqual(sign(permit())?.spend, { cents: 0n, unbounded: false }, "selling a token moves no dollars");
  assert.equal(sign(permit({ spender: OTHER })), null, "a permit to anyone but the router");
  assert.equal(sign(permit({ owner: OTHER })), null, "someone else's permit");
  assert.equal(sign(permit({}, { chainId: 1 })), null, "a chain whose router the policy doesn't list");
  assert.equal(sign(permit({ value: (2n ** 160n).toString() })), null, "an unlimited permit");
  assert.equal(sign(permit({ deadline: String(now + 7 * 86400) })), null, "a permit that lasts for days");
  assert.equal(sign(permit({ deadline: String(now - 1) })), null, "an expired permit");
});
