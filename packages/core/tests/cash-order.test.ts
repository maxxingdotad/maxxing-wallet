import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeAbiParameters, encodeFunctionData, maxUint256, parseAbi, parseUnits, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k), clear: () => data.clear(),
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
};
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { localStorage }), localStorage });

const { cashOrderReview, checkCashOrderBatch } = await import("../src/cash-order");
const { ALLOWED_DELEGATE } = await import("../src/signing");
const { KNOWN_EVM_TOKENS } = await import("../src/chain-data.generated");

// Robinhood Chain: the chain the owner launched on, paid in USDG.
const CHAIN = 4663;
const usdg = (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string; decimals: number }[]>)[`eip155:${CHAIN}`]!.find(t => t.symbol === "USDG")!;
const CASH = usdg.address;
const OTHER_TOKEN = (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string }[]>)[`eip155:${CHAIN}`]!.find(t => t.symbol !== "USDG")!.address;
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const wallet = { evm: account.address, solana: "SoLSigner1111111111111111111111111111111111" };
const ORIGIN = "https://maxxing.ad";
const ROUTER = "0xF39717b1546d595876aDE707e71dc725F8999cDc";
const PROXY = "0x5567954cD026CEbFE486062cb75848e0f1c12E58";
const PAYBACK_WALLET = "0xc4b6d146585bf888f9b41ec3bd40694627f3e9be";
const NOW = 1_796_870_000;

const ERC20 = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transferFrom(address from, address to, uint256 amount) returns (bool)",
]);
const PROXY_ABI = parseAbi(["function transferAndMulticall(address[] tokens, uint256[] amounts, bytes calls, address refundTo)"]);
const usd = (v: string) => parseUnits(v, usdg.decimals);

const order = (over: Record<string, unknown> = {}) => ({
  domain: { name: "MAXXING Router", version: "1", chainId: CHAIN, verifyingContract: ROUTER },
  types: { LaunchOrder: [
    { name: "creator", type: "address" }, { name: "configHash", type: "bytes32" }, { name: "amountIn", type: "uint256" },
    { name: "minTokensOut", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "referrer", type: "address" },
  ] },
  primaryType: "LaunchOrder" as const,
  message: { creator: account.address, configHash: `0x${"25".repeat(32)}`, amountIn: "675524572463000", minTokensOut: "1", deadline: String(NOW + 600), nonce: "0", referrer: "0x0000000000000000000000000000000000000000", ...over },
});
const summary = (over: Record<string, unknown> = {}) => ({
  kind: "launch", token: { name: "Test Token", symbol: "TEST" },
  buy: { amountRaw: "675524572463000", decimals: 18, symbol: "ETH", usd: 1 },
  payChainId: CHAIN, cash: CASH, cashUsd: 1.06, cashMaxUsd: 1.67,
  networkFee: { recipient: PAYBACK_WALLET, maxUsd: 2 }, upgrade: true, ...over,
});

/** The order signed for real, and the ticket the payment step is held to. */
async function approved(o = order(), s: Record<string, unknown> = summary()) {
  const { view, ticket } = cashOrderReview(o, s, ORIGIN, wallet, NOW);
  const signature = await account.signTypedData(o as never);
  return { view, ticket: { ...ticket, orderSignature: signature }, signature };
}

/** A payment batch shaped like Relay's same-chain launch: approve Cash to the proxy, the proxy's call carrying the router call, the fee. */
function batch(signature: Hex, edit: { approve?: bigint; fee?: bigint | null; feeTo?: string; extra?: { to: string; data: string; value?: string }[]; carry?: boolean; chainId?: number; owner?: string; value?: string } = {}) {
  const routerCall = encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [ROUTER, edit.carry === false ? "0x1234" : signature]);
  const calls = [
    { to: CASH, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [PROXY as Hex, edit.approve ?? usd("1.06")] }) },
    { to: PROXY, value: edit.value ?? "0", data: encodeFunctionData({ abi: PROXY_ABI, functionName: "transferAndMulticall", args: [[CASH as Hex], [edit.approve ?? usd("1.06")], routerCall, account.address] }) },
    ...(edit.fee === null ? [] : [{ to: CASH, value: "0", data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [(edit.feeTo ?? PAYBACK_WALLET) as Hex, edit.fee ?? usd("0.0274")] }) }]),
    ...(edit.extra ?? []),
  ];
  return {
    domain: { name: "Calibur", version: "1.0.0", chainId: edit.chainId ?? CHAIN, verifyingContract: edit.owner ?? account.address },
    primaryType: "SignedBatchedCall",
    types: {},
    message: { batchedCall: { calls, revertOnFailure: true }, nonce: "0", keyHash: `0x${"0".repeat(64)}`, executor: "0x0000000000000000000000000000000000000000", deadline: String(NOW + 300) },
  };
}
const delegation = { address: ALLOWED_DELEGATE, chainId: CHAIN, nonce: 0 };

