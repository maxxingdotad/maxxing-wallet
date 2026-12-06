import { test } from "node:test";
import assert from "node:assert/strict";
import { presign, safetyView, warningTone } from "../src/window/safety";

const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

test("before-sign warnings: worst first, deduplicated, bounded; nothing when off, empty or malformed", () => {
  assert.equal(safetyView(null), null);
  assert.equal(safetyView({ level: "NONE", warnings: [], off: true }), null);
  assert.equal(safetyView({ level: "NONE", warnings: [] }), null);
  assert.equal(safetyView({ warnings: [{ code: "X", severity: "LOUD", message: "?" }, { code: "Y", severity: "INFO", message: "  " }] }), null);
  const view = safetyView({ level: "DANGER", warnings: [
    { code: "UNLIMITED", severity: "INFO", message: "No limit." },
    { code: "SPENDER_IS_WALLET", severity: "DANGER", message: "A plain\twallet." },
    { code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." },
    { code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." },
  ] })!;
  assert.deepEqual(view.warnings.map(w => w.code), ["SPENDER_IS_WALLET", "UNKNOWN_SPENDER", "UNLIMITED"]);
  assert.equal(view.warnings[0]!.message, "A plain wallet.");
  assert.equal(view.level, "DANGER");
  assert.equal(view.needsAck, true, "a danger asks for an acknowledgement");
  assert.equal(safetyView({ warnings: [{ code: "W", severity: "WARN", message: "careful" }] })!.needsAck, false);
  assert.deepEqual((["DANGER", "WARN", "INFO"] as const).map(warningTone), ["danger", "warn", "info"]);
});

test("the check asks as the wallet with no credentials, gives up quickly, and never throws", async () => {
  let asked: { url: string; init: RequestInit } | null = null;
  const hanging = (async (url: string, init: RequestInit) => {
    asked = { url, init };
    return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  }) as typeof fetch;
  const started = Date.now();
  // AbortSignal.timeout doesn't keep Node alive (Node 22 ends the run before it fires); a plain timer holds the test open meanwhile.
  const keepAlive = setTimeout(() => {}, 5000);
  try { assert.equal(await presign({ chainId: 8453, to: TOKEN, data: "0x095ea7b3" }, hanging, 50), null); } finally { clearTimeout(keepAlive); }
  assert.ok(Date.now() - started < 2000);
  assert.match(asked!.url, /\/v1\/risk\/presign$/);
  assert.equal(asked!.init.credentials, "omit");
  assert.equal((asked!.init.headers as Record<string, string>)["x-maxxing-surface"], "wallet");
  assert.deepEqual(JSON.parse(String(asked!.init.body)), { chainId: "eip155:8453", to: TOKEN, data: "0x095ea7b3" }, "no account is sent");
  assert.equal(await presign({ chainId: 8453, to: TOKEN }, (async () => { throw new Error("offline"); }) as typeof fetch), null);
  assert.equal(await presign({ chainId: 8453, to: TOKEN }, (async () => new Response("{}", { status: 500 })) as typeof fetch), null);
  assert.equal(await presign({ chainId: 8453, to: TOKEN }, (async () => new Response(JSON.stringify({ level: "NONE", warnings: [], off: true }))) as typeof fetch), null, "off: nothing new");
  const found = await presign({ chainId: 8453, to: TOKEN }, (async () => new Response(JSON.stringify({ level: "WARN", warnings: [{ code: "UNKNOWN_SPENDER", severity: "WARN", message: "Not a known app." }] }))) as typeof fetch);
  assert.equal(found!.level, "WARN");
  let called = false;
  assert.equal(await presign({ chainId: 0, to: TOKEN }, (async () => { called = true; return new Response("{}"); }) as typeof fetch), null);
  assert.equal(called, false, "no network, no call");
});
