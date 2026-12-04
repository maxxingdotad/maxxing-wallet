import { test, beforeEach } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, parseAbi } from "viem";

// A browser-like storage, shared by permissions and approvals.
const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k), clear: () => data.clear(),
  key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
};
Object.assign(globalThis, { localStorage });

const perm = await import("../src/permissions");
const approvals = await import("../src/approvals");

const STORE_KEY = "maxxing.walletAppPermissions.v1";
const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const WALLET = "wallet-1", APP = "app-1", ORIGIN = "https://app.example";
const CONTRACT = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const TOKEN = "0xAbCdEf0000000000000000000000000000000001";
const TOKEN_LC = TOKEN.toLowerCase();
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const ETH = 10n ** 18n;

const erc20 = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function balanceOf(address who) returns (uint256)",
]);
const transferData = (amount: bigint) => encodeFunctionData({ abi: erc20, functionName: "transfer", args: [RECIPIENT, amount] });
const approveData = encodeFunctionData({ abi: erc20, functionName: "approve", args: [RECIPIENT, 1n] });
const approveAllData = encodeFunctionData({ abi: erc20, functionName: "setApprovalForAll", args: [RECIPIENT, true] });
const permitData = encodeFunctionData({
  abi: erc20, functionName: "permit",
  args: [RECIPIENT, OTHER, 1n, 99n, 27, `0x${"11".repeat(32)}`, `0x${"22".repeat(32)}`],
});

const baseRequest = () => ({
  chains: [{ chainId: 1, perTx: ETH, total: 5n * ETH }],
  contracts: [CONTRACT],
  tokens: [] as { chainId: number; address: string; perTx: bigint; total: bigint }[],
  durationSec: 3600,
});
const tokenRequest = () => ({
  ...baseRequest(),
  tokens: [{ chainId: 1, address: TOKEN, perTx: 100n, total: 250n }],
});
const tx = (extra: Record<string, unknown> = {}) => ({
  chainId: 1, to: CONTRACT, gas: 21_000n, maxFeePerGas: 10n, value: 0n, ...extra,
});
const grant = (request: ReturnType<typeof baseRequest> = baseRequest(), now = NOW) =>
  perm.grantPermission(WALLET, { id: APP }, ORIGIN, request as never, now);
const live = (now = NOW) => perm.permissionFor(WALLET, APP, ORIGIN, now);
const reasonOf = (r: ReturnType<typeof perm.checkTransaction>) => (r.ok ? "ok" : r.reason);
const stored = () => JSON.parse(data.get(STORE_KEY)!);

beforeEach(() => data.clear());

// ── checkedPermissionRequest ────────────────────────────────────────────────────────────────────────────────────────────
test("checkedPermissionRequest accepts bigint, decimal-string and safe-integer amounts", () => {
  const checked = perm.checkedPermissionRequest({
    chains: [
      { chainId: 1, perTx: 5n, total: 10n },
      { chainId: 10, perTx: "5", total: "10" },
      { chainId: 8453, perTx: 5, total: 10 },
    ],
    contracts: [CONTRACT],
    durationSec: 3600,
  });
  for (const c of checked.chains) { assert.equal(c.perTx, 5n); assert.equal(c.total, 10n); }
  assert.deepEqual(checked.tokens, []);
});

test("checkedPermissionRequest lowercases and de-duplicates contracts", () => {
  const checked = perm.checkedPermissionRequest({
    chains: [{ chainId: 1, perTx: 1, total: 1 }],
    contracts: [TOKEN, TOKEN_LC],
    durationSec: 60,
  });
  assert.deepEqual(checked.contracts, [TOKEN_LC]);
});