test("one screen says the whole launch in plain words, with the raw order folded under Details", async () => {
  const { view } = await approved();
  assert.equal(view.title, "Launch TEST on Robinhood Chain");
  const rows = Object.fromEntries(view.rows);
  assert.equal(rows["Token"], "Test Token (TEST)");
  assert.equal(rows["Network"], "Robinhood Chain");
  assert.equal(rows["First buy"], "0.0006755 ETH (about $1.00)");
  assert.equal(rows["From your Cash"], "About $1.06, at most $1.67");
  assert.equal(rows["Network fee"], "Paid back in Cash, at most $2.00");
  assert.match(rows["Fee goes to"]!, /^MAXXING's fee wallet 0xc4b6/i);
  assert.equal(rows["Account upgrade"], "Once: gas-free trading (Calibur, by Relay)");
  assert.ok(view.actions.some(line => /upgraded once/.test(line)));
  // No wei, unix times or hashes on the face of it: those are under Details.
  assert.ok(!view.rows.some(([, value]) => /675524572463000|1796870600|0x2525/.test(value)));
  const details = Object.fromEntries(view.details ?? []);
  assert.equal(details["amountIn"], "675524572463000");
  assert.equal(details["Delegates to (Relay)"], ALLOWED_DELEGATE);
});

test("an account already upgraded, a launch with no first buy and no fee say only what applies", () => {
  const { view } = cashOrderReview(order({ amountIn: "0", minTokensOut: "0" }), summary({ buy: null, upgrade: false, networkFee: null, cashUsd: null, cashMaxUsd: 0.15 }), ORIGIN, wallet, NOW);
  const rows = Object.fromEntries(view.rows);
  assert.equal(rows["First buy"], undefined);
  assert.equal(rows["Account upgrade"], undefined);
  assert.equal(rows["Network fee"], undefined);
  assert.equal(rows["From your Cash"], "At most $0.15");
  assert.ok(!view.actions.some(line => /upgraded/.test(line)));
});

test("a summary the order contradicts is refused before anything is shown", () => {
  assert.throws(() => cashOrderReview(order(), summary({ buy: { amountRaw: "1", decimals: 18, symbol: "ETH", usd: 1 } }), ORIGIN, wallet, NOW), /CASH_ORDER_BUY_MISMATCH/);
  assert.throws(() => cashOrderReview(order({ creator: PAYBACK_WALLET }), summary(), ORIGIN, wallet, NOW), /CASH_ORDER_NOT_YOURS/);
  assert.throws(() => cashOrderReview(order({ deadline: String(NOW - 1) }), summary(), ORIGIN, wallet, NOW), /CASH_ORDER_EXPIRED/);
  // The Cash limit is counted in a dollar coin the wallet itself lists, never in a token the site names.
  assert.throws(() => cashOrderReview(order(), summary({ cash: OTHER_TOKEN }), ORIGIN, wallet, NOW), /CASH_ORDER_CASH_UNKNOWN/);
  assert.throws(() => cashOrderReview(order(), summary({ cashUsd: 2, cashMaxUsd: 1 }), ORIGIN, wallet, NOW), /CASH_ORDER_SUMMARY_INVALID/);
  assert.throws(() => cashOrderReview(order(), summary({ networkFee: { recipient: PAYBACK_WALLET, maxUsd: 50 } }), ORIGIN, wallet, NOW), /CASH_ORDER_SUMMARY_INVALID/);
  assert.throws(() => cashOrderReview({ ...order(), primaryType: "Permit" }, summary(), ORIGIN, wallet, NOW), /CASH_ORDER_INVALID/);
});

test("the payment that matches the screen passes, with or without the first upgrade", async () => {
  const { ticket, signature } = await approved();
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, batch(signature), delegation, NOW));
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, batch(signature), null, NOW));
  // Exactly at the limits still passes.
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, batch(signature, { approve: usd("1.67"), fee: usd("2") }), null, NOW));
  // No fee at all is fine too.
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, batch(signature, { fee: null }), null, NOW));
});

