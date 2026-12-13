import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { assertRelayBatch, claimStep, type RelayBatchCall, type RelayBatchExpectation } from "../src/relay-batch";

const WALLET = "0x1111111111111111111111111111111111111111" as Address;
const OTHER = "0x6666666666666666666666666666666666666666" as Address;
const TOKEN = "0x2222222222222222222222222222222222222222" as Address;
const PROXY = "0x3333333333333333333333333333333333333333" as Address;
const DEPOSITORY = "0x4444444444444444444444444444444444444444" as Address;
const LEDGER = "0x7777777777777777777777777777777777777777" as Address;
const MODULE = "0x8888888888888888888888888888888888888888" as Address;
const QUOTE = "0x9999999999999999999999999999999999999999" as Address;

const abi = parseAbi([
  "function claimQuote(address quote,address to)",
  "function claimQuotes(address[] quotes,address to)",
  "function claimAll(address to)",
  "function claim()",
  "function payCreator()",
  "function depositErc20(address depositor,address token,uint256 amount,bytes32 id)",
]);
const call = (to: Address, data: Hex, value = 0n): RelayBatchCall => ({ to, value, data });
const claimQuote = (to: Address) => call(LEDGER, encodeFunctionData({ abi, functionName: "claimQuote", args: [QUOTE, to] }));
const claimAll = (to: Address) => call(MODULE, encodeFunctionData({ abi, functionName: "claimAll", args: [to] }));
const deposit = call(DEPOSITORY, encodeFunctionData({ abi, functionName: "depositErc20", args: [WALLET, TOKEN, 5n, `0x${"00".repeat(32)}`] }));
const expectation = (extra: Partial<RelayBatchExpectation> = {}): RelayBatchExpectation => ({ token: TOKEN, amountRaw: "10", relayContracts: [PROXY, DEPOSITORY], transfers: [], ...extra });

test("claimStep accepts every claim call paying the wallet", () => {
  assert.deepEqual(claimStep(claimQuote(WALLET), WALLET), { kind: "claim", contract: LEDGER });
  assert.ok(claimStep(call(LEDGER, encodeFunctionData({ abi, functionName: "claimQuotes", args: [[QUOTE], WALLET] })), WALLET));
  assert.deepEqual(claimStep(claimAll(WALLET), WALLET), { kind: "claim", contract: MODULE });
  assert.ok(claimStep(call(MODULE, encodeFunctionData({ abi, functionName: "claim" })), WALLET));
  assert.ok(claimStep(call(MODULE, encodeFunctionData({ abi, functionName: "payCreator" })), WALLET));
});

test("claimStep refuses a payee that is not the wallet, trailing bytes and value", () => {
  assert.equal(claimStep(claimQuote(OTHER), WALLET), null);
  assert.equal(claimStep(claimAll(OTHER), WALLET), null);
  assert.equal(claimStep(call(LEDGER, encodeFunctionData({ abi, functionName: "claimQuotes", args: [[QUOTE], OTHER] })), WALLET), null);
  const good = claimAll(WALLET);
  assert.equal(claimStep({ ...good, data: `${good.data}00` as Hex }, WALLET), null);
  assert.equal(claimStep({ ...good, data: `${good.data}${"00".repeat(32)}` as Hex }, WALLET), null);
  assert.equal(claimStep({ ...good, value: 1n }, WALLET), null);
  assert.equal(claimStep(call(MODULE, "0x12345678"), WALLET), null);
});

test("assertRelayBatch accepts a leading claim before a deposit only when claims is set", () => {
  const calls = [claimAll(WALLET), deposit];
  const summary = assertRelayBatch(calls, WALLET, expectation({ claims: true }));
  assert.deepEqual(summary.steps.map(step => step.kind), ["claim", "deposit"]);
  assert.equal(summary.pulled, 5n);
  assert.throws(() => assertRelayBatch(calls, WALLET, expectation()), /RELAY_SIGN_REFUSED:BATCH_TARGET/);
  assert.throws(() => assertRelayBatch(calls, WALLET, expectation({ claims: false })), /BATCH_TARGET/);
});

test("assertRelayBatch accepts several leading claims", () => {
  const summary = assertRelayBatch([claimQuote(WALLET), claimAll(WALLET), deposit], WALLET, expectation({ claims: true }));
  assert.deepEqual(summary.steps.map(step => step.kind), ["claim", "claim", "deposit"]);
});

test("assertRelayBatch refuses a claim placed after another call", () => {
  assert.throws(() => assertRelayBatch([deposit, claimAll(WALLET)], WALLET, expectation({ claims: true })), /RELAY_SIGN_REFUSED:BATCH_TARGET/);
});

test("assertRelayBatch refuses a claim aimed at the paid token or a Relay contract", () => {
  const data = encodeFunctionData({ abi, functionName: "claimAll", args: [WALLET] });
  assert.throws(() => assertRelayBatch([call(TOKEN, data), deposit], WALLET, expectation({ claims: true })), /RELAY_SIGN_REFUSED:BATCH_TOKEN_CALL/);
  assert.throws(() => assertRelayBatch([call(PROXY, data), deposit], WALLET, expectation({ claims: true })), /RELAY_SIGN_REFUSED:BATCH_RELAY_CALL/);
});

test("assertRelayBatch refuses a claim paying someone else", () => {
  assert.throws(() => assertRelayBatch([claimAll(OTHER), deposit], WALLET, expectation({ claims: true })), /BATCH_TARGET/);
});