test("checkedPermissionRequest refuses bad requests", () => {
  const good = () => ({ chains: [{ chainId: 1, perTx: 1n, total: 2n }], contracts: [CONTRACT], durationSec: 3600 });
  const bad = (change: (r: Record<string, unknown>) => void, label: string) => {
    const r = good() as Record<string, unknown>;
    change(r);
    assert.throws(() => perm.checkedPermissionRequest(r), /PERMISSION_INVALID/, label);
  };
  assert.doesNotThrow(() => perm.checkedPermissionRequest(good()));
  bad(r => { r.chains = []; }, "no chains");
  bad(r => { delete r.chains; }, "missing chains");
  bad(r => { r.chains = [{ chainId: 1, perTx: 1n, total: 2n }, { chainId: 1, perTx: 1n, total: 2n }]; }, "duplicate chains");
  bad(r => { r.chains = [{ chainId: 1, perTx: 3n, total: 2n }]; }, "perTx > total");
  bad(r => { r.durationSec = 59; }, "duration < 60");
  bad(r => { r.durationSec = 7 * 86_400 + 1; }, "duration > 7 days");
  bad(r => { r.durationSec = "3600"; }, "duration as string");
  bad(r => { r.contracts = []; }, "no contracts and no tokens");
  bad(r => { delete r.contracts; }, "missing contracts and no tokens");
  bad(r => { r.contracts = ["0x123"]; }, "bad address");
  bad(r => { r.contracts = Array.from({ length: 26 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`); }, "26 contracts");
  bad(r => { r.tokens = [{ chainId: 10, address: TOKEN, perTx: 1n, total: 2n }]; }, "token on unlisted chain");
  bad(r => { r.tokens = [{ chainId: 1, address: TOKEN, perTx: 3n, total: 2n }]; }, "token perTx > total");
  bad(r => { r.tokens = [{ chainId: 1, address: TOKEN, perTx: 1n, total: 2n }, { chainId: 1, address: TOKEN_LC, perTx: 1n, total: 2n }]; }, "duplicate token");
  bad(r => { r.chains = [{ chainId: 1, perTx: -1n, total: 2n }]; }, "negative amount");
  bad(r => { r.chains = [{ chainId: 1, perTx: 1.5, total: 2 }]; }, "fractional amount");
  bad(r => { r.chains = [{ chainId: 0, perTx: 1, total: 2 }]; }, "chain id 0");
  assert.throws(() => perm.checkedPermissionRequest(null), /PERMISSION_INVALID/);
  assert.throws(() => perm.checkedPermissionRequest([]), /PERMISSION_INVALID/);
});

test("checkedPermissionRequest allows exactly 25 contracts, and a token-only request", () => {
  const contracts = Array.from({ length: 25 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
  assert.equal(perm.checkedPermissionRequest({ chains: [{ chainId: 1, perTx: 1, total: 1 }], contracts, durationSec: 60 }).contracts.length, 25);
  const tokenOnly = perm.checkedPermissionRequest({
    chains: [{ chainId: 1, perTx: 1, total: 1 }], tokens: [{ chainId: 1, address: TOKEN, perTx: 1, total: 1 }], durationSec: 7 * 86_400,
  });
  assert.equal(tokenOnly.contracts.length, 0);
  assert.equal(tokenOnly.tokens.length, 1);
});

// ── grantPermission + permissionFor ─────────────────────────────────────────────────────────────────────────────────────
test("a grant is found only for the same wallet, app and origin", () => {
  grant();
  const p = live();
  assert.ok(p);
  assert.equal(p.expiresAt, NOW + 3600_000);
  assert.deepEqual(p.contracts, [CONTRACT]);
  assert.equal(perm.permissionFor("wallet-2", APP, ORIGIN, NOW), null);
  assert.equal(perm.permissionFor(WALLET, "app-2", ORIGIN, NOW), null);
  assert.equal(perm.permissionFor(WALLET, APP, "https://evil.example", NOW), null);
});

test("a grant is null at and after expiresAt, and live just before", () => {
  grant();
  assert.ok(live(NOW + 3600_000 - 1));
  assert.equal(live(NOW + 3600_000), null);
  assert.equal(live(NOW + 3600_001), null);
});

test("a stored record that was not written by the grant screen is null", () => {
  grant();
  const original = data.get(STORE_KEY)!;

  const tooLong = stored();
  tooLong.wallets[WALLET][APP].expiresAt = tooLong.wallets[WALLET][APP].grantedAt + 7 * DAY + 1;
  data.set(STORE_KEY, JSON.stringify(tooLong));
  assert.equal(live(), null, "longer than 7 days");

  const exactly = stored();
  exactly.wallets[WALLET][APP].expiresAt = exactly.wallets[WALLET][APP].grantedAt + 7 * DAY;
  data.set(STORE_KEY, JSON.stringify(exactly));
  assert.ok(live(), "exactly 7 days is fine");

  data.set(STORE_KEY, original);
  const future = stored();
  future.wallets[WALLET][APP].grantedAt = NOW + 1000;
  data.set(STORE_KEY, JSON.stringify(future));
  assert.equal(live(), null, "granted in the future");

  data.set(STORE_KEY, original);
  const mismatch = stored();
  mismatch.wallets[WALLET][APP].appId = "other-app";
  data.set(STORE_KEY, JSON.stringify(mismatch));
  assert.equal(live(), null, "entry under a different app id");

  const badAmount = JSON.parse(original);
  badAmount.wallets[WALLET][APP].chains[0].total = "-5";
  data.set(STORE_KEY, JSON.stringify(badAmount));
  assert.equal(live(), null, "invalid amount");

  data.set(STORE_KEY, "{not json");
  assert.equal(live(), null, "damaged storage");
  data.set(STORE_KEY, original);
  assert.ok(live(), "restored record works again");
});

test("a new grant replaces the old one and resets spent", () => {
  grant();
  const first = live()!;
  const check = perm.checkTransaction(first, tx(), NOW);
  assert.ok(check.ok);
  if (check.ok) assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, check.spend, NOW), true);
  assert.equal(live()!.spent["1"], 210_000n);

  perm.grantPermission(WALLET, { id: APP }, ORIGIN, { ...baseRequest(), contracts: [OTHER], durationSec: 7200 } as never, NOW + 1000);
  const second = perm.permissionFor(WALLET, APP, ORIGIN, NOW + 1000)!;
  assert.deepEqual(second.spent, {});
  assert.deepEqual(second.contracts, [OTHER]);
  assert.equal(second.expiresAt, NOW + 1000 + 7200_000);
  assert.equal(perm.listPermissions(WALLET, NOW + 1000).length, 1);
});

test("grantPermission refuses an invalid request and saves nothing", () => {
  assert.throws(() => perm.grantPermission(WALLET, { id: APP }, ORIGIN, { ...baseRequest(), durationSec: 10 } as never, NOW), /PERMISSION_INVALID/);
  assert.equal(data.get(STORE_KEY), undefined);
});

test("grants survive a round trip through storage as bigints", () => {
  grant({ ...baseRequest(), chains: [{ chainId: 1, perTx: 12345678901234567890123n, total: 98765432109876543210987n }] });
  const p = live()!;
  assert.equal(p.chains[0]!.perTx, 12345678901234567890123n);
  assert.equal(p.chains[0]!.total, 98765432109876543210987n);
});

// ── checkTransaction ────────────────────────────────────────────────────────────────────────────────────────────────────
test("checkTransaction: ok for a listed contract, cost = value + gas * maxFeePerGas", () => {
  grant();
  const r = perm.checkTransaction(live(), tx({ value: 1000n }), NOW);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.cost, 1000n + 21_000n * 10n);
  assert.equal(r.chainId, 1);
  assert.equal(r.token, null);
  assert.deepEqual(r.spend, [{ key: "1", amount: 1000n + 210_000n }]);
});

test("checkTransaction: gasPrice counts as the fee, and uppercase `to` still matches", () => {
  grant();
  const r = perm.checkTransaction(live(), { chainId: 1, to: CONTRACT.toUpperCase().replace("0X", "0x"), gas: 100n, gasPrice: 3n }, NOW);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.cost, 300n);
});

test("checkTransaction: refusal reasons", () => {
  grant();
  const p = live()!;
  const reason = (input: unknown, permission = p, now = NOW) => reasonOf(perm.checkTransaction(permission, input, now));

  assert.equal(reasonOf(perm.checkTransaction(null, tx(), NOW)), "NO_PERMISSION");
  assert.equal(reason(tx(), p, p.expiresAt), "PERMISSION_ENDED");
  assert.equal(reason(tx({ chainId: 10 })), "NETWORK_NOT_COVERED");
  assert.equal(reason(tx({ to: undefined })), "NEW_CONTRACT");
  assert.equal(reason(tx({ gas: undefined })), "GAS_UNBOUNDED");
  assert.equal(reason(tx({ maxFeePerGas: undefined })), "GAS_UNBOUNDED");
  assert.equal(reason(tx({ value: ETH })), "OVER_PER_TRANSACTION", "value + fee passes perTx by a hair");
  assert.equal(reason(tx({ value: ETH - 210_000n })), "ok", "exactly perTx is allowed");
  assert.equal(reason(tx({ to: OTHER })), "CONTRACT_NOT_COVERED");
  assert.equal(reason(tx({ data: approveData })), "APPROVAL_NOT_COVERED");
  assert.equal(reason(tx({ data: approveAllData })), "APPROVAL_NOT_COVERED");
  assert.equal(reason(tx({ data: permitData })), "APPROVAL_NOT_COVERED");
  assert.equal(reason(tx({ data: transferData(1n) })), "TOKEN_CALL_NOT_COVERED", "a token sent as a contract, not a capped token, can't transfer without a cap");
  assert.equal(reason(tx({ data: "0x" })), "ok");
  assert.equal(reason(tx({ authorizationList: [] })), "INVALID_TRANSACTION");
  assert.equal(reason(tx({ value: "5" })), "INVALID_TRANSACTION");
  assert.equal(reason(tx({ gas: -1n })), "INVALID_TRANSACTION");
  assert.equal(reason("not a tx"), "INVALID_TRANSACTION");
  assert.equal(reason(null), "INVALID_TRANSACTION");
});

test("checkTransaction: fee is part of the per-transaction limit", () => {
  grant({ ...baseRequest(), chains: [{ chainId: 1, perTx: 1000n, total: 5000n }] });
  const p = live()!;
  assert.equal(perm.checkTransaction(p, tx({ gas: 100n, maxFeePerGas: 10n }), NOW).ok, true);
  assert.equal(reasonOf(perm.checkTransaction(p, tx({ gas: 101n, maxFeePerGas: 10n }), NOW)), "OVER_PER_TRANSACTION");
});

test("checkTransaction: OVER_TOTAL after recorded spend", () => {
  grant({ ...baseRequest(), chains: [{ chainId: 1, perTx: 600n, total: 1000n }] });
  const t = tx({ gas: 50n, maxFeePerGas: 10n, value: 100n }); // cost 600
  const first = perm.checkTransaction(live(), t, NOW);
  assert.equal(first.ok, true);
  if (first.ok) assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, first.spend, NOW), true);
  assert.equal(reasonOf(perm.checkTransaction(live(), t, NOW)), "OVER_TOTAL");
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ gas: 40n, maxFeePerGas: 10n }), NOW)), "ok", "400 fits in the remaining 400");
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ gas: 41n, maxFeePerGas: 10n }), NOW)), "OVER_TOTAL");
});

test("checkTransaction is pure: it saves nothing", () => {
  grant();
  const before = data.get(STORE_KEY);
  perm.checkTransaction(live(), tx(), NOW);
  assert.equal(data.get(STORE_KEY), before);
});

// ── ERC-20 transfers of a listed token ──────────────────────────────────────────────────────────────────────────────────
test("token transfer: ok within perTx, with a lowercase chainId:address spend key", () => {
  grant(tokenRequest() as never);
  const r = perm.checkTransaction(live(), tx({ to: TOKEN, data: transferData(100n) }), NOW);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.token, { address: TOKEN_LC, amount: 100n });
  assert.deepEqual(r.spend, [{ key: "1", amount: 210_000n }, { key: `1:${TOKEN_LC}`, amount: 100n }]);
  assert.equal(r.cost, 210_000n);
});

test("token transfer: refused over perTx", () => {
  grant(tokenRequest() as never);
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ to: TOKEN, data: transferData(101n) }), NOW)), "OVER_PER_TRANSACTION");
});

test("token transfer: refused over total after recordSpend", () => {
  grant(tokenRequest() as never);
  const send = (n: bigint) => tx({ to: TOKEN, data: transferData(n) });
  for (const n of [100n, 100n]) {
    const r = perm.checkTransaction(live(), send(n), NOW);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, r.spend, NOW), true);
  }
  assert.equal(live()!.spent[`1:${TOKEN_LC}`], 200n);
  assert.equal(reasonOf(perm.checkTransaction(live(), send(51n), NOW)), "OVER_TOTAL");
  assert.equal(reasonOf(perm.checkTransaction(live(), send(50n), NOW)), "ok");
});

test("token call: approve, permit and unknown calls on a listed token are TOKEN_CALL_NOT_COVERED", () => {
  grant(tokenRequest() as never);
  for (const data of [approveData, approveAllData, permitData, encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [RECIPIENT] })]) {
    assert.equal(reasonOf(perm.checkTransaction(live(), tx({ to: TOKEN, data }), NOW)), "TOKEN_CALL_NOT_COVERED");
  }
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ to: TOKEN, data: "0x" }), NOW)), "CONTRACT_NOT_COVERED", "a bare call to a token not in contracts");
});

test("token on another chain is not matched by address alone", () => {
  grant({ ...tokenRequest(), chains: [{ chainId: 1, perTx: ETH, total: 5n * ETH }, { chainId: 10, perTx: ETH, total: 5n * ETH }] } as never);
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ chainId: 10, to: TOKEN, data: transferData(1n) }), NOW)), "CONTRACT_NOT_COVERED");
});

test("token transfer still obeys the coin limits for its fee", () => {
  grant({ ...tokenRequest(), chains: [{ chainId: 1, perTx: 100n, total: 100n }] } as never);
  assert.equal(reasonOf(perm.checkTransaction(live(), tx({ to: TOKEN, data: transferData(1n) }), NOW)), "OVER_PER_TRANSACTION");
});

// ── recordSpend ─────────────────────────────────────────────────────────────────────────────────────────────────────────
test("recordSpend adds up across calls and refuses, saving nothing, when over the total", () => {
  grant({ ...baseRequest(), chains: [{ chainId: 1, perTx: 100n, total: 250n }] });
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 100n }], NOW), true);
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 100n }], NOW), true);
  assert.equal(live()!.spent["1"], 200n);
  const before = data.get(STORE_KEY);
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 51n }], NOW), false);
  assert.equal(data.get(STORE_KEY), before, "nothing saved");
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 50n }], NOW), true);
  assert.equal(live()!.spent["1"], 250n);
});

test("recordSpend is all-or-nothing across several keys, and refuses unknown keys", () => {
  grant(tokenRequest() as never);
  const before = data.get(STORE_KEY);
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 10n }, { key: `1:${TOKEN_LC}`, amount: 251n }], NOW), false);
  assert.equal(data.get(STORE_KEY), before);
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "5", amount: 1n }], NOW), false, "chain not granted");
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: `1:${OTHER}`, amount: 1n }], NOW), false, "token not granted");
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 10n }, { key: `1:${TOKEN_LC}`, amount: 5n }], NOW), true);
  assert.equal(live()!.spent["1"], 10n);
  assert.equal(live()!.spent[`1:${TOKEN_LC}`], 5n);
});

test("recordSpend is false for the wrong origin, wrong app, no grant, or an expired grant", () => {
  grant();
  const before = data.get(STORE_KEY);
  assert.equal(perm.recordSpend(WALLET, APP, "https://evil.example", [{ key: "1", amount: 1n }], NOW), false);
  assert.equal(perm.recordSpend(WALLET, "app-2", ORIGIN, [{ key: "1", amount: 1n }], NOW), false);
  assert.equal(perm.recordSpend("wallet-2", APP, ORIGIN, [{ key: "1", amount: 1n }], NOW), false);
  assert.equal(perm.recordSpend(WALLET, APP, ORIGIN, [{ key: "1", amount: 1n }], NOW + 3600_000), false);
  assert.equal(data.get(STORE_KEY), before);
});

// ── listPermissions ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("listPermissions lists only live grants of that wallet", () => {
  perm.grantPermission(WALLET, { id: "short" }, ORIGIN, { ...baseRequest(), durationSec: 60 } as never, NOW);
  perm.grantPermission(WALLET, { id: "long" }, ORIGIN, { ...baseRequest(), durationSec: 3600 } as never, NOW);
  perm.grantPermission("wallet-2", { id: "elsewhere" }, ORIGIN, baseRequest() as never, NOW);
  assert.deepEqual(perm.listPermissions(WALLET, NOW).map(p => p.appId).sort(), ["long", "short"]);
  assert.deepEqual(perm.listPermissions(WALLET, NOW + 60_000).map(p => p.appId), ["long"]);
  assert.deepEqual(perm.listPermissions(WALLET, NOW + 3600_000), []);
  assert.deepEqual(perm.listPermissions("nobody", NOW), []);
});

// ── revoke / forget ─────────────────────────────────────────────────────────────────────────────────────────────────────
test("revokePermission and forgetPermissions", () => {
  grant();
  assert.equal(perm.revokePermission(WALLET, "missing"), false);
  assert.equal(perm.revokePermission(WALLET, APP), true);
  assert.equal(live(), null);
  assert.equal(perm.revokePermission(WALLET, APP), false);
  grant();
  perm.forgetPermissions(WALLET);
  assert.equal(live(), null);
  assert.doesNotThrow(() => perm.forgetPermissions("never-existed"));
});

test("approvals.revoke removes that app's permission only", () => {
  const now = Date.now();
  approvals.approve(WALLET, { id: APP, name: "One" }, ORIGIN, now);
  approvals.approve(WALLET, { id: "app-2", name: "Two" }, ORIGIN, now);
  perm.grantPermission(WALLET, { id: APP }, ORIGIN, baseRequest() as never, now);
  perm.grantPermission(WALLET, { id: "app-2" }, ORIGIN, baseRequest() as never, now);
  assert.ok(perm.permissionFor(WALLET, APP, ORIGIN, now));

  assert.equal(approvals.revoke(WALLET, APP), true);
  assert.equal(perm.permissionFor(WALLET, APP, ORIGIN, now), null);
  assert.ok(perm.permissionFor(WALLET, "app-2", ORIGIN, now), "the other app keeps its permission");
  assert.equal(approvals.approvalFor(WALLET, APP, ORIGIN), null);
  assert.ok(approvals.approvalFor(WALLET, "app-2", ORIGIN));
});

test("approvals.forgetWallet removes all of the wallet's permissions, and no other wallet's", () => {
  const now = Date.now();
  for (const id of [APP, "app-2"]) {
    approvals.approve(WALLET, { id, name: id }, ORIGIN, now);
    perm.grantPermission(WALLET, { id }, ORIGIN, baseRequest() as never, now);
  }
  approvals.approve("wallet-2", { id: APP, name: "One" }, ORIGIN, now);
  perm.grantPermission("wallet-2", { id: APP }, ORIGIN, baseRequest() as never, now);

  approvals.forgetWallet(WALLET);
  assert.deepEqual(perm.listPermissions(WALLET, now), []);
  assert.equal(approvals.listApprovals(WALLET).length, 0);
  assert.equal(perm.listPermissions("wallet-2", now).length, 1);
});