test("a payment that takes more Cash, or a bigger fee, than shown is refused", async () => {
  const { ticket, signature } = await approved();
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { approve: usd("1.68") }), null, NOW), /CASH_ORDER_BATCH_OVER_LIMIT/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { approve: maxUint256 }), null, NOW), /CASH_ORDER_BATCH_UNLIMITED/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { fee: usd("2.01") }), null, NOW), /CASH_ORDER_BATCH_TRANSFER_OVER_LIMIT/);
  // A second approval adds up: splitting the amount doesn't get past the limit.
  const second = { to: CASH, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [PROXY, usd("1")] }) };
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { extra: [second] }), null, NOW), /CASH_ORDER_BATCH_OVER_LIMIT/);
});

test("Cash sent anywhere but the fee wallet shown, or any other token moved, is refused", async () => {
  const { ticket, signature } = await approved();
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { feeTo: PROXY }), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
  const twice = { to: CASH, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [PAYBACK_WALLET, 1n] }) };
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { extra: [twice] }), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
  const otherToken = { to: OTHER_TOKEN, data: encodeFunctionData({ abi: ERC20, functionName: "approve", args: [PROXY, 1n] }) };
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { extra: [otherToken] }), null, NOW), /CASH_ORDER_BATCH_TOKEN_CALL/);
  const pull = { to: CASH, data: encodeFunctionData({ abi: ERC20, functionName: "transferFrom", args: [account.address, PROXY, 1n] }) };
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { extra: [pull] }), null, NOW), /CASH_ORDER_BATCH_CASH_CALL/);
  // With no fee on the screen, no Cash transfer at all.
  const noFee = await approved(order(), summary({ networkFee: null }));
  assert.throws(() => checkCashOrderBatch(noFee.ticket, batch(noFee.signature), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
});

test("a payment for some other launch, chain or account, or one sending coin, is refused", async () => {
  const { ticket, signature } = await approved();
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { carry: false }), null, NOW), /CASH_ORDER_BATCH_NOT_THIS_ORDER/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { chainId: 8453 }), null, NOW), /CASH_ORDER_BATCH_CHAIN/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { owner: PAYBACK_WALLET }), null, NOW), /CASH_ORDER_BATCH_ACCOUNT/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { value: "1" }), null, NOW), /CASH_ORDER_BATCH_SENDS_COIN/);
  const loose = batch(signature);
  loose.message.batchedCall.revertOnFailure = false;
  assert.throws(() => checkCashOrderBatch(ticket, loose, null, NOW), /CASH_ORDER_BATCH_INVALID/);
  // Cash on another chain: Relay carries the order across, so the payment there needn't hold it; the limits still apply.
  const away = await approved(order(), summary({ payChainId: 8453, cash: (KNOWN_EVM_TOKENS as Record<string, { address: string; symbol: string }[]>)["eip155:8453"]!.find(t => t.symbol === "USDC")!.address, networkFee: null }));
  assert.equal(away.ticket.sameChain, false);
});

test("an upgrade the screen didn't show, or to any other contract, is refused; so is a late or unsigned ticket", async () => {
  const ready = await approved(order(), summary({ upgrade: false }));
  assert.throws(() => checkCashOrderBatch(ready.ticket, batch(ready.signature), delegation, NOW), /CASH_ORDER_UPGRADE_NOT_SHOWN/);
  const { ticket, signature } = await approved();
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature), { ...delegation, address: PAYBACK_WALLET }, NOW), /RELAY_AUTHORIZATION_DELEGATE/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature), { ...delegation, chainId: 1 }, NOW), /RELAY_AUTHORIZATION_DELEGATE/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature), null, ticket.expiresAt), /CASH_ORDER_TICKET_EXPIRED/);
  assert.throws(() => checkCashOrderBatch({ ...ticket, orderSignature: undefined }, batch(signature), null, NOW), /CASH_ORDER_NOT_SIGNED/);
});

