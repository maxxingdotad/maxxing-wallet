import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionMessage } from "../src/window/social";

/** The same text is pinned in the API's login tests: the window and the API must agree exactly. */
export const GOLDEN = [
  "Sign in to Acme with your MAXXING wallet.",
  "Account: Google @jean@example.com",
  "EVM: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  "Solana: 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
  "App: app_0123456789abcdef0123",
  "Nonce: session-nonce-123456",
  "Issued At: 2026-11-21T10:00:00.000Z",
  "Grant: ecd440ad2cfd8381114bcfb4422743ee",
].join("\n");

test("the session message the window signs is exactly the one the API checks", async () => {
  const text = await sessionMessage({ appName: "Acme", appId: "app_0123456789abcdef0123", evm: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", solana: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", nonce: "session-nonce-123456", issuedAt: "2026-11-21T10:00:00.000Z", account: { label: "Google", username: "jean@example.com" }, grant: "grant-value" });
  assert.equal(text, GOLDEN);
});

test("email sign-in: only this window can redeem what the code unlocks (the challenge is its own verifier's)", async () => {
  const { startEmailSignIn, finishEmailSignIn } = await import("../src/window/social");
  const calls: { path: string; body: Record<string, string> }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const path = new URL(url).pathname, body = JSON.parse(init.body) as Record<string, string>;
    calls.push({ path, body });
    const answer = path.endsWith("/email/start") ? { codeId: "c".repeat(43), expiresAt: "2026-12-04T10:10:00.000Z" }
      : path.endsWith("/email/verify") ? { ticket: "t".repeat(43) }
      : { identity: { provider: "email", label: "Email", subject: "s", username: "jean@example.com" }, linkedWallet: null, grant: "g" };
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const start = await startEmailSignIn("app_0123456789abcdef0123", "jean@example.com");
    const redeemed = await finishEmailSignIn("app_0123456789abcdef0123", start, "123456");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(start.verifier)));
    const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    assert.equal(calls[0]!.body.challenge, challenge);
    assert.deepEqual(calls[1]!.body, { codeId: "c".repeat(43), code: "123456" });
    assert.deepEqual(calls[2]!.body, { ticket: "t".repeat(43), verifier: start.verifier });
    assert.equal(redeemed.identity.username, "jean@example.com");
  } finally { globalThis.fetch = realFetch; }
});
