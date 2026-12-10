import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, maxUint160, maxUint256, parseAbi, parseUnits } from "viem";

const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k), clear: () => data.clear(),
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
};
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { localStorage }), localStorage });

const { requestDollarSpend, evmCallSpend } = await import("../src/trade-spend");
const approvals = await import("../src/approvals");
const { KNOWN_EVM_TOKENS } = await import("../src/chain-data.generated");
const { PERMIT2 } = await import("../src/chains");

const BASE = 8453;
const tokens = (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string; decimals: number }[]>)["eip155:8453"]!;
const usdc = tokens.find(t => t.symbol === "USDC")!;
assert.equal(usdc.decimals, 6);
const USDC = usdc.address;
const OTHER = tokens.find(t => !["USDC", "USDT", "USDG"].includes(t.symbol))!.address;
const SPENDER = "0x1111111111111111111111111111111111111111";
const ERC20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function approve(address spender, uint256 amount) returns (bool)"]);
const P2 = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);
const transfer = (amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [SPENDER, amount] });
const approve = (amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "approve", args: [SPENDER, amount] });
const usd = (v: string) => parseUnits(v, 6);
const wallet = { solana: "SoLSigner1111111111111111111111111111111111" };

test("evmCallSpend: transfer rounds up to cents", () => {
  assert.deepEqual(evmCallSpend(BASE, USDC, transfer(usd("12.345678"))), { cents: 1235n, unbounded: false });
});
test("evmCallSpend: approve counts, maxUint256 is unbounded", () => {
  assert.deepEqual(evmCallSpend(BASE, USDC, approve(usd("5"))), { cents: 500n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, USDC, approve(maxUint256)), { cents: 0n, unbounded: true });
});
test("evmCallSpend: non-dollar token and garbage count nothing", () => {
  assert.deepEqual(evmCallSpend(BASE, OTHER, transfer(10n ** 18n)), { cents: 0n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, OTHER, approve(maxUint256)), { cents: 0n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, USDC, "0xdeadbeef00112233"), { cents: 0n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, USDC, "not hex"), { cents: 0n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, USDC, null), { cents: 0n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, null, transfer(1n)), { cents: 0n, unbounded: false });
});
test("evmCallSpend: Permit2 approve counts, maxUint160 is unbounded", () => {
  const p2 = (amount: bigint, token = USDC) => encodeFunctionData({ abi: P2, functionName: "approve", args: [token as `0x${string}`, SPENDER, amount, 1_900_000_000] });
  assert.deepEqual(evmCallSpend(BASE, PERMIT2, p2(usd("7.5"))), { cents: 750n, unbounded: false });
  assert.deepEqual(evmCallSpend(BASE, PERMIT2, p2(maxUint160)), { cents: 0n, unbounded: true });
  assert.deepEqual(evmCallSpend(BASE, PERMIT2, p2(maxUint160, OTHER)), { cents: 0n, unbounded: false });
});

