import "fake-indexeddb/auto";
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { verifyMessage, verifyTypedData, parseTransaction } from "viem";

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
const { askBeforeTrades, setAskBeforeTrades, forgetWallet } = await import("@maxxing/wallet-core/approvals");
const { approvalView, signWithConsent, USER_REJECTED, SIGNING_METHODS } = await import("../src/consent");
const { setTradePolicySource } = await import("../src/trade-policy");
// No policy until a test sets one: every trade asks.
setTradePolicySource(async () => null);

const ORIGIN = "https://maxxing.ad", PIN = "246810";
const SIGNERS: Record<string, (p: any) => unknown> = {
  "evm.signMessage": p => signing.evmSignMessage(p), "evm.signTypedData": p => signing.evmSignTypedData(p),
  "evm.signTransaction": p => signing.evmSignTransaction(p), "evm.signAuthorization": p => signing.evmSignAuthorization(p),
  "solana.signBytes": p => signing.solanaSignBytes(p),
};
const TX = { chainId: 8453, to: "0x2222222222222222222222222222222222222222" as const, value: 10n ** 15n, gas: 21000n, maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1n, nonce: 0, type: "eip1559" as const };
const TYPED = { domain: { name: "Acme", chainId: 8453 }, types: { Login: [{ name: "nonce", type: "string" }] }, primaryType: "Login", message: { nonce: "x" } };

/** A screen that records what it was shown and answers as told. */
function screen(answer: boolean) {
  const shown: { title: string; site: string }[] = [];
  return { shown, ask: async (view: { title: string; site: string }) => { shown.push(view); return answer; } };
}
const run = (method: (typeof SIGNING_METHODS)[number], params: unknown, ask: (v: any) => Promise<boolean>) =>
  signWithConsent(method, params, ORIGIN, ask, p => SIGNERS[method]!(p));

test("by default every signature from maxxing.ad is shown first, and nothing is signed unless approved", async () => {
  const wallet = await vault.createPlatformWallet(PIN);
  assert.equal(askBeforeTrades(vault.activePlatformWalletId()), false, "a new wallet doesn't ask before trades, but nothing here is a trade");

  for (const [method, params] of [["evm.signMessage", { message: "hello" }], ["evm.signTypedData", TYPED], ["evm.signTransaction", { transaction: TX }],
    ["evm.signAuthorization", { address: signing.ALLOWED_DELEGATE, chainId: 8453, nonce: 0 }], ["solana.signBytes", { bytes: new TextEncoder().encode("hello") }]] as const) {
    const declined = screen(false);
    await assert.rejects(run(method, params, declined.ask), (e: Error & { code?: number }) => e.message === USER_REJECTED && e.code === 4001, `${method}: declined`);
    assert.equal(declined.shown.length, 1, `${method}: shown before anything is signed`);
    assert.equal(declined.shown[0]!.site, "maxxing.ad");
    const approved = screen(true);
    const signature = await run(method, params, approved.ask);
    assert.equal(approved.shown.length, 1);
    assert.ok(signature, `${method}: signed after approval`);
  }

  // What was approved is what was signed.
  const message = await run("evm.signMessage", { message: "hello" }, screen(true).ask) as `0x${string}`;
  assert.ok(await verifyMessage({ address: wallet.evm, message: "hello", signature: message }));
  const typed = await run("evm.signTypedData", TYPED, screen(true).ask) as `0x${string}`;
  assert.ok(await verifyTypedData({ address: wallet.evm, ...(TYPED as any), signature: typed }));
  const raw = await run("evm.signTransaction", { transaction: TX }, screen(true).ask) as `0x${string}`;
  const parsed = parseTransaction(raw);
  assert.equal(parsed.to, TX.to); assert.equal(parsed.value, TX.value); assert.equal(parsed.chainId, TX.chainId);
});

test("a request that can't be shown exactly is refused, and a locked wallet asks nothing", async () => {
  const asked = screen(true);
  await assert.rejects(run("evm.signTransaction", { transaction: { ...TX, value: "0x1" } }, asked.ask), /INVALID_TRANSACTION/);
  await assert.rejects(run("evm.signTransaction", { transaction: { ...TX, authorizationList: [] } }, asked.ask), /INVALID_TRANSACTION/);
  await assert.rejects(run("evm.signAuthorization", { address: "0x1111111111111111111111111111111111111111", chainId: 1, nonce: 0 }, asked.ask), /RELAY_AUTHORIZATION_DELEGATE/);
  assert.equal(asked.shown.length, 0, "nothing unshowable reaches the screen");
  await vault.signOutPlatformWallet();
  await assert.rejects(run("evm.signMessage", { message: "hi" }, asked.ask), /WALLET_LOCKED/);
  assert.equal(asked.shown.length, 0);
  await vault.unlockPlatformWallet(PIN);
});

