import "fake-indexeddb/auto";
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeAbiParameters, encodeFunctionData, parseAbi, parseUnits, verifyTypedData, type Hex } from "viem";

// A browser-like window for the wallet: storage, events and cross-tab locks.
const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k), clear: () => data.clear(),
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
};
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { localStorage }), localStorage });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_: string, action: () => unknown) => action() } } });

const vault = await import("@maxxing/wallet-core/vault");
const signing = await import("@maxxing/wallet-core/signing");
const { setTradePolicySource } = await import("../src/trade-policy");
// No policy until a test sets one: every order shows its screen.
setTradePolicySource(async () => null);
const { signCashOrderWithConsent, signGaslessWithConsent, dropHeldOrders, USER_REJECTED } = await import("../src/consent");

const ORIGIN = "https://maxxing.ad", PIN = "246810", CHAIN = 4663;
/** USDG on Robinhood Chain, as the chain registry lists it. */
const CASH = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Hex;
const ROUTER = "0xF39717b1546d595876aDE707e71dc725F8999cDc", PROXY = "0x5567954cD026CEbFE486062cb75848e0f1c12E58" as Hex;
const PAYBACK_WALLET = "0xC4b6D146585BF888F9B41eC3bd40694627F3e9Be" as Hex;
const ERC20 = parseAbi(["function transfer(address to, uint256 amount) returns (bool)", "function approve(address spender, uint256 amount) returns (bool)"]);
const PROXY_ABI = parseAbi(["function transferAndMulticall(address[] tokens, uint256[] amounts, bytes calls, address refundTo)"]);
const usd = (v: string) => parseUnits(v, 6);
const sign = { typed: (t: unknown) => signing.evmSignTypedData(t as never), authorization: (a: unknown) => signing.evmSignAuthorization(a as never) };

const wallet = await vault.createPlatformWallet(PIN);
const deadline = Math.floor(Date.now() / 1000) + 600;
const order = {
  domain: { name: "MAXXING Router", version: "1", chainId: CHAIN, verifyingContract: ROUTER },
  types: { LaunchOrder: [
    { name: "creator", type: "address" }, { name: "configHash", type: "bytes32" }, { name: "amountIn", type: "uint256" },
    { name: "minTokensOut", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "referrer", type: "address" },
  ] },
  primaryType: "LaunchOrder",
  message: { creator: wallet.evm, configHash: `0x${"25".repeat(32)}`, amountIn: "675524572463000", minTokensOut: "1", deadline: String(deadline), nonce: "0", referrer: "0x0000000000000000000000000000000000000000" },
};
const summary = {
  kind: "launch", token: { name: "Test Token", symbol: "TEST" }, buy: { amountRaw: "675524572463000", decimals: 18, symbol: "ETH", usd: 1 },
  payChainId: CHAIN, cash: CASH, cashUsd: 1.06, cashMaxUsd: 1.67, networkFee: { recipient: PAYBACK_WALLET, maxUsd: 2 }, upgrade: true,
};
const CALIBUR_TYPES = {
  SignedBatchedCall: [{ name: "batchedCall", type: "BatchedCall" }, { name: "nonce", type: "uint256" }, { name: "keyHash", type: "bytes32" }, { name: "executor", type: "address" }, { name: "deadline", type: "uint256" }],
  BatchedCall: [{ name: "calls", type: "Call[]" }, { name: "revertOnFailure", type: "bool" }],
  Call: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }],
};
function batch(orderSignature: Hex, approve = usd("1.06")) {
  const routerCall = encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [ROUTER, orderSignature]);
  return {
    domain: { name: "Calibur", version: "1.0.0", chainId: CHAIN, verifyingContract: wallet.evm },
    types: CALIBUR_TYPES,
    primaryType: "SignedBatchedCall",
    message: {
      batchedCall: { revertOnFailure: true, calls: [
        { to: CASH, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [PROXY, approve] }) },
        { to: PROXY, value: "0", data: encodeFunctionData({ abi: PROXY_ABI, functionName: "transferAndMulticall", args: [[CASH], [approve], routerCall, wallet.evm as Hex] }) },
        { to: CASH, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [PAYBACK_WALLET, usd("0.03")] }) },
      ] },
      nonce: "0", keyHash: `0x${"0".repeat(64)}`, executor: "0x0000000000000000000000000000000000000000", deadline: String(deadline - 60),
    },
  };
}
const authorization = { address: signing.ALLOWED_DELEGATE, chainId: CHAIN, nonce: 0 };

/** A screen that records what it was shown and answers as told. */
function screen(answer: boolean) {
  const shown: { title: string; details?: unknown }[] = [];
  return { shown, ask: async (view: { title: string; details?: unknown }) => { shown.push(view); return answer; } };
}

test("a Cash launch is one screen and one Approve: the order and then the payment are both signed, the payment with no second screen", async () => {
  const launchScreen = screen(true);
  const { signature, ticket } = await signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", launchScreen.ask, t => signing.evmSignTypedData(t as never));
  assert.equal(launchScreen.shown.length, 1);
  assert.equal(launchScreen.shown[0]!.title, "Launch TEST on Robinhood Chain");
  assert.ok(Array.isArray(launchScreen.shown[0]!.details));
  assert.ok(await verifyTypedData({ address: wallet.evm as Hex, ...(order as any), signature }));

  const payment = batch(signature);
  const never = screen(true);
  const signed = await signGaslessWithConsent({ batch: payment, authorization, orderTicket: ticket }, ORIGIN, never.ask, sign);
  assert.equal(never.shown.length, 0, "no second screen");
  assert.ok(await verifyTypedData({ address: wallet.evm as Hex, ...(payment as any), signature: signed.signature }));
  assert.ok(signed.authorization, "the first upgrade is signed in the same step");

  // A ticket is used once.
  await assert.rejects(signGaslessWithConsent({ batch: payment, authorization: null, orderTicket: ticket }, ORIGIN, never.ask, sign), /CASH_ORDER_TICKET_UNKNOWN/);
});

