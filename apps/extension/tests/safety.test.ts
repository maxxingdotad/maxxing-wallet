import "./env";
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { encodeFunctionData, parseAbi } from "viem";
import bs58 from "bs58";

const { safetyView, safetyAllows, warningTone, groupByRisk, riskTitle, reasonText, reasonsText, checkedRevoke, presign, scanApprovals, settledScan, coverageOf, retryWait, TOKEN_PROGRAMS } = await import("../src/lib/safety");
type Scan = import("../src/lib/safety").Scan;
const { solRevokeTransaction } = await import("../src/lib/send");
const { parseSolanaTransaction } = await import("@maxxing/wallet-core/solana-tx");
const { PERMIT2 } = await import("@maxxing/wallet-core/chains");

const TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", SPENDER = "0x1111111111111111111111111111111111111111", OTHER = "0x2222222222222222222222222222222222222222";
const ABI = parseAbi(["function approve(address spender, uint256 amount)", "function setApprovalForAll(address operator, bool approved)", "function transfer(address to, uint256 amount)"]);
const P2 = parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]);

test("before-sign warnings: worst first, deduplicated, bounded; nothing when off, empty or malformed", () => {
  assert.equal(safetyView(null), null);
  assert.equal(safetyView({ level: "NONE", warnings: [], off: true }), null, "the check is off");
  assert.equal(safetyView({ level: "NONE", warnings: [] }), null, "nothing to say");
  assert.equal(safetyView({ warnings: "nope" }), null);
  assert.equal(safetyView({ warnings: [{ code: "X", severity: "LOUD", message: "unknown level" }, { code: "Y", severity: "WARN", message: "" }] }), null, "unknown levels and empty messages are dropped");
  const view = safetyView(
    { level: "WARN", warnings: [{ code: "UNLIMITED", severity: "INFO", message: "No limit." }, { code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." }] },
    { level: "DANGER", warnings: [{ code: "TOKEN_BLOCKED", severity: "DANGER", message: "  Can't be\nsold.  " }, { code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." }] },
  )!;
  assert.deepEqual(view.warnings.map(w => w.code), ["TOKEN_BLOCKED", "UNKNOWN_SPENDER", "UNLIMITED"]);
  assert.equal(view.warnings[0]!.message, "Can't be sold.", "control characters and runs of space are flattened");
  assert.equal(view.level, "DANGER");
  assert.equal(view.needsAck, true);
  assert.equal(safetyView({ warnings: Array.from({ length: 9 }, (_, i) => ({ code: `W${i}`, severity: "WARN", message: `m${i}` })) })!.warnings.length, 6);
  assert.equal(safetyView({ warnings: [{ code: "C", severity: "WARN", message: "x".repeat(900) }] })!.warnings[0]!.message.length, 280);
  assert.equal(safetyView({ warnings: [{ severity: "INFO", message: "fine" }] })!.needsAck, false);
});

test("a danger keeps Confirm off until it is acknowledged; other levels never do", () => {
  const danger = safetyView({ warnings: [{ code: "D", severity: "DANGER", message: "bad" }] });
  const warn = safetyView({ warnings: [{ code: "W", severity: "WARN", message: "careful" }] });
  assert.equal(safetyAllows(null, false), true);
  assert.equal(safetyAllows(warn, false), true);
  assert.equal(safetyAllows(danger, false), false);
  assert.equal(safetyAllows(danger, true), true);
  assert.deepEqual((["DANGER", "WARN", "INFO"] as const).map(warningTone), ["danger", "warn", "info"]);
});

test("the before-sign check gives up quickly and never throws; it asks as the wallet, with no account", async () => {
  const original = globalThis.fetch;
  const asked: { url: string; init?: RequestInit }[] = [];
  try {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    }) as typeof fetch;
    const started = Date.now();
    // AbortSignal.timeout doesn't keep Node alive (Node 22 ends the run before it fires); a plain timer holds the test open meanwhile.
    const keepAlive = setTimeout(() => {}, 5000);
    try { assert.equal(await presign([{ chainId: "eip155:8453", to: TOKEN, data: "0x" }], 50), null); } finally { clearTimeout(keepAlive); }
    assert.ok(Date.now() - started < 2000, "a slow API doesn't hold the screen");
    assert.equal((asked[0]!.init!.headers as Record<string, string>)["x-maxxing-surface"], "wallet");
    assert.deepEqual(JSON.parse(String(asked[0]!.init!.body)), { chainId: "eip155:8453", to: TOKEN, data: "0x" });
    globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    assert.equal(await presign([{ chainId: "eip155:8453", to: TOKEN }]), null);
    globalThis.fetch = (async () => new Response(JSON.stringify({ level: "WARN", warnings: [{ code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." }] }))) as typeof fetch;
    assert.equal((await presign([{ chainId: "eip155:8453", to: TOKEN }]))!.level, "WARN");
    assert.equal(await presign([{ chainId: "custom", to: TOKEN }]), null, "only network ids are asked about");
    globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    assert.equal(await scanApprovals("eip155:8453", SPENDER), "off");
    globalThis.fetch = (async () => new Response("{}", { status: 500 })) as typeof fetch;
    assert.equal(await scanApprovals("eip155:8453", SPENDER), null);
  } finally { globalThis.fetch = original; }
});

test("a pending scan is asked once more after the API's wait, never a third time; each network's state is honest", async () => {
  const scan = (over: Partial<Scan>): Scan => ({ chainId: "eip155:8453", complete: true, source: "ETHERSCAN", pending: false, retryAfterMs: null, items: [], ...over });
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ chainId: "eip155:42220", source: "NONE", complete: false, pending: true, retryAfterMs: 2500, items: [] }))) as typeof fetch;
    assert.deepEqual(await scanApprovals("eip155:42220", SPENDER), { chainId: "eip155:42220", complete: false, source: "NONE", pending: true, retryAfterMs: 2500, items: [] });
  } finally { globalThis.fetch = original; }

  const asked: boolean[] = [], waited: number[] = [];
  const answers = [scan({ pending: true, complete: false, source: "NONE", retryAfterMs: 2500 }), scan({})];
  const settled = await settledScan("eip155:8453", SPENDER, true, async (_c, _w, fresh) => { asked.push(fresh === true); return answers.shift()!; }, async ms => { waited.push(ms); });
  assert.equal(coverageOf(settled as Scan), "checked");
  assert.deepEqual(asked, [true, false], "asked twice; the second ask reads the scan the first one started");
  assert.deepEqual(waited, [2500]);
  // Still pending the second time: shown as it is, no third ask.
  let count = 0;
  const still = await settledScan("eip155:8453", SPENDER, false, async () => { count += 1; return scan({ pending: true, complete: false, source: "NONE" }); }, async () => {});
  assert.equal(count, 2);
  assert.equal(coverageOf(still as Scan), "unchecked");
  // A failed second ask keeps the first answer; "off" and a finished scan are never asked again.
  assert.equal(coverageOf(await settledScan("x", SPENDER, false, (() => { let n = 0; return async () => n++ ? null : scan({ pending: true, complete: false, source: "BLOCKSCOUT" }); })(), async () => {}) as Scan), "recent");
  let offAsks = 0;
  assert.equal(await settledScan("x", SPENDER, false, async () => { offAsks += 1; return "off"; }, async () => {}), "off");
  assert.equal(offAsks, 1);
  assert.equal(retryWait({ retryAfterMs: null }), 3000);
  assert.equal(retryWait({ retryAfterMs: 60_000 }), 6000, "never waits long");
  assert.equal(retryWait({ retryAfterMs: 0 }), 1000);

  assert.equal(coverageOf(null), "unchecked", "the API couldn't be reached");
  assert.equal(coverageOf(scan({ source: "NONE", complete: false })), "unchecked", "nothing read: no 'none found'");
  assert.equal(coverageOf(scan({ source: "RPC_RECENT", complete: false })), "recent");
  assert.equal(coverageOf(scan({ source: "BLOCKSCOUT", complete: true })), "checked");
  assert.equal(coverageOf(scan({ source: "BLOCKSCOUT", complete: true, pending: true })), "recent", "a last known list while a scan runs");
});

test("approvals group by risk, worst first, with reasons in words", () => {
  const groups = groupByRisk([{ risk: "LOW", id: 1 }, { risk: "HIGH", id: 2 }, { risk: "WHAT", id: 3 }, { risk: "HIGH", id: 4 }]);
  assert.deepEqual(groups.map(g => [g.risk, g.items.map(i => i.id)]), [["HIGH", [2, 4]], ["MEDIUM", [3]], ["LOW", [1]]]);
  assert.deepEqual(groupByRisk([]), []);
  assert.equal(riskTitle("HIGH"), "Revoke these");
  assert.match(reasonText("SPENDER_IS_WALLET")!, /plain wallet/);
  assert.match(reasonText("UNLIMITED")!, /No limit/);
  assert.equal(reasonText("SOMETHING_NEW"), null, "an unknown reason is left out, never guessed");
  assert.equal(reasonsText(["STALE", "NOPE", "TOKEN_FLAGGED"]).length, 2);
  assert.deepEqual(reasonsText(undefined), []);
});

test("a scanner's EVM revoke is used only when it is exactly a revoke of that approval", () => {
  const item = (revoke: unknown) => ({ token: TOKEN, spender: SPENDER, revoke: revoke as never });
  const evm = (to: string, data: string, value = "0") => item({ kind: "EVM_TX", to, data, value });
  const zero = encodeFunctionData({ abi: ABI, functionName: "approve", args: [SPENDER, 0n] });
  assert.deepEqual(checkedRevoke(evm(TOKEN, zero), SPENDER), { kind: "evm", to: TOKEN, data: zero });
  assert.equal(checkedRevoke(evm(TOKEN.toLowerCase(), zero), SPENDER)?.kind, "evm", "addresses compare without case");
  const nft = encodeFunctionData({ abi: ABI, functionName: "setApprovalForAll", args: [SPENDER, false] });
  assert.equal(checkedRevoke(evm(TOKEN, nft), SPENDER)?.kind, "evm");
  const p2 = encodeFunctionData({ abi: P2, functionName: "approve", args: [TOKEN, SPENDER, 0n, 0] });
  assert.equal(checkedRevoke(evm(PERMIT2, p2), SPENDER)?.kind, "evm");
  // Everything else is refused.
  assert.equal(checkedRevoke(evm(TOKEN, encodeFunctionData({ abi: ABI, functionName: "approve", args: [SPENDER, 1n] })), SPENDER), null, "a non-zero amount grants");
  assert.equal(checkedRevoke(evm(TOKEN, encodeFunctionData({ abi: ABI, functionName: "approve", args: [OTHER, 0n] })), SPENDER), null, "another spender");
  assert.equal(checkedRevoke(evm(OTHER, zero), SPENDER), null, "another token contract");
  assert.equal(checkedRevoke(evm(TOKEN, encodeFunctionData({ abi: ABI, functionName: "setApprovalForAll", args: [SPENDER, true] })), SPENDER), null, "setApprovalForAll(true) grants");
  assert.equal(checkedRevoke(evm(TOKEN, encodeFunctionData({ abi: ABI, functionName: "transfer", args: [OTHER, 5n] })), SPENDER), null, "a transfer");
  assert.equal(checkedRevoke(evm(TOKEN, zero, "1"), SPENDER), null, "sends coin");
  assert.equal(checkedRevoke(evm(PERMIT2, encodeFunctionData({ abi: P2, functionName: "approve", args: [TOKEN, SPENDER, 5n, 0] })), SPENDER), null, "a Permit2 grant");
  assert.equal(checkedRevoke(evm(PERMIT2, encodeFunctionData({ abi: P2, functionName: "approve", args: [OTHER, SPENDER, 0n, 0] })), SPENDER), null, "Permit2 for another token");
  assert.equal(checkedRevoke(evm(TOKEN, "0xnothex"), SPENDER), null);
  assert.equal(checkedRevoke(item(null), SPENDER), null);
  assert.equal(checkedRevoke(item({ kind: "SOMETHING" }), SPENDER), null);
});

test("a Solana revoke: the token program's Revoke on the owner's token account, signed and paid by the owner", () => {
  const owner = bs58.encode(new Uint8Array(32).fill(7)), account = bs58.encode(new Uint8Array(32).fill(9)), blockhash = bs58.encode(new Uint8Array(32).fill(3));
  const item = (revoke: Record<string, unknown>) => ({ token: "mint", spender: "delegate", revoke: { kind: "SOLANA_REVOKE", programId: TOKEN_PROGRAMS[0], account, owner, data: "05", ...revoke } as never });
  assert.deepEqual(checkedRevoke(item({}), owner), { kind: "solana", programId: TOKEN_PROGRAMS[0], account, owner });
  assert.equal(checkedRevoke(item({ programId: TOKEN_PROGRAMS[1] }), owner)?.kind, "solana", "Token-2022");
  assert.equal(checkedRevoke(item({ programId: "11111111111111111111111111111111" }), owner), null, "another program");
  assert.equal(checkedRevoke(item({ data: "04" }), owner), null, "another instruction");
  assert.equal(checkedRevoke(item({ owner: account }), owner), null, "another owner");
  assert.equal(checkedRevoke(item({ account: "not-base58!" }), owner), null);

  const tx = solRevokeTransaction(owner, account, TOKEN_PROGRAMS[0]!, blockhash);
  const parsed = parseSolanaTransaction(tx);
  assert.equal(parsed.feePayer, owner);
  assert.deepEqual(parsed.signers, [owner]);
  assert.equal(parsed.transfers.length, 0, "moves no SOL");
  assert.ok(parsed.programs.includes(TOKEN_PROGRAMS[0]!));
  // The message ends with the one instruction: program 2, accounts [token account, owner], data [5].
  assert.deepEqual([...tx.slice(-6)], [2, 2, 1, 0, 1, 5]);
  assert.equal(tx[0], 1, "one signature slot");
});