// ── MAXXING trades sign with no screen ──
const ROUTER = "0x7777777777777777777777777777777777777777";
const PROXY = "0x3333333333333333333333333333333333333333";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const policy = (over: object = {}) => ({ enabled: true, dailyCapUsd: 100, feeWallets: [], networks: { "eip155:8453": { routers: [ROUTER], relay: [PROXY] } }, ...over });
const buyOrder = (trader: string, router = ROUTER) => ({
  domain: { name: "MAXXING Router", version: "1", chainId: 8453, verifyingContract: router },
  types: { BuyOrder: [{ name: "trader", type: "address" }, { name: "token", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "minTokensOut", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "referrer", type: "address" }] },
  primaryType: "BuyOrder",
  message: { trader, token: "0x9999999999999999999999999999999999999999", amountIn: "1000", minTokensOut: "1", deadline: "1900000000", nonce: "0", referrer: "0x0000000000000000000000000000000000000000" },
});
const fromHome = (method: (typeof SIGNING_METHODS)[number], params: unknown, ask: (v: any) => Promise<boolean>, appId = "maxxing") =>
  signWithConsent(method, params, ORIGIN, ask, p => SIGNERS[method]!(p), appId);

test("a MAXXING trade from maxxing.ad signs with no screen; Ask me before every trade, another app, or no policy shows it", async () => {
  const id = vault.activePlatformWalletId()!, wallet = vault.platformWalletPublic()!;
  setTradePolicySource(async () => policy());
  const silent = screen(false);
  const signature = await fromHome("evm.signTypedData", buyOrder(wallet.evm), silent.ask) as `0x${string}`;
  assert.equal(silent.shown.length, 0, "a MAXXING Router order for this wallet signs with no screen");
  assert.ok(await verifyTypedData({ address: wallet.evm, ...(buyOrder(wallet.evm) as any), signature }));

  // Not a trade: another contract's "BuyOrder", an order for someone else, a message, a plain send. Each shows the screen.
  for (const [method, params] of [["evm.signTypedData", buyOrder(wallet.evm, "0x1111111111111111111111111111111111111111")], ["evm.signTypedData", buyOrder("0x2222222222222222222222222222222222222222")],
    ["evm.signMessage", { message: "trade" }], ["evm.signTransaction", { transaction: TX }], ["evm.signAuthorization", { address: signing.ALLOWED_DELEGATE, chainId: 8453, nonce: 0 }]] as const) {
    const asked = screen(false);
    await assert.rejects(fromHome(method, params, asked.ask), (e: Error) => e.message === USER_REJECTED, `${method} asks`);
    assert.equal(asked.shown.length, 1, `${method}: shown`);
  }

  // Another first-party app's trade asks; so does every trade once the user chooses to be asked, until they choose otherwise.
  const other = screen(false);
  await assert.rejects(fromHome("evm.signTypedData", buyOrder(wallet.evm), other.ask, "maxxing-developers"));
  assert.equal(other.shown.length, 1);
  setAskBeforeTrades(id, true);
  const asking = screen(false);
  await assert.rejects(fromHome("evm.signTypedData", buyOrder(wallet.evm), asking.ask));
  assert.equal(asking.shown.length, 1, "Ask me before every trade shows every trade");
  setAskBeforeTrades(id, false);

  // Admin's switch off, or no policy at all (the API can't be read): every trade asks.
  for (const source of [async () => policy({ enabled: false }), async () => { throw new Error("offline"); }, async () => ({ nonsense: true })]) {
    setTradePolicySource(source);
    const asked = screen(false);
    await assert.rejects(fromHome("evm.signTypedData", buyOrder(wallet.evm), asked.ask));
    assert.equal(asked.shown.length, 1);
  }
});

