import test from "node:test";
import assert from "node:assert/strict";
import { ERROR_CODES, ProviderRpcError, WALLET_ERROR_REASONS, errorReason } from "../src/index";
import { SignInError } from "../src/server";
import { reactClientBanner } from "../vite.config";

test("every wallet error carries a stable reason next to its EIP-1193 number", () => {
  assert.equal(new ProviderRpcError(ERROR_CODES.userRejected, "User closed the wallet.").reason, "USER_REJECTED");
  assert.equal(new ProviderRpcError(ERROR_CODES.unknownChain, "MAXXING Wallet doesn't support chain 5.").reason, "UNSUPPORTED_CHAIN");
  assert.equal(new ProviderRpcError(ERROR_CODES.chainDisconnected, "RPC unavailable").reason, "NETWORK_UNAVAILABLE");
  assert.equal(new ProviderRpcError(12345, "odd").reason, "INTERNAL", "an unknown number is an internal error");
});

test("the wallet window's own reason (sent as the message) wins over the number", () => {
  const error = new ProviderRpcError(ERROR_CODES.unauthorized, "WALLET_APP_WRONG_SITE");
  assert.equal(error.code, 4100);
  assert.equal(error.reason, "WALLET_APP_WRONG_SITE");
  assert.equal(errorReason(error), "WALLET_APP_WRONG_SITE");
});

test("errorReason reads the SDK's other error codes and nothing else", () => {
  assert.equal(errorReason(new SignInError("WRONG_NONCE")), "WRONG_NONCE");
  assert.equal(errorReason(new Error("boom")), null);
  assert.equal(errorReason({ code: "X", name: "SomethingElse" }), null);
  assert.equal(errorReason(null), null);
});

test("every reason the wallet window can send is documented", () => {
  for (const reason of ["WALLET_APP_UNKNOWN", "WALLET_APP_SUSPENDED", "WALLET_APP_IN_REVIEW", "WALLET_APP_WRONG_SITE", "WALLET_CHANGED", "INVALID_SIGN_REQUEST"])
    assert.ok(reason in WALLET_ERROR_REASONS, reason);
});

test("only the built React entry is marked \"use client\" for Next.js", () => {
  assert.equal(reactClientBanner({ name: "react", isEntry: true }), '"use client";');
  assert.equal(reactClientBanner({ name: "index", isEntry: true }), "");
  assert.equal(reactClientBanner({ name: "server", isEntry: true }), "", "the server entry must stay importable on the server");
  assert.equal(reactClientBanner({ name: "react", isEntry: false }), "");
});