test("a payment that differs from the launch screen is refused, never signed, and never falls back to a screen", async () => {
  const { signature, ticket } = await signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", screen(true).ask, t => signing.evmSignTypedData(t as never));
  const asked = screen(true);
  let signedAnything = false;
  const watch = { typed: async (t: unknown) => { signedAnything = true; return sign.typed(t); }, authorization: async (a: unknown) => { signedAnything = true; return sign.authorization(a); } };
  await assert.rejects(signGaslessWithConsent({ batch: batch(signature, usd("5")), authorization: null, orderTicket: ticket }, ORIGIN, asked.ask, watch), /CASH_ORDER_BATCH_OVER_LIMIT/);
  assert.equal(signedAnything, false);
  assert.equal(asked.shown.length, 0);
  // The refused ticket is spent: it can't be retried with a different batch.
  await assert.rejects(signGaslessWithConsent({ batch: batch(signature), authorization: null, orderTicket: ticket }, ORIGIN, asked.ask, watch), /CASH_ORDER_TICKET_UNKNOWN/);
});

test("only MAXXING's own app may ask, a declined screen signs nothing, and a ticket is bound to its site and is dropped on lock", async () => {
  await assert.rejects(signCashOrderWithConsent({ order, summary }, "https://partner.example", "partner", screen(true).ask, t => signing.evmSignTypedData(t as never)), /WALLET_METHOD_UNSUPPORTED/);
  await assert.rejects(signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", screen(false).ask, t => signing.evmSignTypedData(t as never)), (e: Error) => e.message === USER_REJECTED);

  const first = await signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", screen(true).ask, t => signing.evmSignTypedData(t as never));
  await assert.rejects(signGaslessWithConsent({ batch: batch(first.signature), authorization: null, orderTicket: first.ticket }, "https://other.example", screen(true).ask, sign), /WALLET_OPERATION_CANCELLED/);

  const second = await signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", screen(true).ask, t => signing.evmSignTypedData(t as never));
  dropHeldOrders();
  await assert.rejects(signGaslessWithConsent({ batch: batch(second.signature), authorization: null, orderTicket: second.ticket }, ORIGIN, screen(true).ask, sign), /CASH_ORDER_TICKET_UNKNOWN/);
});

test("a Cash buy or launch for MAXXING's router signs its order and payment with no screen, within the day's cap", async () => {
  const TOKEN = "0x1234567890AbcdEF1234567890aBcdef12345678";
  const buyOrder = {
    domain: order.domain,
    types: { BuyOrder: [
      { name: "trader", type: "address" }, { name: "token", type: "address" }, { name: "amountIn", type: "uint256" },
      { name: "minTokensOut", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "referrer", type: "address" },
    ] },
    primaryType: "BuyOrder",
    message: { trader: wallet.evm, token: TOKEN, amountIn: "675524572463000", minTokensOut: "1", deadline: String(deadline), nonce: "1", referrer: "0x0000000000000000000000000000000000000000" },
  };
  const buySummary = { ...summary, kind: "buy", token: { name: "Test Token", symbol: "TEST", address: TOKEN, decimals: 18 } };
  setTradePolicySource(async () => ({ enabled: true, dailyCapUsd: 10, feeWallets: [PAYBACK_WALLET], networks: { [`eip155:${CHAIN}`]: { routers: [ROUTER], relay: [PROXY] } } }));
  try {
    const none = screen(true);
    const { signature, ticket } = await signCashOrderWithConsent({ order: buyOrder, summary: buySummary }, ORIGIN, "maxxing", none.ask, t => signing.evmSignTypedData(t as never));
    assert.equal(none.shown.length, 0, "no screen for the order, its first upgrade included");
    await signGaslessWithConsent({ batch: batch(signature), authorization, orderTicket: ticket }, ORIGIN, none.ask, sign);
    assert.equal(none.shown.length, 0, "no screen for the payment");
    await signCashOrderWithConsent({ order, summary }, ORIGIN, "maxxing", none.ask, t => signing.evmSignTypedData(t as never));
    assert.equal(none.shown.length, 0, "a launch too: the site shows its own confirmation first");

    // Another contract dressed as the router asks; so does a buy past the day's cap ($10 here, each order may take up to ~$3.70).
    const fake = screen(true);
    await signCashOrderWithConsent({ order: { ...buyOrder, domain: { ...order.domain, verifyingContract: "0x1111111111111111111111111111111111111111" } }, summary: buySummary }, ORIGIN, "maxxing", fake.ask, t => signing.evmSignTypedData(t as never));
    assert.equal(fake.shown.length, 1, "an order for another contract shows the screen");
    const capped = screen(true);
    for (let i = 0; i < 3; i++) await signCashOrderWithConsent({ order: buyOrder, summary: buySummary }, ORIGIN, "maxxing", capped.ask, t => signing.evmSignTypedData(t as never));
    assert.ok(capped.shown.length >= 1, "past the day's cap a buy shows the screen");
  } finally {
    setTradePolicySource(async () => null);
  }
});