// ---- Buys ---------------------------------------------------------------------------------------------------------------------

const TOKEN = "0x1234567890AbcdEF1234567890aBcdef12345678";
const INVITER = "0x9999999999999999999999999999999999999999";
const buyOrder = (over: Record<string, unknown> = {}) => ({
  domain: { name: "MAXXING Router", version: "1", chainId: CHAIN, verifyingContract: ROUTER },
  types: { BuyOrder: [
    { name: "trader", type: "address" }, { name: "token", type: "address" }, { name: "amountIn", type: "uint256" },
    { name: "minTokensOut", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "referrer", type: "address" },
  ] },
  primaryType: "BuyOrder" as const,
  message: { trader: account.address, token: TOKEN, amountIn: "6755245724630000", minTokensOut: "12000000000000000000000", deadline: String(NOW + 600), nonce: "3", referrer: INVITER, ...over },
});
const buySummary = (over: Record<string, unknown> = {}) => ({
  kind: "buy", token: { name: "Test Token", symbol: "TEST", address: TOKEN, decimals: 18 },
  buy: { amountRaw: "6755245724630000", decimals: 18, symbol: "ETH", usd: 10 }, expectedOutRaw: "12345000000000000000000",
  payChainId: CHAIN, cash: CASH, cashUsd: 10.02, cashMaxUsd: 11.1,
  shares: [{ role: "REFERRAL", recipient: INVITER, amountRaw: usd("0.05").toString() }],
  networkFee: { recipient: PAYBACK_WALLET, maxUsd: 2 }, upgrade: false, ...over,
});
async function approvedBuy(o = buyOrder(), s: Record<string, unknown> = buySummary()) {
  const { view, ticket } = cashOrderReview(o, s, ORIGIN, wallet, NOW);
  const signature = await account.signTypedData(o as never);
  return { view, ticket: { ...ticket, orderSignature: signature }, signature };
}
const share = (to: string, amount: bigint) => ({ to: CASH, data: encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to as Hex, amount] }) });

test("a buy is one plain screen: what you get, what it costs, each fee share and the network fee", async () => {
  const { view, ticket } = await approvedBuy();
  assert.equal(view.title, "Buy TEST on Robinhood Chain");
  const rows = Object.fromEntries(view.rows);
  assert.equal(rows["You get"], "About 12,345 TEST, at least 12,000");
  assert.equal(rows["Buy size"], "0.006755 ETH (about $10.00)");
  assert.equal(rows["From your Cash"], "About $10.02, at most $11.10");
  assert.match(rows["Inviter's share"]!, /^\$0\.05 to 0x9999/);
  assert.equal(rows["Network fee"], "Paid back in Cash, at most $2.00");
  assert.equal(rows["Account upgrade"], undefined);
  // What the daily trade cap counts: the most the buy, the shares and the fee may take together.
  assert.equal(ticket.spendCents, 1110n + 5n + 200n);
});

test("a buy summary that contradicts the order is refused", () => {
  assert.throws(() => cashOrderReview(buyOrder({ token: INVITER }), buySummary(), ORIGIN, wallet, NOW), /CASH_ORDER_TOKEN_MISMATCH/);
  assert.throws(() => cashOrderReview(buyOrder({ trader: PAYBACK_WALLET }), buySummary(), ORIGIN, wallet, NOW), /CASH_ORDER_NOT_YOURS/);
  assert.throws(() => cashOrderReview(buyOrder({ amountIn: "1" }), buySummary(), ORIGIN, wallet, NOW), /CASH_ORDER_BUY_MISMATCH/);
  assert.throws(() => cashOrderReview(buyOrder(), buySummary({ buy: null }), ORIGIN, wallet, NOW), /CASH_ORDER_BUY_MISMATCH/);
  // A launch order can't pass as a buy, nor a buy as a launch.
  assert.throws(() => cashOrderReview(order(), buySummary(), ORIGIN, wallet, NOW), /CASH_ORDER_INVALID/);
  assert.throws(() => cashOrderReview(buyOrder(), summary(), ORIGIN, wallet, NOW), /CASH_ORDER_INVALID/);
});