test("requestDollarSpend: signTransaction with USDC transfer", () => {
  const r = requestDollarSpend("evm.signTransaction", { transaction: { chainId: BASE, to: USDC, data: transfer(usd("3")) } }, wallet);
  assert.deepEqual(r, { cents: 300n, unbounded: false });
  const hex = requestDollarSpend("evm.signTransaction", { transaction: { chainId: "0x2105", to: USDC, data: transfer(usd("3")) } }, wallet);
  assert.deepEqual(hex, { cents: 300n, unbounded: false });
});
test("requestDollarSpend: SignedBatchedCall sums the dollar calls", () => {
  const typed = {
    domain: { chainId: BASE, verifyingContract: SPENDER }, primaryType: "SignedBatchedCall",
    message: { batchedCall: { calls: [
      { to: USDC, data: approve(usd("10")) },
      { to: OTHER, data: transfer(10n ** 20n) },
      { to: USDC, data: transfer(usd("2")) },
    ] } },
  };
  assert.deepEqual(requestDollarSpend("evm.signTypedData", typed, wallet), { cents: 1200n, unbounded: false });
});
test("requestDollarSpend: EIP-2612 Permit", () => {
  const permit = (value: unknown) => ({ domain: { chainId: BASE, verifyingContract: USDC }, primaryType: "Permit", message: { owner: SPENDER, spender: SPENDER, value, nonce: 0, deadline: 1_900_000_000 } });
  assert.deepEqual(requestDollarSpend("evm.signTypedData", permit(usd("25").toString()), wallet), { cents: 2500n, unbounded: false });
  assert.deepEqual(requestDollarSpend("evm.signTypedData", permit(maxUint256.toString()), wallet), { cents: 0n, unbounded: true });
  assert.deepEqual(requestDollarSpend("evm.signTypedData", { ...permit("5"), domain: { chainId: BASE, verifyingContract: OTHER } }, wallet), { cents: 0n, unbounded: false });
});
test("requestDollarSpend: messages, other methods and non-transaction Solana bytes count nothing", () => {
  const none = { cents: 0n, unbounded: false };
  assert.deepEqual(requestDollarSpend("evm.signMessage", { message: "hello" }, wallet), none);
  assert.deepEqual(requestDollarSpend("solana.signBytes", { bytes: new TextEncoder().encode("sign in to maxxing") }, wallet), none);
  assert.deepEqual(requestDollarSpend("solana.signBytes", { bytes: "nope" }, wallet), none);
  assert.deepEqual(requestDollarSpend("evm.signTypedData", null, wallet), none);
  assert.deepEqual(requestDollarSpend("anything.else", undefined, wallet), none);
});

// ── approvals one-tap ──
// ── daily cap and "Ask me before every trade" ──
const NOW = 1_800_000_000_000, H = 3_600_000, DAY = 24 * H;
const reset = () => data.clear();

test("trades: under the cap counts, over the cap counts nothing and asks", () => {
  reset();
  assert.equal(approvals.useTradeAllowance("w", 30_000n, 500, NOW), true);
  assert.equal(approvals.useTradeAllowance("w", 20_000n, 500, NOW + 1), true);
  assert.equal(approvals.tradeSpentCents("w", NOW + 1), 50_000n);
  assert.equal(approvals.useTradeAllowance("w", 1n, 500, NOW + 2), false);
  assert.equal(approvals.tradeSpentCents("w", NOW + 2), 50_000n);
  assert.equal(approvals.useTradeAllowance("w", -1n, 500, NOW + 2), false);
  // The cap is MAXXING's: a higher one lets the next trade through.
  assert.equal(approvals.useTradeAllowance("w", 1n, 501, NOW + 3), true);
});
test("trades: spend older than 24 hours drops out; zero is free", () => {
  reset();
  assert.equal(approvals.useTradeAllowance("w", 10_000n, 100, NOW), true);
  assert.equal(approvals.useTradeAllowance("w", 1n, 100, NOW + DAY - 1), false);
  assert.equal(approvals.useTradeAllowance("w", 0n, 100, NOW + DAY - 1), true);
  assert.equal(approvals.tradeSpentCents("w", NOW + DAY), 0n);
  assert.equal(approvals.useTradeAllowance("w", 10_000n, 100, NOW + DAY), true);
});
test("trades: Ask me before every trade turns every trade into a screen; forgetWallet removes the choice and spend", () => {
  reset();
  assert.equal(approvals.askBeforeTrades("w"), false);
  approvals.setAskBeforeTrades("w", true);
  assert.equal(approvals.askBeforeTrades("w"), true);
  assert.equal(approvals.useTradeAllowance("w", 0n, 500, NOW), false);
  assert.equal(approvals.askBeforeTrades("other"), false);
  approvals.setAskBeforeTrades("w", false);
  assert.equal(approvals.useTradeAllowance("w", 100n, 500, NOW), true);
  approvals.forgetWallet("w");
  assert.equal(approvals.tradeSpentCents("w", NOW), 0n);
  assert.equal(approvals.askBeforeTrades(null), false);
});
