import { test } from "node:test";
import assert from "node:assert/strict";
import { getAddress, keccak256, stringToHex } from "viem";
import { checkFirstPartySignIn, isReferralPassport } from "../src/sign-in";
import { formatSignInMessage } from "@maxxing/wallet-sdk/siwe";

const WALLET = { evm: "0x1111111111111111111111111111111111111111", solana: "So11111111111111111111111111111111111111112" };
const NOW = Date.parse("2026-12-05T10:00:00Z");
const issued = new Date(NOW - 30_000).toISOString(), expires = new Date(NOW - 30_000 + 600_000).toISOString();
const statement = `Sign in to MAXXING and link Solana wallet ${WALLET.solana} to this account. This does not submit a transaction or authorize spending.`;
const message = (over: Partial<Parameters<typeof formatSignInMessage>[0]> = {}) => formatSignInMessage({
  family: "evm", domain: "maxxing.ad", address: getAddress(WALLET.evm), statement, uri: "https://maxxing.ad", chainId: 1,
  nonce: "a".repeat(32), issuedAt: issued, expirationTime: expires, notBefore: null, requestId: "sign-in", resources: [], ...over,
});
const check = (text: string, now = NOW) => checkFirstPartySignIn(text, { authDomain: "maxxing.ad", wallet: WALLET, now });

test("only MAXXING's exact, fresh sign-in for this wallet passes", () => {
  const ok = check(message());
  assert.ok(ok.ok && ok.linksSolana);
  assert.ok(check(message({ statement: "Sign in to MAXXING. This does not submit a transaction." })).ok);
  const refused: [string, string][] = [
    [message({ domain: "maxxing.ad.evil.io", uri: "https://maxxing.ad.evil.io" }), "WRONG_DOMAIN"],
    [message({ uri: "https://evil.io" }), "WRONG_URI"],
    [message({ address: getAddress("0x2222222222222222222222222222222222222222") }), "WRONG_ACCOUNT"],
    [message({ statement: "Sign in to MAXXING. Also approve everything." }), "WRONG_STATEMENT"],
    [message({ statement: statement.replace(WALLET.solana, "So22222222222222222222222222222222222222222") }), "WRONG_STATEMENT"],
    [message({ requestId: "wallet-link" }), "NOT_FIRST_PARTY"],
    [message({ resources: ["https://evil.io/grant"] }), "NOT_FIRST_PARTY"],
    [message({ chainId: 8453 }), "NOT_FIRST_PARTY"],
    [message({ issuedAt: new Date(NOW - 11 * 60_000).toISOString() }), "NOT_FRESH"],
    [message({ expirationTime: new Date(NOW + 60 * 60_000).toISOString() }), "NOT_FRESH"],
    ["hello", "NOT_A_SIGN_IN"],
    [message() + "\n\nAlso approve everything.", "NOT_A_SIGN_IN"],
    [message() + "\n", "NOT_EXACT"],
    [message() + "\nResources:\nignored line", "NOT_EXACT"],
  ];
  for (const [text, reason] of refused) assert.deepEqual(check(text), { ok: false, reason }, reason);
  assert.deepEqual(check(message(), NOW + 10 * 60_000), { ok: false, reason: "NOT_FRESH" }, "expired");
});

test("the referral passport passes only exactly, for this wallet as trader", () => {
  const passport = (over: Record<string, unknown> = {}) => ({
    domain: { name: "Global Referral Passport", version: "1", salt: "0x" + "0".repeat(64) },
    types: { ReferralPassport: [{ name: "trader", type: "address" }, { name: "referrer", type: "address" }] },
    primaryType: "ReferralPassport", message: { trader: WALLET.evm, referrer: "0x3333333333333333333333333333333333333333" }, ...over,
  });
  // The real salt: keccak256("protocol/referral/passport/v1").
  const salt = keccak256(stringToHex("protocol/referral/passport/v1"));
  const real = passport({ domain: { name: "Global Referral Passport", version: "1", salt } });
  assert.equal(isReferralPassport(real, WALLET.evm), true);
  assert.equal(isReferralPassport(passport(), WALLET.evm), false, "wrong salt");
  assert.equal(isReferralPassport({ ...real, message: { trader: "0x4444444444444444444444444444444444444444", referrer: "0x3333333333333333333333333333333333333333" } }, WALLET.evm), false, "someone else as trader");
  assert.equal(isReferralPassport({ ...real, domain: { ...real.domain, chainId: 1 } }, WALLET.evm), false, "extra domain field");
  assert.equal(isReferralPassport({ ...real, primaryType: "Permit" }, WALLET.evm), false);
});