test("a buy's payment with the shares and fee shown passes; any other Cash transfer, or more than shown, is refused", async () => {
  const { ticket, signature } = await approvedBuy();
  const pay = (extra: { to: string; data: string }[] = [], fee?: bigint | null) => batch(signature, { approve: usd("10.02"), fee, extra });
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, pay([share(INVITER, usd("0.05"))]), null, NOW));
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, pay([share(INVITER, usd("0.05"))], null), null, NOW));
  assert.throws(() => checkCashOrderBatch(ticket, pay([share(INVITER, usd("0.06"))]), null, NOW), /CASH_ORDER_BATCH_TRANSFER_OVER_LIMIT/);
  assert.throws(() => checkCashOrderBatch(ticket, pay([share(INVITER, usd("0.05")), share(INVITER, usd("0.05"))]), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
  assert.throws(() => checkCashOrderBatch(ticket, pay([share(PROXY, usd("0.05"))]), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { approve: usd("11.11") }), null, NOW), /CASH_ORDER_BATCH_OVER_LIMIT/);
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { carry: false }), null, NOW), /CASH_ORDER_BATCH_NOT_THIS_ORDER/);
  // An upgrade the buy screen didn't show is refused.
  assert.throws(() => checkCashOrderBatch(ticket, pay(), delegation, NOW), /CASH_ORDER_UPGRADE_NOT_SHOWN/);
});

test("MAXXING's fee and the gas payback to one wallet each use their own allowance", async () => {
  const { ticket, signature } = await approvedBuy(buyOrder(), buySummary({ shares: [{ role: "PLATFORM", recipient: PAYBACK_WALLET, amountRaw: usd("0.10").toString() }] }));
  // The gas payback (≤ $2) and the platform share ($0.10) both go to the fee wallet: both fit, each once.
  assert.doesNotThrow(() => checkCashOrderBatch(ticket, batch(signature, { approve: usd("10"), fee: usd("0.03"), extra: [share(PAYBACK_WALLET, usd("0.10"))] }), null, NOW));
  assert.throws(() => checkCashOrderBatch(ticket, batch(signature, { approve: usd("10"), fee: usd("0.03"), extra: [share(PAYBACK_WALLET, usd("0.10")), share(PAYBACK_WALLET, 1n)] }), null, NOW), /CASH_ORDER_BATCH_TRANSFER/);
});

test("with no screen, the site's stated fees must go where MAXXING's policy says, within its highest rate", async () => {
  const { cashOrderFeesFit } = await import("../src/cash-order");
  const INVITER = "0x00000000000000000000000000000000000000a7", STRANGER = "0x00000000000000000000000000000000000000b9";
  const fits = (over: Record<string, unknown>, feeWallets = [PAYBACK_WALLET]) => cashOrderFeesFit(cashOrderReview(order(), summary(over), ORIGIN, wallet, NOW).ticket, feeWallets);
  assert.equal(fits({}), true, "the network fee to MAXXING's fee wallet");
  assert.equal(fits({}, [STRANGER]), false, "a network fee to anyone else shows the screen");
  assert.equal(fits({ networkFee: { recipient: PAYBACK_WALLET, maxUsd: 3 } }), false, "a network fee above $2 shows the screen");
  assert.equal(fits({ shares: [{ role: "REFERRAL", recipient: INVITER, amountRaw: usd("0.05").toString() }] }), true, "a small inviter's share");
  assert.equal(fits({ shares: [{ role: "PLATFORM", recipient: STRANGER, amountRaw: usd("0.05").toString() }] }), false, "MAXXING's fee to someone else");
  assert.equal(fits({ shares: [{ role: "REFERRAL", recipient: STRANGER, amountRaw: usd("1").toString() }] }), false, "shares above the highest fee rate");
  assert.equal(fits({ shares: [{ role: "GIFT", recipient: STRANGER, amountRaw: "1" }] }), false, "a share of no known kind");
});
