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

const { requestDollarSpend, evmCallSpend } = await import("../src/one-tap-spend");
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
const KEY = "maxxing.walletOneTap.v2";
const NOW = 1_800_000_000_000, H = 3_600_000, DAY = 24 * H;
const reset = () => data.clear();

test("one-tap: limits constant and default", () => {
  assert.deepEqual([...approvals.ONE_TAP_LIMITS], [100, 500, 2000, 10000]);
  assert.equal(approvals.DEFAULT_ONE_TAP_LIMIT, 500);
  reset();
  approvals.setOneTap("w", true, "day", NOW);
  assert.equal(approvals.oneTapLimitUsd("w", NOW), 500);
  approvals.setOneTap("w", true, "day", NOW, 500);
  assert.equal(approvals.oneTapLimitUsd("w", NOW), 500);
  approvals.setOneTap("w", true, "week", NOW, 10_000);
  assert.equal(approvals.oneTapLimitUsd("w", NOW), 10_000);
  assert.equal(approvals.oneTapLimitUsd("other", NOW), null);
});
test("one-tap: invalid limit throws and changes nothing", () => {
  reset();
  assert.throws(() => approvals.setOneTap("w", true, "day", NOW, 999999 as never), /ONE_TAP_LIMIT_INVALID/);
  assert.equal(approvals.oneTapUntil("w", NOW), null);
  assert.equal(data.has(KEY), false);
});
test("one-tap: allowance within limit records, over limit records nothing", () => {
  reset();
  approvals.setOneTap("w", true, "week", NOW, 500);
  assert.equal(approvals.useOneTapAllowance("w", 30_000n, NOW), true);
  assert.equal(approvals.oneTapSpentCents("w", NOW), 30_000n);
  assert.equal(approvals.useOneTapAllowance("w", 20_000n, NOW + 1), true);
  assert.equal(approvals.oneTapSpentCents("w", NOW + 1), 50_000n);
  assert.equal(approvals.useOneTapAllowance("w", 1n, NOW + 2), false);
  assert.equal(approvals.oneTapSpentCents("w", NOW + 2), 50_000n);
  assert.equal(approvals.useOneTapAllowance("w", -1n, NOW + 2), false);
});
test("one-tap: single request over the limit is refused and nothing recorded", () => {
  reset();
  approvals.setOneTap("w", true, "day", NOW, 100);
  assert.equal(approvals.useOneTapAllowance("w", 10_001n, NOW), false);
  assert.equal(approvals.oneTapSpentCents("w", NOW), 0n);
});
test("one-tap: spend older than 24h drops out", () => {
  reset();
  approvals.setOneTap("w", true, "week", NOW, 100);
  assert.equal(approvals.useOneTapAllowance("w", 10_000n, NOW), true);
  assert.equal(approvals.useOneTapAllowance("w", 1n, NOW + DAY - 1), false);
  assert.equal(approvals.oneTapSpentCents("w", NOW + DAY - 1), 10_000n);
  assert.equal(approvals.oneTapSpentCents("w", NOW + DAY), 0n);
  assert.equal(approvals.useOneTapAllowance("w", 10_000n, NOW + DAY), true);
});
test("one-tap: zero cents allowed without recording", () => {
  reset();
  approvals.setOneTap("w", true, "day", NOW);
  assert.equal(approvals.useOneTapAllowance("w", 0n, NOW), true);
  assert.equal(approvals.oneTapSpentCents("w", NOW), 0n);
  const entry = JSON.parse(data.get(KEY)!).wallets.w;
  assert.deepEqual(entry.spent, []);
  // Off wallet: even zero is refused.
  assert.equal(approvals.useOneTapAllowance("nobody", 0n, NOW), false);
});
test("one-tap: off then on keeps the spend; forgetWallet removes it", () => {
  reset();
  approvals.setOneTap("w", true, "week", NOW, 500);
  approvals.useOneTapAllowance("w", 40_000n, NOW);
  approvals.setOneTap("w", false, "day", NOW + H);
  assert.equal(approvals.oneTapUntil("w", NOW + H), null);
  assert.equal(approvals.oneTapSpentCents("w", NOW + H), 0n);
  assert.deepEqual(JSON.parse(data.get(KEY)!).wallets.w.spent, [{ at: NOW, cents: "40000" }]);
  approvals.setOneTap("w", true, "day", NOW + 2 * H, 500);
  assert.equal(approvals.oneTapSpentCents("w", NOW + 2 * H), 40_000n);
  assert.equal(approvals.useOneTapAllowance("w", 10_001n, NOW + 2 * H), false);
  assert.equal(approvals.useOneTapAllowance("w", 10_000n, NOW + 2 * H), true);
  // Turned off, then on after 24h: spend is gone.
  approvals.setOneTap("w", false, "day", NOW + 3 * H);
  approvals.setOneTap("w", true, "day", NOW + 2 * DAY, 500);
  assert.equal(approvals.oneTapSpentCents("w", NOW + 2 * DAY), 0n);
  // forgetWallet drops it.
  approvals.useOneTapAllowance("w", 100n, NOW + 2 * DAY);
  approvals.setOneTap("w", false, "day", NOW + 2 * DAY + 1);
  assert.ok(JSON.parse(data.get(KEY)!).wallets.w);
  approvals.forgetWallet("w");
  assert.equal(JSON.parse(data.get(KEY)!).wallets.w, undefined);
  approvals.setOneTap("w", true, "day", NOW + 2 * DAY + 2, 500);
  assert.equal(approvals.oneTapSpentCents("w", NOW + 2 * DAY + 2), 0n);
});
test("one-tap: tampered record with an unlisted limit counts as off", () => {
  reset();
  approvals.setOneTap("w", true, "day", NOW);
  const saved = JSON.parse(data.get(KEY)!);
  saved.wallets.w.limitUsd = 999999;
  data.set(KEY, JSON.stringify(saved));
  assert.equal(approvals.oneTapUntil("w", NOW), null);
  assert.equal(approvals.oneTapLimitUsd("w", NOW), null);
  assert.equal(approvals.useOneTapAllowance("w", 1n, NOW), false);
  // Garbage storage is off too.
  data.set(KEY, "{not json");
  assert.equal(approvals.oneTapUntil("w", NOW), null);
});
test("one-tap: ends after until", () => {
  reset();
  approvals.setOneTap("w", true, "hour", NOW, 100);
  assert.equal(approvals.oneTapUntil("w", NOW), NOW + H);
  assert.equal(approvals.oneTapUntil("w", NOW + H - 1), NOW + H);
  assert.equal(approvals.oneTapUntil("w", NOW + H), null);
  assert.equal(approvals.oneTapEnabled("w", NOW + H), false);
  assert.equal(approvals.useOneTapAllowance("w", 1n, NOW + H), false);
  assert.equal(approvals.oneTapLimitUsd("w", NOW + H), null);
});