test("a gas-free trade batch signs with no screen until the day's cap; past it, and for a send, it asks", async () => {
  const wallet = vault.platformWalletPublic()!;
  setTradePolicySource(async () => policy({ dailyCapUsd: 100 }));
  const { encodeFunctionData, parseAbi } = await import("viem");
  const erc20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"]);
  const relay = parseAbi(["function transferAndMulticall(address[] tokens, uint256[] amounts, (address target, bool allowFailure, uint256 value, bytes callData)[] calls, address refundTo, address nftRecipient, bytes metadata) payable"]);
  const batch = (calls: { to: string; data: string }[]) => ({
    domain: { name: "Calibur", version: "1.0.0", chainId: 8453, verifyingContract: wallet.evm, salt: `0x${"00".repeat(32)}` },
    types: { SignedBatchedCall: [{ name: "batchedCall", type: "BatchedCall" }, { name: "nonce", type: "uint256" }, { name: "keyHash", type: "bytes32" }, { name: "executor", type: "address" }, { name: "deadline", type: "uint256" }],
      BatchedCall: [{ name: "calls", type: "Call[]" }, { name: "revertOnFailure", type: "bool" }], Call: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "data", type: "bytes" }] },
    primaryType: "SignedBatchedCall",
    message: { batchedCall: { calls: calls.map(call => ({ ...call, value: "0" })), revertOnFailure: true }, nonce: "0", keyHash: `0x${"00".repeat(32)}`, executor: "0x0000000000000000000000000000000000000000", deadline: "0" },
  });
  const trade = (usd: bigint) => batch([
    { to: USDC, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [PROXY, usd * 1_000_000n] }) },
    { to: PROXY, data: encodeFunctionData({ abi: relay, functionName: "transferAndMulticall", args: [[USDC], [usd * 1_000_000n], [], wallet.evm, wallet.evm, "0x"] }) },
  ]);
  const quiet = screen(false);
  await fromHome("evm.signTypedData", trade(60n), quiet.ask);
  assert.equal(quiet.shown.length, 0, "$60 of a $100 cap: no screen");
  const over = screen(false);
  await assert.rejects(fromHome("evm.signTypedData", trade(50n), over.ask));
  assert.equal(over.shown.length, 1, "$60 + $50 passes the cap: the screen");
  // A Cash send to someone, even small, is never a trade.
  const send = screen(false);
  await assert.rejects(fromHome("evm.signTypedData", batch([{ to: USDC, data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: ["0x2222222222222222222222222222222222222222", 1_000_000n] }) }]), send.ask));
  assert.equal(send.shown.length, 1);
  // Removing a wallet drops its choice and spend.
  forgetWallet(vault.activePlatformWalletId()!);
});

test("approval screens say what each request is", () => {
  const wallet = { evm: "0x1111111111111111111111111111111111111111", solana: "11111111111111111111111111111111" };
  const signIn = ["maxxing.ad wants you to sign in with your Ethereum account:", wallet.evm, "", "Sign in to MAXXING.", "", "URI: https://maxxing.ad",
    "Version: 1", "Chain ID: 8453", "Nonce: abcdef123456", `Issued At: ${new Date().toISOString()}`].join("\n");
  assert.equal(approvalView("evm.signMessage", { message: signIn }, ORIGIN, wallet).view.title, "Sign in to maxxing.ad");
  const elsewhere = approvalView("evm.signMessage", { message: signIn.replace(/maxxing\.ad/g, "evil.example") }, ORIGIN, wallet).view;
  assert.equal(elsewhere.title, "Sign a message");
  assert.match(elsewhere.warnings[0]!, /different site/);
  assert.equal(approvalView("evm.signTransaction", { transaction: TX }, ORIGIN, wallet).view.title, "Send 0.001 ETH");
  assert.equal(approvalView("evm.signAuthorization", { address: signing.ALLOWED_DELEGATE, chainId: 8453, nonce: 0 }, ORIGIN, wallet).view.title, "Turn on gasless trading");
  const permit = approvalView("evm.signTypedData", { ...TYPED, primaryType: "Permit", types: { Permit: [{ name: "spender", type: "address" }] }, message: { spender: wallet.evm } }, ORIGIN, wallet).view;
  assert.equal(permit.title, "Approve a spending permission");
  assert.ok(permit.warnings.length);
});

test("the frame signs only through consent, and only the wallet's own screen changes Ask me before every trade", () => {
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(main, /isSigningMethod\(request\.method\) \? withConsent\(/, "every signing method goes through consent");
  assert.doesNotMatch(main, /setAskBeforeTrades|setTradePolicySource/, "no app request can change the choice or the policy");
  const screens = readFileSync(new URL("../src/ui/screens.tsx", import.meta.url), "utf8");
  assert.match(screens, /setAskBeforeTrades\(active\.id, event\.target\.checked\)/, "the wallet's own screen holds the switch");
  const consent = readFileSync(new URL("../src/consent.ts", import.meta.url), "utf8");
  assert.match(consent, /!trade\.spend\.unbounded && useTradeAllowance\(walletId, trade\.spend\.cents, policy\.dailyCapUsd\)/, "trades sign quietly only within the daily cap");
  // Private keys: only the wallet's own export screen shows them, after a warning, a tick and the password; no request can read them.
  assert.doesNotMatch(main, /revealPlatformPrivateKeys/, "no app request can read the private keys");
  const exportScreen = screens.slice(screens.indexOf("function ExportKeys"), screens.indexOf("function SecretKey"));
  assert.match(exportScreen, /disabled=\{!sure\}/, "Continue stays off until the box is ticked");
  assert.match(exportScreen, /<CurrentPassword [^>]*onPassword=\{async password => setKeys\(await vault\.revealPlatformPrivateKeys\(password\)\)\}/, "the keys come only with the password");
});
